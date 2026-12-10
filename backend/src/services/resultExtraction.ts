import { env } from '../config/env';
import { groqChatCompletion } from '../utils/groq';
import { normalizeTeamName } from '../utils/teamMatch';

export interface ResultImage {
  buffer: Buffer;
  mimetype: string;
}

export interface ExtractedResult {
  league: string | null;
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  finalScore: string;
}

export interface ResultExtractionResult {
  results: ExtractedResult[];
  provider: string;
}

const MAX_RESULT_TOKENS = 1500;

const RESULT_SYSTEM_PROMPT = `You read 555Mix "ပွဲစဉ်ဟောင်းများ" (past results) screenshots.
Extract every finished match and its final score. Return ONLY a single JSON object
(no markdown, no fences, no commentary):
{"results":[{"league":"...","homeTeam":"...","awayTeam":"...","homeScore":3,"awayScore":0,"finalScore":"3 - 0"}]}
Rules:
- The final score is shown as home score first, away score second (e.g. "3 - 0", "1 - 1", "0 - 4").
- Use the team names exactly as printed. Copy the league/competition when visible.
- Skip rows that do not show a final score.
- Do not invent teams, leagues or scores.
- Keep the output compact so the JSON is never truncated. No extra keys.
- Return valid JSON only. If a field is uncertain use null, but never break JSON.`;

const RESULT_USER_PROMPT =
  'Extract every finished match with team names, league and final score. JSON only.';

function toScore(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < 0 || rounded > 99) return null;
  return rounded;
}

function parseFinalScore(value: unknown): [number, number] | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2})\s*[-:–]\s*(\d{1,2})$/.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2])];
}

function normalizeResult(item: any): ExtractedResult | null {
  const homeTeam = typeof item?.homeTeam === 'string' ? item.homeTeam.trim() : '';
  const awayTeam = typeof item?.awayTeam === 'string' ? item.awayTeam.trim() : '';
  if (!homeTeam || !awayTeam) return null;

  let homeScore = toScore(item?.homeScore ?? item?.home);
  let awayScore = toScore(item?.awayScore ?? item?.away);
  if (homeScore === null || awayScore === null) {
    const parsed = parseFinalScore(item?.finalScore ?? item?.score);
    if (parsed) [homeScore, awayScore] = parsed;
  }
  if (homeScore === null || awayScore === null) return null;

  return {
    league:
      typeof item?.league === 'string' && item.league.trim() ? item.league.trim() : null,
    homeTeam,
    awayTeam,
    homeScore,
    awayScore,
    finalScore: `${homeScore} - ${awayScore}`,
  };
}

function normalizeResults(raw: any): ExtractedResult[] {
  const list = Array.isArray(raw?.results) ? raw.results : Array.isArray(raw) ? raw : [];
  const results: ExtractedResult[] = [];
  const seen = new Set<string>();

  for (const item of list) {
    const result = normalizeResult(item);
    if (!result) continue;

    const key = [
      normalizeTeamName(result.homeTeam),
      normalizeTeamName(result.awayTeam),
      result.homeScore,
      result.awayScore,
    ].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(result);
  }

  return results;
}

function buildImageContent(images: ResultImage[], text: string): any[] {
  const content: any[] = [
    {
      type: 'text',
      text: `${RESULT_USER_PROMPT}${text ? `\n\nExtra context from admin:\n${text}` : ''}`,
    },
  ];
  for (const image of images) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${image.mimetype};base64,${image.buffer.toString('base64')}` },
    });
  }
  return content;
}

/**
 * Extract 555Mix past results from one or more screenshots with Groq Vision.
 * Multiple screenshots are sent together in a single compact vision request.
 */
export async function extractResultsFromImport(input: {
  images?: ResultImage[];
  text?: string;
}): Promise<ResultExtractionResult> {
  const images = input.images ?? [];
  const text = input.text?.trim() ?? '';

  if (!images.length && !text) {
    throw new Error('Provide a results screenshot or paste result text.');
  }

  const userContent = images.length
    ? buildImageContent(images, text)
    : `${RESULT_USER_PROMPT}\n\n${text}`;

  const raw = await groqChatCompletion({
    model: env.ai.groqModel,
    messages: [
      { role: 'system', content: RESULT_SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
    temperature: 0,
    maxTokens: MAX_RESULT_TOKENS,
    reasoningEffort: 'low',
    timeoutMs: 60000,
  });

  return { results: normalizeResults(raw), provider: 'groq' };
}
