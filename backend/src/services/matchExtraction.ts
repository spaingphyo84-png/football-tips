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

const EXTRACT_SYSTEM_PROMPT = `You are an expert OCR + football odds parser for 555Mix screenshots. Extract the fixtures and return ONLY valid JSON:
{"matches":[{"league":"string","homeTeam":"string","awayTeam":"string","kickoff":"ISO-8601","bodyOdds":"= -85|null","goalOdds":"2 +95|null","favoriteSide":"HOME|AWAY|null","bodySelection":"HOME|AWAY|null"}]}

FAVORITE TEAM (critical):
- 555Mix highlights the favorite/handicap team in RED or ORANGE text. Inspect the text color of each team name in the row — do not assume the first/home team is the favorite.
- The favorite is also the team whose name sits directly beside / owns the Body handicap odds (the team GIVING the line).
- Set favoriteSide="HOME" ONLY when the HOME team name is red/orange or owns the body odds box. Set favoriteSide="AWAY" when the AWAY team is highlighted or owns the box. NEVER default to HOME. If the highlight is truly unreadable, use null.
- bodySelection is the side the row's body odds support (usually the highlighted favorite). Use HOME/AWAY when clear, otherwise null.

LEAGUE:
- Copy the competition header exactly when it is visible.
- If the header is missing/cropped, infer the official competition from the two club names instead of writing "Unknown". Examples: Juventus vs AC Milan -> "Serie A"; Juventus vs Real Madrid -> "UEFA Champions League"; Arsenal vs Chelsea -> "Premier League"; Shan United vs Yangon United -> "Myanmar National League".
- Never output "Unknown", "N/A", "TBD" or generic filler when the clubs are recognizable.

ODDS:
- Copy the Body handicap odds and Goal Total odds exactly as printed (keep +/- signs and goal lines; null if unclear). The integer before +/- is the goal line; the percentage is the exact-line modifier.
- Do not invent teams, odds, kickoff times or leagues.

Rules: max 12 matches. Missing date + known time => next plausible Asia/Yangon ISO-8601. No markdown, no commentary, no extra keys.`;

interface ClubLeagueGroup {
  league: string;
  country: string;
  teams: string[];
}

