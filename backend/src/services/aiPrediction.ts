import { env } from '../config/env';
import { groqChatCompletion } from '../utils/groq';
import { parseMyanmarOdds, NormalizedMyanmarOdds } from '../utils/myanmarOdds';

export interface AiDraftInput {
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff?: string;
  bodyOddsRaw?: string;
  /** Which side owns the 555Mix body odds (the favorite/handicap giver). */
  favoriteSide?: 'HOME' | 'AWAY' | '';
  bodySelection?: string;
  goalTotalRaw?: string;
  goalTotalSide?: string;
  homeStats?: string;
  awayStats?: string;
}

export interface AiDraft {
  tipType: string;
  tip: string;
  confidence: number;
  analysis: string;
  predictedScore: string;
  recommendedPick: string;
  provider: string;
  normalized: {
    body: NormalizedMyanmarOdds | null;
    goalTotal: NormalizedMyanmarOdds | null;
  };
}

const PREDICTION_MAX_TOKENS = 800;

const TIP_TYPES = [
  'HOME_WIN',
  'DRAW',
  'AWAY_WIN',
  'OVER',
  'UNDER',
  'BTTS_YES',
  'BTTS_NO',
  'ASIAN_HANDICAP',
];

const SYSTEM_PROMPT = `You are a football prediction analyst for a Myanmar tips platform.
You MUST understand Myanmar odds notation used for Body (Asian handicap) and Goal Total markets.
Whitespace around the sign is ignored, and "=" is an optional stand-in for goal line 0:
- "= " or "=" means level / 0 handicap (a draw is a push/void).
- "= -85", "=-85", "0-85" or "-85" means goal line 0 with a -85% exact-line modifier.
- "= +30" or "=+30" means goal line 0 with a +30% exact-line modifier.
- "1 -80" or "1-80" means goal line 1 with a -80% exact-line modifier.
- "1 +95" or "1+95" means goal line 1 with a +95% exact-line modifier.
- "2 +95" or "2+95" means goal line 2 with a +95% exact-line modifier.
- The integer before "-" or "+" is the goal line (0, 1, 2, 3...).
- "-" means a MINUS percentage modifier applied at the exact line: e.g. "1-50" = goal line 1;
  if the margin equals 1 goal the favorite LOSES 50% of the stake.
- "+" means a PLUS percentage modifier applied at the exact line: e.g. "2+30" = goal line 2;
  if the margin/total equals 2 goals the favorite/over WINS 30% of the stake.
The modifier percentage is a stake adjustment at the exact line, NOT a standard Asian
quarter-ball line shift. Reason about the handicap direction and goal line before choosing a tip.

FAVORITE SIDE (555Mix): "favoriteSide" tells you which team owns the handicap/odds box (the team GIVING the line). HOME and AWAY only describe venue — the AWAY team can be the favorite. Never assume the home team is the favorite. Read favoriteSide before choosing a body pick.

BALANCED 4-WAY SELECTION (strict anti-bias):
- NEVER default to the Home team or to the favorite.
- Evaluate 4 distinct angles for every match before deciding:
  1) Favorite Body (back the handicap giver) — only when line/value/form clearly support it.
  2) Underdog Body (back the team receiving the handicap) — STRONGLY consider when the favorite gives a heavy minus line like "1 -80", "2 -50", "1+80" trap, or when the underdog defense/form is solid.
  3) Goal Over — when pace, styles, or goal line value point to goals.
  4) Goal Under — when the line is inflated, teams are cagey, or matchup is tight.
- If the body handicap is too unpredictable or a trap, prefer Goal Over or Goal Under instead of forcing a side.
- Across a batch of matches the picks must naturally mix Home picks, Away picks, Underdog picks, and Over/Under picks. Do not produce all-home/all-favorite cards.

FORM + ODDS CROSS-CHECK (strict value filter):
- Before choosing, cross-check the Myanmar Body goal line and Goal Total line against each team's attacking strength (goals for, scoring rate, big chances) and defensive strength (goals against, clean sheets, recent concessions), plus home/away splits and recent form.
- Only back the favorite's Body line when the team-strength edge matches the handicap direction AND the goal line. A favorite giving "1 -80" needs a clear multi-goal attacking edge and a reliable defense; if the favorite is wasteful or the underdog defends well, prefer the underdog body, Under, or skip.
- Avoid TRAP lines unless backed by clear superiority: level lines ("=", "= -75", "0", "0 -50") and suspicious plus-modifier lines ("1 +80", "2 +80", "2 +95") on evenly matched, volatile or poorly-informed fixtures. A level line is only playable when one side is clearly stronger in form, squad quality and chance creation.
- Prioritize CLEAN handicap and over/under edges: standard lines where the stronger side's expected scoring margin clearly covers the line, or totals that match both teams' tempo and goals-for/against trend. Do not force a pick on muddy lines.
- When stats are thin or the odds conflict with the form picture, reduce confidence (below 70) and prefer the safer goal market.

TRAP ODDS PENALTY (strict): treat suspicious "trap" lines as high risk and score them BELOW 70
confidence. This especially includes level/negative-modifier traps such as "= -75", "= -85",
"= -90", "0 -75", and plus-modifier traps against a strong line such as "1 +80", "2 +80" or
"1 +95" on evenly matched, volatile or poorly-informed matchups. Do NOT copy a high confidence
just because a line looks generous — a generous line is usually a trap. Only award 72+ when the
handicap direction, goal line, modifier and team form all clearly align. Never inflate confidence.

Return ONLY a JSON object with keys:
  "tipType"   one of ${TIP_TYPES.join(', ')}
  "tip"       a short English pick label naming the actual side/market (e.g. "Arsenal -1" or "Chelsea +1 (underdog)" or "Over 2.5" or "Under 3")
  "recommendedPick" a short Burmese recommendation that clearly states the chosen side/market (e.g. "အဝေးကွင်း Arsenal -1 ရွေးပါ" / "အိမ်ရှင် underdog +1 ရွေးပါ" / "ဂိုးပေါ် Over 2.5 ရွေးပါ" / "ဂိုးအောက် Under 3 ရွေးပါ")
  "predictedScore" the most likely final score as "H - A" (e.g. "2 - 1") from the home-vs-away perspective
  "confidence" integer 0-100
  "analysis"  2-4 Burmese sentences explaining the reasoning, which side is favorite (from favoriteSide), and the Myanmar odds interpretation. Mention underdog/value when you pick underdog.
Return valid JSON only. If a field is uncertain, use a safe fallback value but never break JSON. No markdown fences.`;

