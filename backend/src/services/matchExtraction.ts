import { cleanMyanmarOddsRaw, parseMyanmarOdds } from '../utils/myanmarOdds';
import { groqChatCompletion } from '../utils/groq';

export interface ExtractedMatch {
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  bodyOddsRaw: string | null;
  /** Which side the 555Mix odds/handicap is attached to (the favorite/odds side). */
  favoriteSide: 'HOME' | 'AWAY' | null;
  /** Which side the tip should back for the body market; defaults from favoriteSide when present. */
  bodySelection: 'HOME' | 'AWAY' | null;
  goalTotalRaw: string | null;
  goalTotalSide: 'OVER' | 'UNDER' | null;
  /** One-sentence analysis returned with the compact extraction (optional). */
  analysis: string | null;
}

export interface MatchExtractionResult {
  matches: ExtractedMatch[];
  provider: string;
  usedFallback: boolean;
  notes?: string;
}

export interface ImportImage {
  buffer: Buffer;
  mimetype: string;
}

const DEFAULT_LEAGUE = 'Imported matches';
const MAX_MATCHES = 12;
const MAX_EXTRACT_TOKENS = 4096;
const EXTRACT_MODELS = [
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'qwen/qwen3.8-27b',
  'llama-3.2-90b-vision-preview',
];

const EXTRACT_SYSTEM_PROMPT = `Extract 555Mix football fixtures from the screenshot. Return ONLY valid JSON:
{"matches":[{"league":"string","homeTeam":"string","awayTeam":"string","kickoff":"ISO-8601","bodyOdds":"= -85|null","goalOdds":"2 +95|null","favoriteSide":"HOME|AWAY|null"}]}
Rules: max 12 matches. Copy odds exactly (null if unclear). favoriteSide is the team holding the handicap/odds box (away can be favorite). Never invent teams/odds. Missing date+known time => next plausible Asia/Yangon ISO-8601. No markdown, no extra keys.`;

const EXTRACT_USER_PROMPT =
  'Extract up to 12 fixtures from this 555Mix image. Return JSON only.';

function defaultKickoff(now: Date): string {
  return new Date(now.getTime() + 3 * 60 * 60 * 1000).toISOString();
}

function cleanOdds(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  const value = cleanMyanmarOddsRaw(token);
  if (!value || value.toLowerCase() === 'null') return null;
  return parseMyanmarOdds(value) ? value : null;
}

function parseKickoff(value: unknown, now: Date): string {
  if (typeof value !== 'string' || !value.trim()) return defaultKickoff(now);
  const parsed = new Date(value);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();

  const cleaned = value.trim();
  const timeOnly = /^(\d{1,2})[:.](\d{2})$/.exec(cleaned);
  if (timeOnly) {
    const date = new Date(now);
    date.setHours(Number(timeOnly[1]), Number(timeOnly[2]), 0, 0);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return defaultKickoff(now);
}

function shortAnalysis(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s+/g, ' ');
  if (!text) return null;
  const firstSentence = text.split(/(?<=[.!?])\s+/)[0] ?? text;
  const words = firstSentence.split(' ').slice(0, 10).join(' ');
  return words.trim() || null;
}

function normalizeAiMatches(raw: any, provider: string, now: Date): MatchExtractionResult {
  const list = Array.isArray(raw?.matches) ? raw.matches : Array.isArray(raw) ? raw : [];
  const matches: ExtractedMatch[] = [];

  for (const item of list.slice(0, MAX_MATCHES)) {
    const homeTeam = typeof item?.homeTeam === 'string' ? item.homeTeam.trim() : '';
    const awayTeam = typeof item?.awayTeam === 'string' ? item.awayTeam.trim() : '';
    if (!homeTeam || !awayTeam) continue;

    const bodyOddsRaw = cleanOdds(item?.bodyOdds ?? item?.bodyOddsRaw);
    const goalTotalRaw = cleanOdds(item?.goalOdds ?? item?.goalTotalRaw);
    const rawFavorite = String(item?.favoriteSide ?? item?.favorite ?? item?.oddsSide ?? '').toUpperCase();
    const rawSelection = String(item?.bodySelection ?? '').toUpperCase();
    const rawSide = String(item?.goalTotalSide ?? '').toUpperCase();
    const favoriteSide: 'HOME' | 'AWAY' | null =
      rawFavorite === 'HOME' || rawFavorite === 'AWAY' ? rawFavorite : null;

    matches.push({
      league:
        typeof item?.league === 'string' && item.league.trim() ? item.league.trim() : DEFAULT_LEAGUE,
      homeTeam,
      awayTeam,
      kickoff: parseKickoff(item?.kickoff, now),
      bodyOddsRaw,
      favoriteSide,
      // Do not guess a side when the odds owner is unknown; leave it for the picker.
      bodySelection: bodyOddsRaw
        ? rawSelection === 'HOME' || rawSelection === 'AWAY'
          ? rawSelection
          : favoriteSide
        : null,
      goalTotalRaw,
      goalTotalSide: goalTotalRaw ? (rawSide === 'UNDER' ? 'UNDER' : 'OVER') : null,
      analysis: shortAnalysis(item?.analysis),
    });
  }

  return {
    matches,
    provider,
    usedFallback: false,
  };
}

