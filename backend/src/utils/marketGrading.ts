import { parseMyanmarOdds } from './myanmarOdds';

export type DoubleChanceCode = '1X' | 'X2' | '12';
export type BttsCode = 'Yes' | 'No';
export type SpecialMarketType = 'DOUBLE_CHANCE' | 'BTTS' | 'HT_FT';

export interface ThreeWayOdds {
  home: number;
  draw: number;
  away: number;
}

export interface ImpliedProbabilities1x2 {
  home: number;
  draw: number;
  away: number;
}

export interface ResolvedInternationalOdds {
  odds: ThreeWayOdds;
  impliedProbabilities: ImpliedProbabilities1x2;
  source: 'bookmaker' | 'consensus' | 'derived';
}

export function parseScoreText(value: unknown): { home: number; away: number } | null {
  const match = String(value ?? '').trim().match(/(\d+)\s*[-:]\s*(\d+)/);
  if (!match) return null;
  const home = Number(match[1]);
  const away = Number(match[2]);
  if (!Number.isInteger(home) || !Number.isInteger(away)) return null;
  return { home, away };
}

export function resolveActualGoals(match: {
  homeScore?: number | null;
  awayScore?: number | null;
  finalScore?: string | null;
} | null | undefined): { home: number | null; away: number | null } {
  if (
    match &&
    typeof match.homeScore === 'number' &&
    Number.isFinite(match.homeScore) &&
    typeof match.awayScore === 'number' &&
    Number.isFinite(match.awayScore)
  ) {
    return { home: match.homeScore, away: match.awayScore };
  }
  const parsed = parseScoreText(match?.finalScore);
  if (parsed) return { home: parsed.home, away: parsed.away };
  return { home: null, away: null };
}

export function normalizeDoubleChanceCode(raw: unknown): DoubleChanceCode | null {
  const value = String(raw ?? '').trim().toUpperCase();
  if (!value) return null;
  if (/\b1\s*X\b/.test(value) || value.includes('HOME OR DRAW') || value.startsWith('1X')) return '1X';
  if (/\bX\s*2\b/.test(value) || value.includes('DRAW OR AWAY') || value.startsWith('X2')) return 'X2';
  if (/\b12\b/.test(value) || value.includes('HOME OR AWAY') || value.startsWith('12')) return '12';
  return null;
}

export function normalizeBttsCode(raw: unknown): BttsCode | null {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith('yes') || /\bgg\b/.test(value)) return 'Yes';
  if (value.startsWith('no') || /\bng\b/.test(value)) return 'No';
  return null;
}

export function normalizeHtFtCode(raw: unknown): string | null {
  const value = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
  const match = value.match(/([12X])\/([12X])/);
  return match ? `${match[1]}/${match[2]}` : null;
}

export function normalizeSpecialMarketType(raw: unknown): SpecialMarketType | null {
  const value = String(raw ?? '').trim().toUpperCase().replace(/[\s/-]+/g, '_');
  if (value === 'DOUBLE_CHANCE' || value === 'DC') return 'DOUBLE_CHANCE';
  if (value === 'BTTS' || value === 'BTTS_YES' || value === 'BTTS_NO') return 'BTTS';
  if (value === 'HT_FT' || value === 'HTFT') return 'HT_FT';
  return null;
}

export function gradeDoubleChance(
  doubleChance: unknown,
  home: number | null,
  away: number | null
): boolean | null {
  if (home == null || away == null) return null;
  const code = normalizeDoubleChanceCode(doubleChance);
  if (code === '1X') return home >= away;
  if (code === 'X2') return away >= home;
  if (code === '12') return home !== away;
  return null;
}

export function gradeBtts(
  btts: unknown,
  home: number | null,
  away: number | null
): boolean | null {
  if (home == null || away == null) return null;
  const value = String(btts ?? '').trim();
  if (value.startsWith('Yes') || value.startsWith('yes') || value.startsWith('YES')) {
    return home > 0 && away > 0;
  }
  if (value.startsWith('No') || value.startsWith('no') || value.startsWith('NO')) {
    return home === 0 || away === 0;
  }
  return null;
}

