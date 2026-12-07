import { env } from '../config/env';
import { parseMyanmarOdds, NormalizedMyanmarOdds } from '../utils/myanmarOdds';

export interface AiDraftInput {
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff?: string;
  bodyOddsRaw?: string;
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
  provider: string;
  normalized: {
    body: NormalizedMyanmarOdds | null;
    goalTotal: NormalizedMyanmarOdds | null;
  };
}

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
You MUST understand Myanmar odds notation used for Body (Asian handicap) and Goal Total markets:
- The integer before "-" or "+" is the goal line (0, 1, 2, 3...).
- "-" means a MINUS percentage modifier applied at the exact line: e.g. "1-50" = goal line 1;
  if the margin equals 1 goal the favorite LOSES 50% of the stake.
- "+" means a PLUS percentage modifier applied at the exact line: e.g. "2+30" = goal line 2;
  if the margin/total equals 2 goals the favorite/over WINS 30% of the stake.
- "=" means level / 0 handicap (a draw is a push/void).
The modifier percentage is a stake adjustment at the exact line, NOT a standard Asian
quarter-ball line shift. Reason about the handicap direction and goal line before choosing a tip.

Return ONLY a JSON object with keys:
  "tipType"   one of ${TIP_TYPES.join(', ')}
  "tip"       a short human-readable pick (e.g. "Home -1.5" or "Over 2.5")
  "confidence" integer 0-100
  "analysis"  2-4 sentences explaining the reasoning and the Myanmar odds interpretation.
Do not wrap the JSON in markdown fences.`;

function buildUserPrompt(input: AiDraftInput, body: NormalizedMyanmarOdds | null, goal: NormalizedMyanmarOdds | null): string {
  return [
    `League: ${input.league}`,
    `Match: ${input.homeTeam} (home) vs ${input.awayTeam} (away)`,
    input.kickoff ? `Kickoff: ${input.kickoff}` : null,
    input.bodyOddsRaw
      ? `Myanmar Body odds: "${input.bodyOddsRaw}" -> goalLine ${body?.goalLine}, modifierPct ${body?.modifierPct}${
          input.bodySelection ? `, selection ${input.bodySelection}` : ''
        }`
      : 'Myanmar Body odds: not provided',
    input.goalTotalRaw
      ? `Myanmar Goal Total odds: "${input.goalTotalRaw}" -> goalLine ${goal?.goalLine}, modifierPct ${goal?.modifierPct}${
          input.goalTotalSide ? `, side ${input.goalTotalSide}` : ''
        }`
      : 'Myanmar Goal Total odds: not provided',
    input.homeStats ? `Home team stats: ${input.homeStats}` : null,
    input.awayStats ? `Away team stats: ${input.awayStats}` : null,
    'Draft the best prediction.',
  ]
    .filter(Boolean)
    .join('\n');
}

function clampConfidence(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 60;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function normalizeDraft(raw: any, provider: string, body: NormalizedMyanmarOdds | null, goal: NormalizedMyanmarOdds | null): AiDraft {
  const tipType = TIP_TYPES.includes(raw?.tipType) ? raw.tipType : 'HOME_WIN';
  return {
    tipType,
    tip: typeof raw?.tip === 'string' && raw.tip.trim() ? raw.tip.trim() : 'Home win',
    confidence: clampConfidence(raw?.confidence),
    analysis:
      typeof raw?.analysis === 'string' && raw.analysis.trim()
        ? raw.analysis.trim()
        : 'No analysis provided.',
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
  return JSON.parse(cleaned);
}

/**
 * Deterministic local draft used when AI_PROVIDER=mock or when no API key is configured.
 */
function mockDraft(input: AiDraftInput, body: NormalizedMyanmarOdds | null, goal: NormalizedMyanmarOdds | null): AiDraft {
  let tipType = 'HOME_WIN';
  let tip = `${input.homeTeam} to win`;
  let confidence = 62;

  if (body && input.bodySelection === 'AWAY') {
    tipType = 'ASIAN_HANDICAP';
    tip = `${input.awayTeam} ${input.bodyOddsRaw}`;
  } else if (body) {
    tipType = 'ASIAN_HANDICAP';
    tip = `${input.homeTeam} ${input.bodyOddsRaw}`;
  } else if (goal && input.goalTotalSide === 'UNDER') {
    tipType = 'UNDER';
    tip = `Under ${goal.goalLine}`;
  } else if (goal) {
    tipType = 'OVER';
    tip = `Over ${goal.goalLine}`;
  }

  if (body) confidence += body.goalLine >= 1 ? 4 : 0;
  if (goal) confidence += 2;
  confidence = Math.max(50, Math.min(80, confidence));

  const parts = [
    `Local analysis for ${input.homeTeam} vs ${input.awayTeam} in the ${input.league}.`,
  ];
  if (body) {
    parts.push(
      `Myanmar body line "${input.bodyOddsRaw}" is goal line ${body.goalLine} with a ${body.modifierPct >= 0 ? '+' : ''}${body.modifierPct.toFixed(2)} exact-line modifier.`
    );
  }
  if (goal) {
    parts.push(
      `Goal total line "${input.goalTotalRaw}" is ${goal.goalLine} goals with a ${goal.modifierPct >= 0 ? '+' : ''}${goal.modifierPct.toFixed(2)} modifier.`
    );
  }
  parts.push(`Lean: ${tip}.`);

  return {
    tipType,
    tip,
    confidence,
    analysis: parts.join(' '),
    provider: 'mock',
    normalized: { body, goalTotal: goal },
  };
}

async function openAiDraft(input: AiDraftInput, body: NormalizedMyanmarOdds | null, goal: NormalizedMyanmarOdds | null): Promise<AiDraft> {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.ai.openaiApiKey}`,
    },
    body: JSON.stringify({
      model: env.ai.openaiModel,
      temperature: 0.4,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(input, body, goal) },
      ],
    }),
    signal: AbortSignal.timeout(20000),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`OpenAI request failed (${response.status}): ${detail.slice(0, 200)}`);
  }

  const data: any = await response.json();
  const content = data?.choices?.[0]?.message?.content ?? '{}';
  return normalizeDraft(parseJsonContent(content), 'openai', body, goal);
}

