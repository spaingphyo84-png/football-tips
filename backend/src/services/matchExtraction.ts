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
const MAX_MATCHES = 25;
const MAX_EXTRACT_TOKENS = 4096;

const EXTRACT_SYSTEM_PROMPT = `Extract football fixtures from a 555Mix screenshot. Return ONLY a single JSON object (no markdown, no fences, no commentary):
{"matches":[{"league":"...","homeTeam":"...","awayTeam":"...","kickoff":"ISO-8601","bodyOdds":"= -85 or 1 -80 or null","favoriteSide":"HOME|AWAY|null","goalOdds":"2 +95 or null","analysis":"brief read"}]}
Rules:
- The root MUST be an object with a "matches" array.
- Myanmar odds: "=" = level; "= -85" = line 0, -85%; "1 -80" = line 1, -80%; "2 +95" = line 2, +95%. Spaces are allowed.
- Copy odds exactly as shown; null when not visible.
- CRITICAL 555Mix layout: the team GIVING the body handicap is the favorite and is highlighted (orange/green) with the odds box shown next to THAT team. Read the screenshot carefully to decide which side owns the odds.
  - If the odds/handicap box is on the LEFT / home-team side, set favoriteSide to "HOME".
  - If the odds/handicap box is on the RIGHT / away-team side, set favoriteSide to "AWAY".
  - The away team can absolutely be the favorite. NEVER assume home is favorite.
  - If body odds are not visible or you cannot tell, set favoriteSide to null.
- Do not invent teams or odds.
- If the date is missing but a time is shown, assume the next plausible date (Asia/Yangon) and return ISO-8601.
- analysis must be under 10 words per match (a very brief read only).
- Keep output compact so the JSON is never truncated. No extra keys.
- Return valid JSON only. If a field is uncertain use null, but never break JSON.`;

const EXTRACT_USER_PROMPT =
  'Extract every fixture with league, teams, kickoff, bodyOdds, favoriteSide (which side holds the handicap/odds box in 555Mix), goalOdds and a one-sentence analysis. Do NOT assume home is favorite. JSON only.';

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
  return /invalid json|incomplete|unterminated|expected/i.test(msg);
}

async function groqChat(messages: unknown[]): Promise<any> {
  const base = {
    messages,
    temperature: 0,
    maxTokens: MAX_EXTRACT_TOKENS,
    reasoningEffort: 'low' as const,
    timeoutMs: 60000,
  };

  const run = async (withJsonMode: boolean) =>
    groqChatCompletion(withJsonMode ? { ...base, responseFormat: { type: 'json_object' as const } } : base);

  try {
    return await run(true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Some models/endpoints reject response_format; retry once without it.
    if (/response_format|json_object|unsupported/i.test(msg) && !isInvalidJsonError(err)) {
      console.warn('[extract] response_format unsupported, retrying without JSON mode...');
      return run(false);
    }
    // One retry on malformed/truncated JSON (salvage runs inside parser first).
    if (!isInvalidJsonError(err)) throw err;
    console.warn('[extract] Groq returned invalid/truncated JSON, retrying once...');
    return run(true).catch(async (err2) => {
      const msg2 = err2 instanceof Error ? err2.message : String(err2);
      if (/response_format|json_object|unsupported/i.test(msg2) && !isInvalidJsonError(err2)) return run(false);
      throw err2;
    });
  }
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
