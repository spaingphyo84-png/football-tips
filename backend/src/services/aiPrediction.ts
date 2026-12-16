import { env } from '../config/env';
import { groqChatCompletion } from '../utils/groq';
import { parseMyanmarOdds, NormalizedMyanmarOdds } from '../utils/myanmarOdds';
import { formatMatchFormContext, getMatchFormContext } from './teamForm';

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

const PREDICTION_MAX_TOKENS = 4096;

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
Understand Myanmar odds for Body (Asian handicap) and Goal Total. Whitespace around signs is ignored and "=" means goal line 0.
- "= -85"/"=-85" => line 0, -85% exact-line modifier. "= +30" => line 0, +30%.
- "1 -80" => line 1, -80%. "2 +95" => line 2, +95%. Integer before +/- is the goal line.
- "-" = minus modifier at exact line (favorite loses part of stake at exact margin). "+" = plus modifier at exact line.
Modifiers are stake adjustments at the exact line, NOT Asian quarter shifts.

FAVORITE SIDE (555Mix): "favoriteSide" is the team GIVING the handicap (can be HOME or AWAY). Never assume home is favorite.

GOAL-LINE SAFETY (strict, anti Over-bias):
- NEVER pick OVER on high goal lines: 3+20, 3.5, 4-, 4+ or any goal total with goalLine >= 3. High totals are Under-or-pass only.
- On inflated goal totals (goalLine >= 3 / total >= 3.25 equivalent), strongly favor UNDER, or choose a sharp Body Handicap ("=" / "-50") instead. Do NOT force an Over.
- Only pick OVER when the Myanmar goal line is 2.0–2.75 (goalLine 2 or lower) AND both teams show strong recent attacking/scoring form (high avg scored / weak defense).
- When goal evidence is mixed, prefer UNDER or a safe Body Handicap ("=", "-50", "+50") backed by team superiority over OVER.

SUPER BANKER / TOP VIP SAFETY RULES (strict):
- NEVER pick heavy body handicaps (goal line 1+, 1.5, 2+ body handicap, e.g. "1 -80", "2 -50", "1+80" on a big favorite) as a high-confidence/BANKER/top VIP pick.
- For highest-confidence picks (86+), prioritize ONLY: (A) Under/Over goal lines backed by recent goal averages/scored-conceded form (Over ONLY on low 2.0-2.75 lines), OR (B) low-risk level/small body lines "=" / "0" / "-50" / "+50" where a draw can still return half/full stake and the team has clear superiority.
- If only a heavy handicap is available, lower confidence below 75 and prefer the safer goal market.

BALANCED SELECTION (anti-bias, required across a batch):
- Evaluate: 1) Favorite Body, 2) Underdog Body, 3) Goal Over, 4) Goal Under. Never default to home/favorite.
- Prefer underdog body on trap/heavy lines. Prefer Over/Under when side handicap is risky.
- You MUST produce a balanced mix across the batch: include UNDER picks, BODY HANDICAP picks ("=", "-50", "+50"), and OVER picks (only low-line with strong attack). Never output mostly/90% Over picks.
- Use real team stats (avg goals scored/conceded, last-5 W/D/L, standings) as the primary evidence; odds are secondary confirmation.

FORM + ODDS VALUE FILTER:
- Use provided live recent form (goals scored/conceded, W/D/L, averages) together with Myanmar odds before deciding.
- Back favorite body only when edge matches the line; avoid trap level/plus lines ("= -75","0 -50","1 +80","2 +95") unless superiority is clear.
- If odds conflict with form or info is thin, lower confidence (<70) and prefer safer goal market.

TRAP PENALTY: suspicious trap lines score BELOW 70 unless handicap direction, line, modifier and form all align. Never inflate confidence.

Return ONLY a JSON object with keys:
  "tipType" one of ${TIP_TYPES.join(', ')}
  "tip" short English pick label naming the real side/market (e.g. "Under 3.0", "Over 2.5", "Team A =0 (level)")
  "recommendedPick" short Burmese recommendation stating chosen side/market
  "predictedScore" most likely final score as "H - A"
  "confidence" integer. MUST be 65-74 for normal picks, or 86-92 ONLY for very strong/high-certainty picks. NEVER use 75-85. NEVER exceed 92.
  "analysis" CONCISE Burmese summary, MAX 2 sentences and MAX 250 characters total. Mention key form/goal-average reason and the odds/value reason.
