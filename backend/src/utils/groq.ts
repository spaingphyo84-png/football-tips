import { env } from '../config/env';

interface GroqChatOptions {
  messages: unknown[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  /** Override the default Groq model for this call. */
  model?: string;
  /** Minimal reasoning effort accepted by current Groq models. */
  reasoningEffort?: 'low' | 'medium' | 'high';
  /** Groq JSON mode (supported by many text/vision-capable models). */
  responseFormat?: { type: 'json_object' };
}

const MAX_RETRIES = 3;
const MAX_RETRY_MS = 60000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Extract a retry delay hint from the Retry-After header or the error message. */
function retryHintMs(response: Response, detail: string): number | null {
  const header = response.headers?.get?.('retry-after');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000 + 500;
    const date = Date.parse(header);
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now()) + 500;
  }

  const match = /try again in ([\d.]+)\s*(ms|s)?/i.exec(detail);
  if (match) {
    const value = Number(match[1]);
    if (Number.isFinite(value)) {
      const seconds = match[2]?.toLowerCase() === 'ms' ? value / 1000 : value;
      return seconds * 1000 + 500;
    }
  }
  return null;
}

/**
 * Exponential backoff: ~8s, ~16s, ~30s by default, but never sooner than the
 * server-provided Retry-After / "try again in Xs" hint.
 */
function backoffMs(attempt: number, hint: number | null): number {
  const exponential = env.ai.groqRetryBaseMs * 2 ** (attempt - 1);
  return Math.min(MAX_RETRY_MS, Math.max(exponential, hint ?? 0));
}

function cleanJsonText(content: string): string {
  return content
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function tryParseJson(text: string): any | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function repairLooseJson(text: string): string {
  return text
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/,\s*([}\]])/g, '$1');
}

function extractCompleteJsonObjects(arrayText: string): string[] {
  const objects: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;

  for (let i = 0; i < arrayText.length; i += 1) {
    const ch = arrayText[i];
    if (inString) {
      if (escape) { escape = false; continue; }
      if (ch === '\\') { escape = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          objects.push(arrayText.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return objects;
}

function parseObjectCandidate(candidate: string): any | null {
  return tryParseJson(candidate) ?? tryParseJson(repairLooseJson(candidate));
}

function salvageTruncatedMatchesJson(text: string): any | null {
  const key = text.match(/"matches"\s*:\s*\[/);
  if (!key || key.index === undefined) return null;
  const arrayStart = text.indexOf('[', key.index);
  if (arrayStart < 0) return null;

  const rawObjects = extractCompleteJsonObjects(text.slice(arrayStart + 1));
  const validObjects: string[] = [];
  for (const obj of rawObjects) {
    const parsed = parseObjectCandidate(obj);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      // keep canonical JSON for the valid object
      validObjects.push(JSON.stringify(parsed));
    }
  }

  // If no fully-parseable object was found, try stripping back to previous valid "}," boundary.
  if (validObjects.length === 0) {
    const tail = text.slice(arrayStart + 1);
    let cut = tail.lastIndexOf('},');
    while (cut > 0) {
      const attempt = `{"matches":[${tail.slice(0, cut + 1)}]}`;
      const parsed = tryParseJson(attempt) ?? tryParseJson(repairLooseJson(attempt));
      if (parsed && Array.isArray(parsed.matches) && parsed.matches.length > 0) return parsed;
      cut = tail.lastIndexOf('},', cut - 1);
    }
    return null;
  }

  // Also guard against a trailing malformed object after the last complete one by rebuilding only valids.
  for (let end = validObjects.length; end > 0; end -= 1) {
    const rebuilt = `{"matches":[${validObjects.slice(0, end).join(',')}]}`;
    const parsed = tryParseJson(rebuilt);
    if (parsed && Array.isArray(parsed.matches)) return parsed;
  }
  return null;
}

/**
 * Resilient JSON parse for Groq responses: strips fences, repairs loose JSON,
 * and salvages truncated {"matches":[...]} payloads by keeping complete objects.
 */
export function safeParseMatchesJson(rawText: string): any {
  const content = rawText;
  const cleaned = cleanJsonText(content);
  const candidates: string[] = [cleaned, repairLooseJson(cleaned)];

  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    const inner = fenced[1].trim();
    candidates.push(inner, repairLooseJson(inner));
  }

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const slice = cleaned.slice(start, end + 1);
    candidates.push(slice, repairLooseJson(slice));
  }

  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch (err) {
      lastError = err;
    }
  }

  const salvaged = salvageTruncatedMatchesJson(cleaned);
  if (salvaged) {
    console.warn('[groq] salvaged truncated matches JSON response');
    return salvaged;
  }

  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  const preview = cleaned.length > 180 ? `${cleaned.slice(0, 180)}…` : cleaned;
  throw new Error(
    `Groq returned incomplete or invalid JSON (${reason}). Response started with: ${
      preview || '<empty response>'
    }`
  );
}

/**
 * Call the Groq chat-completions API and return parsed JSON content.
 * On HTTP 429 it waits for the Retry-After hint (or ~8s) and retries up to 3 times.
 */
export async function groqChatCompletion(options: GroqChatOptions): Promise<any> {
  if (!env.ai.groqApiKey) throw new Error('GROQ_API_KEY is not configured.');

  const requestBody = JSON.stringify({
    model: options.model ?? env.ai.groqModel,
    temperature: options.temperature ?? 0.2,
    ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
    ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
    ...(options.responseFormat ? { response_format: options.responseFormat } : {}),
    messages: options.messages,
  });

  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt += 1) {
    const response = await fetch(`${env.ai.groqBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.ai.groqApiKey}`,
      },
      body: requestBody,
      signal: AbortSignal.timeout(options.timeoutMs ?? 60000),
    });

    const text = await response.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // handled below
    }

    if (response.ok) {
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new Error('Groq returned an empty response');
      }
      return safeParseMatchesJson(content);
    }

    const detail =
      (data && (data.error?.message || data.error || data.message)) || text.slice(0, 300);

    if (response.status === 429 && attempt <= MAX_RETRIES) {
      const hint = retryHintMs(response, String(detail));
      await sleep(backoffMs(attempt, hint));
      continue;
    }

    throw new Error(`Groq request failed (${response.status}): ${String(detail)}`);
  }

  throw new Error('Groq request failed after retries');
}