function buildUserPrompt(
  input: AiDraftInput,
  body: NormalizedMyanmarOdds | null,
  goal: NormalizedMyanmarOdds | null
): string {
  const fav = input.favoriteSide === 'HOME' || input.favoriteSide === 'AWAY' ? input.favoriteSide : null;
  const favTeam = fav === 'HOME' ? input.homeTeam : fav === 'AWAY' ? input.awayTeam : null;
  const underdogTeam = fav === 'HOME' ? input.awayTeam : fav === 'AWAY' ? input.homeTeam : null;
  return [
    `League: ${input.league}`,
    `Match: ${input.homeTeam} (home) vs ${input.awayTeam} (away)`,
    input.kickoff ? `Kickoff: ${input.kickoff}` : null,
    input.bodyOddsRaw
      ? `Myanmar Body odds: "${input.bodyOddsRaw}" -> goalLine ${body?.goalLine}, modifierPct ${body?.modifierPct}${
          fav ? `, favoriteSide ${fav} (${favTeam} gives the handicap)` : ', favoriteSide UNKNOWN (read carefully; do NOT assume home)'
        }${underdogTeam ? `, underdogSide ${fav === 'HOME' ? 'AWAY' : 'HOME'} (${underdogTeam} receives the handicap)` : ''}${
          input.bodySelection ? `, suggestedSelection ${input.bodySelection}` : ''
        }`
      : 'Myanmar Body odds: not provided',
    input.goalTotalRaw
      ? `Myanmar Goal Total odds: "${input.goalTotalRaw}" -> goalLine ${goal?.goalLine}, modifierPct ${goal?.modifierPct}${
          input.goalTotalSide ? `, side ${input.goalTotalSide}` : ''
        }`
      : 'Myanmar Goal Total odds: not provided',
    input.homeStats ? `Home team stats: ${input.homeStats}` : null,
    input.awayStats ? `Away team stats: ${input.awayStats}` : null,
    'Cross-check the Myanmar body/goal lines against the teams\' attacking and defensive form. Avoid trap level/plus lines unless superiority is clear. Decide the single best clean value angle (favorite body / underdog body / over / under). Do NOT default to home or favorite; pick underdog or goals when value is better. Draft the prediction.',
  ]
    .filter(Boolean)
    .join('\n');
}