function isInvalidJsonError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /invalid json|incomplete|unterminated|expected|position \d+/i.test(msg);
}

function isModelOrFormatError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /model|response_format|json_object|unsupported|not found|does not exist|vision|image/i.test(msg);
}

async function groqChat(messages: unknown[]): Promise<any> {
  let lastErr: unknown;

  for (const model of EXTRACT_MODELS) {
    const base = {
      model,
      messages,
      temperature: 0.1,
      maxTokens: MAX_EXTRACT_TOKENS,
      timeoutMs: 60000,
    };
    const run = async (withJsonMode: boolean) =>
      groqChatCompletion(withJsonMode ? { ...base, responseFormat: { type: 'json_object' as const } } : base);

    try {
      return await run(true);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);

      // response_format unsupported for this model -> retry same model without JSON mode
      if (/response_format|json_object|unsupported/i.test(msg) && !isInvalidJsonError(err)) {
        try {
          console.warn(`[extract] ${model} lacks JSON mode, retrying without response_format...`);
          return await run(false);
        } catch (err2) {
          lastErr = err2;
          if (isInvalidJsonError(err2)) {
            console.warn(`[extract] ${model} returned invalid JSON, retrying once...`);
            try { return await run(false); } catch (err3) { lastErr = err3; /* fall through to next model */ }
          }
          if (isModelOrFormatError(err2)) continue;
          throw err2;
        }
      }

      // malformed/truncated JSON -> one retry on same model, then surface error (don't mask as model issue)
      if (isInvalidJsonError(err)) {
        console.warn(`[extract] ${model} returned invalid/truncated JSON, retrying once...`);
        try { return await run(true); } catch (err2) {
          lastErr = err2;
          const msg2 = err2 instanceof Error ? err2.message : String(err2);
          if (/response_format|json_object|unsupported/i.test(msg2) && !isInvalidJsonError(err2)) {
            try { return await run(false); } catch (err3) { lastErr = err3; throw err3; }
          }
          throw err2;
        }
      }

      // model not available / not vision-capable -> try next fallback model
      if (isModelOrFormatError(err)) {
        console.warn(`[extract] model ${model} unavailable for this request, trying fallback...`);
        continue;
      }

      throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'Match extraction failed'));
}

async function extractWithGroqText(text: string, now: Date): Promise<MatchExtractionResult> {
  const raw = await groqChat([
    { role: 'system', content: EXTRACT_SYSTEM_PROMPT },
    { role: 'user', content: `${EXTRACT_USER_PROMPT}\n\n${text}` },
  ]);
  return normalizeAiMatches(raw, 'groq', now);
}

async function extractWithGroqImage(image: ImportImage, now: Date): Promise<MatchExtractionResult> {
  const dataUrl = `data:${image.mimetype};base64,${image.buffer.toString('base64')}`;
  const raw = await groqChat([
    { role: 'system', content: EXTRACT_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        { type: 'text', text: EXTRACT_USER_PROMPT },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
    },
  ]);
  return normalizeAiMatches(raw, 'groq', now);
}

/**
 * Real AI extraction via Groq (vision/text). No mock/local fallback.
 */
export async function extractMatchesFromImport(input: {
  text?: string;
  image?: ImportImage;
}): Promise<MatchExtractionResult> {
  const now = new Date();
  const text = input.text?.trim() ?? '';

  if (!input.image && !text) {
    throw new Error('Provide a screenshot image or paste Myanmar odds text to import.');
  }

  // Prefer image when present (screenshot may contain the full slip); include text as extra context.
  if (input.image) {
    if (text) {
      const dataUrl = `data:${input.image.mimetype};base64,${input.image.buffer.toString('base64')}`;
      const raw = await groqChat([
        { role: 'system', content: EXTRACT_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: `${EXTRACT_USER_PROMPT}\n\nExtra context from admin:\n${text}` },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        },
      ]);
      return normalizeAiMatches(raw, 'groq', now);
    }
    return extractWithGroqImage(input.image, now);
  }

  return extractWithGroqText(text, now);
}