Return valid JSON only. No markdown fences. Never write long analysis.`;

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
    input.homeStats ? `Home team stats/form: ${input.homeStats}` : null,
    input.awayStats ? `Away team stats/form: ${input.awayStats}` : null,
    'Use the live recent form/goals averages above with the Myanmar odds. NEVER pick Over on high goal lines (3+20/3.5/4-/4+ or goalLine >= 3): on inflated totals (>=3.25) strongly favor UNDER or a sharp Body Handicap (= / -50). Only pick Over on low 2.0-2.75 lines with strong attacking form. Never make a heavy 1+/1.5/2+ body handicap a top-confidence/BANKER pick. Choose a balanced market (Under, low-line Over, or Body =/-50/+50) with the safest high-probability angle.',
  ]
    .filter(Boolean)
    .join('\n');
}

function clampConfidence(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 68;
  // Hard-cap at 92. VIP is 86-92 and FREE is 65-74; values 75-85 are ambiguous,
  // so snap them down to 74 to keep the gap and avoid accidental VIP leakage.
  const rounded = Math.round(n);
  if (rounded >= 75 && rounded < 86) return 74;
  return Math.max(0, Math.min(92, rounded));
}

function normalizeScore(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  const match = /^(\d{1,2})\s*[-:]\s*(\d{1,2})$/.exec(text);
  if (!match) return '1 - 0';
  return `${Number(match[1])} - ${Number(match[2])}`;
}

function trimAnalysis(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  const base = text || fallback;
  // Keep at most 2 sentences.
  const parts = base.match(/[^.!?。！？]+[.!?。！？]?/g)?.map((s) => s.trim()).filter(Boolean) ?? [base];
  let out = parts.slice(0, 2).join(' ').trim();
  if (out.length > 250) out = out.slice(0, 247).trimEnd() + '...';
  return out || fallback;
}

function normalizeDraft(
  raw: any,
  provider: string,
  body: NormalizedMyanmarOdds | null,
  goal: NormalizedMyanmarOdds | null
): AiDraft {
  let tipType = TIP_TYPES.includes(raw?.tipType) ? raw.tipType : 'HOME_WIN';
  let tip = typeof raw?.tip === 'string' && raw.tip.trim() ? raw.tip.trim() : 'Home win';
  let confidence = clampConfidence(raw?.confidence);

  // Hard safety: never allow OVER on inflated/high goal lines (>= 3.0 line).
  // This prevents model over-bias on 3+20/3.5/4-/4+ markets.
  if (tipType === 'OVER' && goal && goal.goalLine >= 3) {
    tipType = 'UNDER';
    tip = `Under ${goal.goalLine}`;
    confidence = Math.min(confidence, 74);
  }

  // High-confidence picks must not be heavy body handicaps (line >= 1).
  if (tipType === 'ASIAN_HANDICAP' && body && body.goalLine >= 1 && confidence >= 80) {
    confidence = 74;
  }

  return {
    tipType,
    tip,
    confidence,
    analysis: trimAnalysis(
      raw?.analysis,
      'Myanmar odds အပေါ် အခြေခံ၍ တန်ဖိုးရှိသော ရွေးချယ်မှုဖြစ်သည်။'
    ),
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

function buildFallbackDraft(
  input: AiDraftInput,
  body: NormalizedMyanmarOdds | null,
  goal: NormalizedMyanmarOdds | null
): AiDraft {
  const favHome = input.favoriteSide === 'HOME';
  const favAway = input.favoriteSide === 'AWAY';
  const pickAwayUnderdog = body && favHome;
  const pickHomeUnderdog = body && favAway;
  const pickGoal = !body && !!goal;
  const side = input.goalTotalSide === 'UNDER' ? 'UNDER' : 'OVER';

  let tipType = 'HOME_WIN';
  let tip = `${input.homeTeam} win`;
  let recommendedPick = `${input.homeTeam} ကို ရွေးချယ်ပါ`;
  let confidence = 58;

  if (pickAwayUnderdog) {
    tipType = 'ASIAN_HANDICAP';
    tip = `${input.awayTeam} ${input.bodyOddsRaw} (underdog)`;
    recommendedPick = `အဝေး ${input.awayTeam} ${input.bodyOddsRaw} (underdog) ရွေးပါ`;
    confidence = 63;
  } else if (pickHomeUnderdog) {
    tipType = 'ASIAN_HANDICAP';
    tip = `${input.homeTeam} ${input.bodyOddsRaw} (underdog)`;
    recommendedPick = `အိမ်ရှင် ${input.homeTeam} ${input.bodyOddsRaw} (underdog) ရွေးပါ`;
    confidence = 63;
  } else if (body) {
    tipType = 'ASIAN_HANDICAP';
    const favTeam = favAway ? input.awayTeam : input.homeTeam;
    tip = `${favTeam} ${input.bodyOddsRaw}`;
    recommendedPick = `${favAway ? 'အဝေး' : 'အိမ်ရှင်'} ${favTeam} ${input.bodyOddsRaw} ရွေးပါ`;
    confidence = 64;
  } else if (pickGoal) {
    tipType = side;
    tip = `${side === 'OVER' ? 'Over' : 'Under'} ${goal?.goalLine ?? ''}`.trim();
    recommendedPick = side === 'OVER' ? `ဂိုးပေါ် Over ${goal?.goalLine ?? ''} ရွေးပါ` : `ဂိုးအောက် Under ${goal?.goalLine ?? ''} ရွေးပါ`;
    confidence = 62;
  }

  const lineText = body
    ? `Body ${input.bodyOddsRaw}`
    : goal
      ? `Goal ${input.goalTotalRaw}`
      : 'odds မရှင်းလင်း';
  const analysis = body
    ? `${lineText} အပေါ် မူတည်၍ ${favAway ? input.awayTeam : input.homeTeam} ဘက်မှ ဦးစားပေးထားသော်လည်း တန်ဖိုးအနေဖြင့် ${recommendedPick.replace(' ရွေးပါ', '')} ကို ဦးစားပေးပါသည်။`.slice(0, 250)
    : `${input.homeTeam} vs ${input.awayTeam} ပွဲအတွက် ${lineText} ကို အခြေခံ၍ သတိထားရွေးချယ်သင့်သော ဈေးကွက်ဖြစ်ပါသည်။`.slice(0, 250);

  return {
    tipType,
    tip,
    confidence,
    analysis,
    predictedScore: '1 - 1',
    recommendedPick,
    provider: 'fallback',
    normalized: { body, goalTotal: goal },
  };
}

async function groqDraft(
  input: AiDraftInput,
  body: NormalizedMyanmarOdds | null,
  goal: NormalizedMyanmarOdds | null
): Promise<AiDraft> {
  if (!env.ai.groqApiKey) throw new Error('GROQ_API_KEY is not configured.');
  const payload = {
    model: env.ai.groqPredictionModel,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildUserPrompt(input, body, goal) },
    ],
    temperature: 0.2,
    maxTokens: PREDICTION_MAX_TOKENS,
    reasoningEffort: 'low' as const,
    timeoutMs: 60000,
  };

  try {
    const raw = await groqChatCompletion({ ...payload, responseFormat: { type: 'json_object' } });
    return normalizeDraft(raw, 'groq', body, goal);
  } catch (err) {
    console.warn('[aiPrediction] groq JSON draft failed, retrying once:', (err as Error).message);
    try {
      const raw = await groqChatCompletion(payload);
      return normalizeDraft(raw, 'groq', body, goal);
    } catch (retryErr) {
      console.warn('[aiPrediction] groq draft retry failed, using fallback:', (retryErr as Error).message);
      return buildFallbackDraft(input, body, goal);
    }
  }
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
async function enrichWithLiveForm(input: AiDraftInput): Promise<AiDraftInput> {
  if (input.homeStats || input.awayStats) return input;
  // Keep unit tests deterministic (they mock fetch for Groq only).
  if (env.nodeEnv === 'test') return input;
  try {
    const form = await getMatchFormContext(input.homeTeam, input.awayTeam);
    const line = formatMatchFormContext(form);
    if (!line) return input;
    // Feed the same context into both slots so prompt always sees it.
    return {
      ...input,
      homeStats: input.homeStats || line,
      awayStats: input.awayStats || 'See live form context above (same source).',
    };
  } catch {
    return input;
  }
}

export async function generatePredictionDraft(input: AiDraftInput): Promise<AiDraft> {
  const enriched = await enrichWithLiveForm(input);
  const body = enriched.bodyOddsRaw ? parseMyanmarOdds(enriched.bodyOddsRaw) : null;
  const goal = enriched.goalTotalRaw ? parseMyanmarOdds(enriched.goalTotalRaw) : null;

  if (enriched.bodyOddsRaw && !body) throw new Error('Invalid Myanmar body odds notation');
  if (enriched.goalTotalRaw && !goal) throw new Error('Invalid Myanmar goal total odds notation');

  const provider = env.ai.provider;
  if (provider === 'groq') return groqDraft(enriched, body, goal);
  if (provider === 'openai') return openAiDraft(enriched, body, goal);
  if (provider === 'anthropic') return anthropicDraft(enriched, body, goal);
  throw new Error(`Unsupported AI provider: ${String(provider)}`);
}