async function anthropicDraft(input: AiDraftInput, body: NormalizedMyanmarOdds | null, goal: NormalizedMyanmarOdds | null): Promise<AiDraft> {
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
    signal: AbortSignal.timeout(20000),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Anthropic request failed (${response.status}): ${detail.slice(0, 200)}`);
  }

  const data: any = await response.json();
  const content = data?.content?.[0]?.text ?? '{}';
  return normalizeDraft(parseJsonContent(content), 'anthropic', body, goal);
}

/**
 * Provider-agnostic AI draft generator.
 * Falls back to deterministic mock mode when the provider is "mock" or its key is missing.
 */
export async function generatePredictionDraft(input: AiDraftInput): Promise<AiDraft> {
  const body = input.bodyOddsRaw ? parseMyanmarOdds(input.bodyOddsRaw) : null;
  const goal = input.goalTotalRaw ? parseMyanmarOdds(input.goalTotalRaw) : null;

  if (input.bodyOddsRaw && !body) {
    throw new Error('Invalid Myanmar body odds notation');
  }
  if (input.goalTotalRaw && !goal) {
    throw new Error('Invalid Myanmar goal total odds notation');
  }

  const provider = env.ai.provider;
  if (provider === 'openai' && env.ai.openaiApiKey) {
    return openAiDraft(input, body, goal);
  }
  if (provider === 'anthropic' && env.ai.anthropicApiKey) {
    return anthropicDraft(input, body, goal);
  }

  return mockDraft(input, body, goal);
}