function resultToken(goalsFor: number, goalsAgainst: number): '1' | 'X' | '2' {
  if (goalsFor > goalsAgainst) return '1';
  if (goalsFor < goalsAgainst) return '2';
  return 'X';
}

export function gradeHtFt(
  htFt: unknown,
  htHome: number | null | undefined,
  htAway: number | null | undefined,
  ftHome: number | null,
  ftAway: number | null
): boolean | null {
  if (htHome == null || htAway == null || ftHome == null || ftAway == null) return null;
  const code = normalizeHtFtCode(htFt);
  if (!code) return null;
  const [htToken, ftToken] = code.split('/');
  return `${resultToken(htHome, htAway)}/${resultToken(ftHome, ftAway)}` === `${htToken}/${ftToken}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function poissonProbabilities(lambda: number, maxGoals = 12): number[] {
  const probs: number[] = [];
  let term = Math.exp(-lambda);
  probs.push(term);
  for (let k = 1; k <= maxGoals; k += 1) {
    term = (term * lambda) / k;
    probs.push(term);
  }
  return probs;
}

/**
 * De-vigged 1X2 implied probabilities from decimal odds, rounded to 4 decimals
 * and adjusted so the three probabilities always sum to exactly 1.
 */
export function impliedProbabilitiesFromOdds(
  home: number,
  draw: number,
  away: number
): ImpliedProbabilities1x2 {
  const rawHome = home > 1 ? 1 / home : 0;
  const rawDraw = draw > 1 ? 1 / draw : 0;
  const rawAway = away > 1 ? 1 / away : 0;
  const total = rawHome + rawDraw + rawAway;
  if (!(total > 0)) return { home: 0.3333, draw: 0.3334, away: 0.3333 };

  const exact = [rawHome / total, rawDraw / total, rawAway / total];
  const rounded = exact.map((p) => Math.floor(p * 10000) / 10000);
  let remainder = Math.round((1 - (rounded[0] + rounded[1] + rounded[2])) * 10000);
  const order = exact
    .map((p, index) => ({ index, frac: p * 10000 - Math.floor(p * 10000) }))
    .sort((a, b) => b.frac - a.frac);
  let cursor = 0;
  while (remainder > 0) {
    rounded[order[cursor % 3].index] += 0.0001;
    remainder -= 1;
    cursor += 1;
  }
  return { home: round4(rounded[0]), draw: round4(rounded[1]), away: round4(rounded[2]) };
}

export interface FairOddsInput {
  tipType?: string | null;
  bodyOddsRaw?: string | null;
  bodyGoalLine?: number | null;
  bodyModifierPct?: number | null;
  bodySelection?: string | null;
  goalTotalRaw?: string | null;
  goalGoalLine?: number | null;
  goalModifierPct?: number | null;
  goalTotalSide?: string | null;
  predictedScore?: string | null;
}

/**
 * Derive fair 1X2 decimal odds for legacy/unpriced fixtures from Myanmar lines
 * (body handicap + goal total + juice) blended with the AI predicted score
 * using a Poisson goal model. Never depends on external network calls.
 */
export function deriveFairOneXTwoOdds(input: FairOddsInput): {
  odds: ThreeWayOdds;
  probabilities: ImpliedProbabilities1x2;
} {
  const bodyParsed = input.bodyOddsRaw ? parseMyanmarOdds(input.bodyOddsRaw) : null;
  const bodyLine = bodyParsed ? bodyParsed.goalLine : input.bodyGoalLine ?? null;
  const bodyMod = bodyParsed ? bodyParsed.modifierPct : input.bodyModifierPct ?? 0;

  let supremacy = 0;
  if (bodyLine != null && Number.isFinite(bodyLine)) {
    const giverMargin = clamp(bodyLine - (bodyMod ?? 0) * 0.55, -1, 5);
    supremacy = input.bodySelection === 'AWAY' ? -giverMargin : giverMargin;
  } else if (input.tipType === 'HOME_WIN') {
    supremacy = 0.7;
  } else if (input.tipType === 'AWAY_WIN') {
    supremacy = -0.7;
  }

  const goalParsed = input.goalTotalRaw ? parseMyanmarOdds(input.goalTotalRaw) : null;
  const goalLine = goalParsed ? goalParsed.goalLine : input.goalGoalLine ?? null;
  const goalMod = goalParsed ? goalParsed.modifierPct : input.goalModifierPct ?? 0;

  let totalGoals = 2.65;
  if (goalLine != null && Number.isFinite(goalLine)) {
    totalGoals = clamp(goalLine - (goalMod ?? 0) * 0.32, 1.0, 5.5);
  }

  const predicted = parseScoreText(input.predictedScore);
  if (predicted) {
    supremacy = supremacy * 0.7 + (predicted.home - predicted.away) * 0.3;
    totalGoals = clamp(totalGoals * 0.65 + (predicted.home + predicted.away) * 0.35, 1.0, 5.5);
  }

  const lambdaHome = clamp((totalGoals + supremacy) / 2, 0.15, 5.5);
  const lambdaAway = clamp((totalGoals - supremacy) / 2, 0.15, 5.5);

  const homePmf = poissonProbabilities(lambdaHome);
  const awayPmf = poissonProbabilities(lambdaAway);
  let pHome = 0;
  let pDraw = 0;
  let pAway = 0;
  for (let h = 0; h < homePmf.length; h += 1) {
    for (let a = 0; a < awayPmf.length; a += 1) {
      const joint = homePmf[h] * awayPmf[a];
      if (h > a) pHome += joint;
      else if (h === a) pDraw += joint;
      else pAway += joint;
    }
  }

  const rawSum = pHome + pDraw + pAway || 1;
  const floor = 0.015;
  const normalized = [pHome / rawSum, pDraw / rawSum, pAway / rawSum].map((p) => Math.max(floor, p));
  const normSum = normalized[0] + normalized[1] + normalized[2];

  const home = Math.max(1.05, round2(1 / (normalized[0] / normSum)));
  const draw = Math.max(1.05, round2(1 / (normalized[1] / normSum)));
  const away = Math.max(1.05, round2(1 / (normalized[2] / normSum)));

  return {
    odds: { home, draw, away },
    probabilities: impliedProbabilitiesFromOdds(home, draw, away),
  };
}

export function resolveInternationalOdds(prediction: FairOddsInput & {
  intlHomeOdds?: number | null;
  intlDrawOdds?: number | null;
  intlAwayOdds?: number | null;
  intlOddsSource?: string | null;
}): ResolvedInternationalOdds {
  const storedHome = Number(prediction.intlHomeOdds);
  const storedDraw = Number(prediction.intlDrawOdds);
  const storedAway = Number(prediction.intlAwayOdds);
  if (
    prediction.intlHomeOdds != null &&
    prediction.intlDrawOdds != null &&
    prediction.intlAwayOdds != null &&
    Number.isFinite(storedHome) &&
    Number.isFinite(storedDraw) &&
    Number.isFinite(storedAway) &&
    storedHome > 1 &&
    storedDraw > 1 &&
    storedAway > 1
  ) {
    const odds = { home: round2(storedHome), draw: round2(storedDraw), away: round2(storedAway) };
    const source =
      prediction.intlOddsSource === 'consensus' || prediction.intlOddsSource === 'derived'
        ? prediction.intlOddsSource
        : 'bookmaker';
    return { odds, impliedProbabilities: impliedProbabilitiesFromOdds(odds.home, odds.draw, odds.away), source };
  }

  const derived = deriveFairOneXTwoOdds(prediction);
  return { odds: derived.odds, impliedProbabilities: derived.probabilities, source: 'derived' };
}

export function isMyanmarHitStatus(resultStatus: string | null | undefined): boolean | null {
  if (resultStatus === 'WIN' || resultStatus === 'HALF_WIN') return true;
  if (resultStatus === 'LOSS' || resultStatus === 'HALF_LOSS') return false;
  return null;
}

export function hasMyanmarOddsMarket(row: {
  tipType?: string | null;
  bodyOddsRaw?: string | null;
  goalTotalRaw?: string | null;
}): boolean {
  return (
    Boolean(row.bodyOddsRaw || row.goalTotalRaw) ||
    row.tipType === 'ASIAN_HANDICAP' ||
    row.tipType === 'OVER' ||
    row.tipType === 'UNDER'
  );
}

export interface MarketWinRates {
  all: number;
  vip: number;
  doubleChance: number;
  btts: number;
  myanmarOdds: number;
}

function myanmarWinRate(rows: Array<{ resultStatus?: string | null }>): number {
  let wins = 0;
  let losses = 0;
  let pushes = 0;
  for (const row of rows) {
    if (row.resultStatus === 'WIN' || row.resultStatus === 'HALF_WIN') wins += 1;
    else if (row.resultStatus === 'LOSS' || row.resultStatus === 'HALF_LOSS') losses += 1;
    else if (row.resultStatus === 'PUSH') pushes += 1;
  }
  const decisive = wins + losses + pushes;
  return decisive > 0 ? wins / decisive : 0;
}

export function computeMarketWinRates(rows: Array<{
  resultStatus?: string | null;
  isFree?: boolean | null;
  isVip?: boolean | null;
  tipType?: string | null;
  bodyOddsRaw?: string | null;
  goalTotalRaw?: string | null;
  doubleChanceHit?: boolean | null;
  bttsHit?: boolean | null;
}>): MarketWinRates {
  const vipRows = rows.filter((row) => row.isVip === true || row.isFree === false);
  const dcGraded = rows.filter((row) => typeof row.doubleChanceHit === 'boolean');
  const bttsGraded = rows.filter((row) => typeof row.bttsHit === 'boolean');
  const myanmarRows = rows.filter((row) => hasMyanmarOddsMarket(row));

  const dcHits = dcGraded.filter((row) => row.doubleChanceHit === true).length;
  const bttsHits = bttsGraded.filter((row) => row.bttsHit === true).length;

  return {
    all: myanmarWinRate(rows),
    vip: myanmarWinRate(vipRows),
    doubleChance: dcGraded.length > 0 ? dcHits / dcGraded.length : 0,
    btts: bttsGraded.length > 0 ? bttsHits / bttsGraded.length : 0,
    myanmarOdds: myanmarWinRate(myanmarRows),
  };
}

export function extractConsensusOneXTwo(consensus: unknown): ThreeWayOdds | null {
  if (!consensus || typeof consensus !== 'object') return null;
  const value = consensus as {
    odds?: { home?: unknown; draw?: unknown; away?: unknown };
    implied?: { home?: unknown; draw?: unknown; away?: unknown };
  };
  const oddsHome = Number(value.odds?.home);
  const oddsDraw = Number(value.odds?.draw);
  const oddsAway = Number(value.odds?.away);
  if (
    value.odds &&
    Number.isFinite(oddsHome) &&
    Number.isFinite(oddsDraw) &&
    Number.isFinite(oddsAway) &&
    oddsHome > 1 &&
    oddsDraw > 1 &&
    oddsAway > 1
  ) {
    return { home: round2(oddsHome), draw: round2(oddsDraw), away: round2(oddsAway) };
  }

  const pHome = Number(value.implied?.home);
  const pDraw = Number(value.implied?.draw);
  const pAway = Number(value.implied?.away);
  if (
    value.implied &&
    Number.isFinite(pHome) &&
    Number.isFinite(pDraw) &&
    Number.isFinite(pAway) &&
    pHome > 0 &&
    pDraw > 0 &&
    pAway > 0
  ) {
    const sum = pHome + pDraw + pAway;
    return {
      home: Math.max(1.05, round2(sum / pHome)),
      draw: Math.max(1.05, round2(sum / pDraw)),
      away: Math.max(1.05, round2(sum / pAway)),
    };
  }
  return null;
}