function clampConfidence(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 60;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function normalizeScore(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  const match = /^(\d{1,2})\s*[-:]\s*(\d{1,2})$/.exec(text);
  if (!match) return '1 - 0';
  return `${Number(match[1])} - ${Number(match[2])}`;
}

function normalizeDraft(
  raw: any,
  provider: string,
  body: NormalizedMyanmarOdds | null,
  goal: NormalizedMyanmarOdds | null
): AiDraft {
  const tipType = TIP_TYPES.includes(raw?.tipType) ? raw.tipType : 'HOME_WIN';
  const tip = typeof raw?.tip === 'string' && raw.tip.trim() ? raw.tip.trim() : 'Home win';
  return {
    tipType,
    tip,
    confidence: clampConfidence(raw?.confidence),
    analysis:
      typeof raw?.analysis === 'string' && raw.analysis.trim()
        ? raw.analysis.trim()
        : 'No analysis provided.',
    predictedScore: normalizeScore(raw?.predictedScore),
    recommendedPick:
      typeof raw?.recommendedPick === 'string' && raw.recommendedPick.trim()
        ? raw.recommendedPick.trim()
        : tip,
    provider,
    normalized: { body, goalTotal: goal },
  };
}

function parseJsonContent(content: string): any {
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('AI returned invalid JSON');
  }
}

async function chatCompletionJson(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  provider: string;
  system: string;
  user: unknown;
  extraHeaders?: Record<string, string>;
}): Promise<any> {
  const response = await fetch(`${options.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${options.apiKey}`,
      ...(options.extraHeaders ?? {}),
    },
    body: JSON.stringify({
      model: options.model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: options.system },
        { role: 'user', content: options.user },
      ],
    }),
    signal: AbortSignal.timeout(45000),
  });

  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // handled below
  }

  if (!response.ok) {
    const detail = (data && (data.error?.message || data.error || data.message)) || text.slice(0, 300);
    throw new Error(`${options.provider} request failed (${response.status}): ${String(detail)}`);
  }

  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error(`${options.provider} returned an empty response`);
  }
  return parseJsonContent(content);
}

async function groqDraft(
  input: AiDraftInput,
  body: NormalizedMyanmarOdds | null,
  goal: NormalizedMyanmarOdds | null
): Promise<AiDraft> {
  if (!env.ai.groqApiKey) throw new Error('GROQ_API_KEY is not configured.');
  const raw = await groqChatCompletion({
    model: env.ai.groqPredictionModel,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildUserPrompt(input, body, goal) },
    ],
    temperature: 0.2,
    maxTokens: PREDICTION_MAX_TOKENS,
    reasoningEffort: 'low',
    timeoutMs: 60000,
  });
  return normalizeDraft(raw, 'groq', body, goal);
}

async function openAiDraft(
  input: AiDraftInput,
  body: NormalizedMyanmarOdds | null,
  goal: NormalizedMyanmarOdds | null
): Promise<AiDraft> {
  if (!env.ai.openaiApiKey) throw new Error('OPENAI_API_KEY is not configured.');
  const raw = await chatCompletionJson({
    baseUrl: 'https://api.openai.com/v1',
    apiKey: env.ai.openaiApiKey,
    model: env.ai.openaiModel,
    provider: 'openai',
    system: SYSTEM_PROMPT,
    user: buildUserPrompt(input, body, goal),
  });
  return normalizeDraft(raw, 'openai', body, goal);
}

async function anthropicDraft(
  input: AiDraftInput,
  body: NormalizedMyanmarOdds | null,
  goal: NormalizedMyanmarOdds | null
): Promise<AiDraft> {
  if (!env.ai.anthropicApiKey) throw new Error('ANTHROPIC_API_KEY is not configured.');
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.ai.anthropicApiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: env.ai.anthropicModel,
      max_tokens: 800,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: buildUserPrompt(input, body, goal) }],
    }),
    signal: AbortSignal.timeout(45000),
  });

  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // handled below
  }
  if (!response.ok) {
    const detail = (data && (data.error?.message || data.error)) || text.slice(0, 300);
    throw new Error(`Anthropic request failed (${response.status}): ${String(detail)}`);
  }
  const content = data?.content?.[0]?.text ?? '{}';
  return normalizeDraft(parseJsonContent(content), 'anthropic', body, goal);
}

/**
 * Real AI draft generator. No mock fallback.
 */
export async function generatePredictionDraft(input: AiDraftInput): Promise<AiDraft> {
  const body = input.bodyOddsRaw ? parseMyanmarOdds(input.bodyOddsRaw) : null;
  const goal = input.goalTotalRaw ? parseMyanmarOdds(input.goalTotalRaw) : null;

  if (input.bodyOddsRaw && !body) throw new Error('Invalid Myanmar body odds notation');
  if (input.goalTotalRaw && !goal) throw new Error('Invalid Myanmar goal total odds notation');

  const provider = env.ai.provider;
  if (provider === 'groq') return groqDraft(input, body, goal);
  if (provider === 'openai') return openAiDraft(input, body, goal);
  if (provider === 'anthropic') return anthropicDraft(input, body, goal);
  throw new Error(`Unsupported AI provider: ${String(provider)}`);
}