// Lightweight local fallback used only when the screenshot header is missing or
// the vision model returns a placeholder league. The Groq prompt does the main
// inference; this keeps "Unknown" from ever reaching the database for common clubs.
const CLUB_LEAGUE_GROUPS: ClubLeagueGroup[] = [
  {
    league: 'Myanmar National League',
    country: 'MM',
    teams: ['shan united', 'yangon united', 'ayeyawady united', 'hantharwady', 'myawady'],
  },
  {
    league: 'V.League 1',
    country: 'VIE',
    teams: ['hanoi fc', 'hoang anh gia lai', 'becamex binh duong', 'cong an ha noi'],
  },
  {
    league: 'Major League Soccer',
    country: 'US',
    teams: ['inter miami', 'la galaxy', 'los angeles fc', 'lafc', 'seattle sounders', 'atlanta united', 'new york red bulls', 'new york city fc', 'toronto fc'],
  },
  {
    league: 'Premier League',
    country: 'ENG',
    teams: ['arsenal', 'chelsea', 'manchester united', 'man utd', 'manchester city', 'man city', 'liverpool', 'tottenham', 'newcastle', 'aston villa', 'brighton', 'west ham', 'everton', 'crystal palace', 'fulham', 'brentford', 'nottingham forest', 'wolverhampton', 'wolves', 'bournemouth', 'leicester', 'leeds', 'southampton', 'ipswich'],
  },
  {
    league: 'La Liga',
    country: 'ESP',
    teams: ['real madrid', 'barcelona', 'atletico madrid', 'sevilla', 'real sociedad', 'athletic bilbao', 'villarreal', 'valencia', 'real betis', 'girona', 'celta vigo', 'espanyol', 'getafe', 'osasuna', 'mallorca', 'rayo vallecano', 'alaves', 'las palmas'],
  },
  {
    league: 'Serie A',
    country: 'ITA',
    teams: ['juventus', 'juve', 'ac milan', 'inter milan', 'internazionale', 'napoli', 'roma', 'lazio', 'atalanta', 'fiorentina', 'bologna', 'torino', 'udinese', 'genoa', 'cagliari', 'empoli', 'hellas verona', 'lecce', 'parma', 'monza', 'como'],
  },
  {
    league: 'Bundesliga',
    country: 'GER',
    teams: ['bayern munich', 'bayern', 'borussia dortmund', 'dortmund', 'rb leipzig', 'bayer leverkusen', 'leverkusen', 'eintracht frankfurt', 'stuttgart', 'wolfsburg', 'freiburg', 'mainz', 'werder bremen', 'augsburg', 'hoffenheim', 'union berlin', 'monchengladbach', 'bochum', 'heidenheim', 'st pauli', 'holstein kiel'],
  },
  {
    league: 'Ligue 1',
    country: 'FRA',
    teams: ['paris saint-germain', 'paris saint germain', 'psg', 'marseille', 'monaco', 'lyon', 'lille', 'nice', 'lens', 'rennes', 'reims', 'toulouse', 'strasbourg', 'nantes', 'brest', 'auxerre', 'le havre', 'angers', 'saint-etienne', 'montpellier'],
  },
  {
    league: 'Primeira Liga',
    country: 'POR',
    teams: ['benfica', 'porto', 'sporting cp', 'sporting lisbon', 'braga', 'vitoria guimaraes'],
  },
  {
    league: 'Eredivisie',
    country: 'NED',
    teams: ['ajax', 'psv', 'feyenoord', 'az alkmaar', 'twente', 'utrecht'],
  },
  {
    league: 'Süper Lig',
    country: 'TUR',
    teams: ['galatasaray', 'fenerbahce', 'besiktas', 'trabzonspor'],
  },
  {
    league: 'Saudi Pro League',
    country: 'SAU',
    teams: ['al hilal', 'al nassr', 'al ittihad', 'al ahli', 'al shabab'],
  },
  {
    league: 'Scottish Premiership',
    country: 'SCO',
    teams: ['celtic', 'rangers', 'hearts', 'hibernian', 'aberdeen'],
  },
  {
    league: 'Brasileirão',
    country: 'BRA',
    teams: ['flamengo', 'palmeiras', 'corinthians', 'sao paulo', 'santos', 'gremio', 'internacional', 'fluminense', 'botafogo', 'cruzeiro', 'atletico mineiro'],
  },
  {
    league: 'Liga Profesional',
    country: 'ARG',
    teams: ['river plate', 'boca juniors', 'racing club', 'independiente', 'san lorenzo', 'velez sarsfield'],
  },
  {
    league: 'J1 League',
    country: 'JPN',
    teams: ['kawasaki frontale', 'yokohama f marinos', 'urawa reds', 'kashima antlers', 'vissel kobe'],
  },
  {
    league: 'K League 1',
    country: 'KOR',
    teams: ['jeonbuk', 'ulsan', 'fc seoul'],
  },
  {
    league: 'Belgian Pro League',
    country: 'BEL',
    teams: ['club brugge', 'anderlecht', 'genk', 'gent'],
  },
  {
    league: 'Super League Greece',
    country: 'GRE',
    teams: ['olympiacos', 'panathinaikos', 'aek athens', 'paok'],
  },
];

function normalizeTeamName(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function findClubLeague(team: string): ClubLeagueGroup | null {
  const normalized = normalizeTeamName(team);
  if (!normalized) return null;
  for (const group of CLUB_LEAGUE_GROUPS) {
    if (group.teams.some((alias) => normalized.includes(normalizeTeamName(alias)))) {
      return group;
    }
  }
  return null;
}

function inferLeagueFromTeams(homeTeam: string, awayTeam: string): string | null {
  const home = findClubLeague(homeTeam);
  const away = findClubLeague(awayTeam);
  if (home && away) {
    if (home.country === away.country) return home.league;
    return 'UEFA Champions League';
  }
  return home?.league ?? away?.league ?? null;
}

const MISSING_LEAGUE_PATTERN =
  /^(unknown|n\/a|na|none|null|-|\?|tbd|to be determined|imported matches)$/i;

function resolveLeague(rawLeague: unknown, homeTeam: string, awayTeam: string): string {
  const text = typeof rawLeague === 'string' ? rawLeague.trim() : '';
  if (text && !MISSING_LEAGUE_PATTERN.test(text)) return text;
  return inferLeagueFromTeams(homeTeam, awayTeam) ?? DEFAULT_LEAGUE;
}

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
    const rawFavorite = String(item?.favoriteSide ?? item?.favorite ?? item?.oddsSide ?? '')
      .trim()
      .toUpperCase();
    const rawSelection = String(item?.bodySelection ?? '').trim().toUpperCase();
    const rawSide = String(item?.goalTotalSide ?? '').trim().toUpperCase();
    const favoriteSide: 'HOME' | 'AWAY' | null =
      rawFavorite === 'HOME' || rawFavorite === 'AWAY' ? rawFavorite : null;

    matches.push({
      league: resolveLeague(item?.league, homeTeam, awayTeam),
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
