import { prisma } from '../lib/prisma';
import { footballDayStart, footballDayEnd } from '../utils/bettingDay';
import { resolveInternationalOdds } from '../utils/marketGrading';

export const LEG_TARGET_MIN_ODDS = 1.28;
export const LEG_TARGET_MAX_ODDS = 1.65;
export const COMBO_TARGET_MIN_ODDS = 2.1;
export const COMBO_TARGET_MAX_ODDS = 3.8;
const COMBO_SWEET_SPOT_ODDS = 2.85;
const LEG_SWEET_SPOT_ODDS = 1.45;

const ML_MIN_WIN_PROBABILITY = 0.56;
const DC_MIN_PROBABILITY = 0.62;
const FALLBACK_MIN_PROBABILITY = 0.45;

export interface DailyComboCandidateLeg {
  predictionId: string;
  isFree: boolean;
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  market: 'DOUBLE_CHANCE' | '1X2';
  code: '1X' | 'X2' | '1' | '2';
  tipType: 'DOUBLE_CHANCE' | 'HOME_WIN' | 'AWAY_WIN';
  decimalOdds: number;
  probability: number;
  pickLabel: string;
}

export interface DailyThreeFoldCombo {
  footballDay: string;
  available: boolean;
  combinedOdds: number | null;
  combinedProbability: number | null;
  legs: DailyComboCandidateLeg[];
}

export interface SerializedDailyComboLeg {
  index: number;
  locked: boolean;
  placeholder?: boolean;
  predictionId: string | null;
  isFree: boolean | null;
  league: string | null;
  homeTeam: string | null;
  awayTeam: string | null;
  kickoff: string | null;
  market: 'DOUBLE_CHANCE' | '1X2' | null;
  code: '1X' | 'X2' | '1' | '2' | null;
  tipType: string | null;
  decimalOdds: number | null;
  probability: number | null;
  pickLabel: string | null;
}

export interface SerializedDailyCombo {
  footballDay: string;
  available: boolean;
  combinedOdds: number | null;
  combinedProbability: number | null;
  legs: SerializedDailyComboLeg[];
}

interface LegCandidate extends DailyComboCandidateLeg {
  matchId: string;
  startedRank: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function legBandPenalty(odds: number): number {
  if (odds < LEG_TARGET_MIN_ODDS) return LEG_TARGET_MIN_ODDS - odds;
  if (odds > LEG_TARGET_MAX_ODDS) return odds - LEG_TARGET_MAX_ODDS;
  return 0;
}

function compareCandidateQuality(a: LegCandidate, b: LegCandidate): number {
  if (a.startedRank !== b.startedRank) return a.startedRank - b.startedRank;
  const penaltyDiff = legBandPenalty(a.decimalOdds) - legBandPenalty(b.decimalOdds);
  if (Math.abs(penaltyDiff) > 1e-9) return penaltyDiff;
  const aInBand = a.decimalOdds >= LEG_TARGET_MIN_ODDS && a.decimalOdds <= LEG_TARGET_MAX_ODDS;
  const bInBand = b.decimalOdds >= LEG_TARGET_MIN_ODDS && b.decimalOdds <= LEG_TARGET_MAX_ODDS;
  if (aInBand !== bInBand) return aInBand ? -1 : 1;
  const centerDiff =
    Math.abs(a.decimalOdds - LEG_SWEET_SPOT_ODDS) - Math.abs(b.decimalOdds - LEG_SWEET_SPOT_ODDS);
  if (Math.abs(centerDiff) > 1e-9) return centerDiff;
  return b.probability - a.probability;
}

function scoreTriple(triple: LegCandidate[]): number {
  const combined = round2(triple.reduce((acc, leg) => acc * leg.decimalOdds, 1));
  const inCombinedBand =
    combined >= COMBO_TARGET_MIN_ODDS && combined <= COMBO_TARGET_MAX_ODDS;
  const probProduct = triple.reduce((acc, leg) => acc * leg.probability, 1);

  let score = inCombinedBand ? 100_000 : 0;
  for (const leg of triple) {
    score -= leg.startedRank * 200_000;
    if (
      leg.decimalOdds >= LEG_TARGET_MIN_ODDS &&
      leg.decimalOdds <= LEG_TARGET_MAX_ODDS
    ) {
      score += 8_000;
    }
    score -= legBandPenalty(leg.decimalOdds) * 6_000;
  }

  score -= Math.abs(combined - COMBO_SWEET_SPOT_ODDS) * 400;
  score += probProduct * 200;
  return score;
}

export function selectBestThreeFoldLegs(
  candidates: Array<DailyComboCandidateLeg & { matchId: string; startedRank?: number }>
): DailyComboCandidateLeg[] {
  const normalized: LegCandidate[] = candidates.map((candidate) => ({
    ...candidate,
    startedRank: candidate.startedRank ?? 0,
  }));

  const byMatch = new Map<string, LegCandidate[]>();
  for (const candidate of normalized) {
    const list = byMatch.get(candidate.matchId) ?? [];
    list.push(candidate);
    byMatch.set(candidate.matchId, list);
  }

  const bestPerMatch: LegCandidate[] = [];
  const extrasPerMatch: LegCandidate[] = [];
  for (const group of byMatch.values()) {
    const sorted = [...group].sort(compareCandidateQuality);
    bestPerMatch.push(sorted[0]);
    extrasPerMatch.push(...sorted.slice(1));
  }

  bestPerMatch.sort(compareCandidateQuality);
  extrasPerMatch.sort(compareCandidateQuality);

  let pool = [...bestPerMatch.slice(0, 16), ...extrasPerMatch.slice(0, 8)];
  if (pool.length > 26) pool = pool.slice(0, 26);

  let bestTriple: LegCandidate[] | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < pool.length; i += 1) {
    for (let j = i + 1; j < pool.length; j += 1) {
      if (pool[i].matchId === pool[j].matchId) continue;
      for (let k = j + 1; k < pool.length; k += 1) {
        if (pool[i].matchId === pool[k].matchId || pool[j].matchId === pool[k].matchId) {
          continue;
        }
        const triple = [pool[i], pool[j], pool[k]];
        const score = scoreTriple(triple);
        if (score > bestScore) {
          bestScore = score;
          bestTriple = triple;
        }
      }
    }
  }

  if (bestTriple) {
    const ordered = [...bestTriple].sort((a, b) => {
      if (b.probability !== a.probability) return b.probability - a.probability;
      return a.decimalOdds - b.decimalOdds;
    });
    const legs: DailyComboCandidateLeg[] = ordered.map(({ matchId: _m, startedRank: _s, ...leg }) => leg);
    return legs;
  }

  return [...byMatch.values()]
    .map((group) => group[0])
    .sort((a, b) => b.probability - a.probability)
    .slice(0, 3)
    .map(({ matchId: _m, startedRank: _s, ...leg }) => leg);
}

function candidatesForPrediction(
  row: any,
  now: Date,
  relaxed: boolean
): LegCandidate[] {
  const match = row.match;
  if (!match || match.archivedAt || match.status === 'FINISHED' || match.status === 'VOID') {
    return [];
  }

  const resolved = resolveInternationalOdds(row);
  const p = resolved.impliedProbabilities;
  const kickoff = new Date(match.kickoff);
  const base = {
    predictionId: String(row.id),
    matchId: String(row.matchId ?? match.id),
    isFree: Boolean(row.isFree),
    league: String(match.league ?? ''),
    homeTeam: String(match.homeTeam ?? ''),
    awayTeam: String(match.awayTeam ?? ''),
    kickoff: kickoff.toISOString(),
    startedRank: kickoff.getTime() < now.getTime() ? 1 : 0,
  };

  const out: LegCandidate[] = [];

  const homeWin = p.home >= p.away;
  const winProb = homeWin ? p.home : p.away;
  const rawMlOdds = Number(homeWin ? resolved.odds.home : resolved.odds.away);
  const mlOdds = round2(
    Number.isFinite(rawMlOdds) && rawMlOdds > 1 ? rawMlOdds : Math.max(1.05, 1 / Math.max(0.01, winProb))
  );
  if (
    (relaxed ? winProb >= FALLBACK_MIN_PROBABILITY && mlOdds >= 1.08 && mlOdds <= 3.0 : winProb >= ML_MIN_WIN_PROBABILITY && mlOdds >= 1.15 && mlOdds <= 2.0)
  ) {
    out.push({
      ...base,
      market: '1X2',
      code: homeWin ? '1' : '2',
      tipType: homeWin ? 'HOME_WIN' : 'AWAY_WIN',
      decimalOdds: mlOdds,
      probability: round4(winProb),
      pickLabel: homeWin ? `${match.homeTeam} Win` : `${match.awayTeam} Win`,
    });
  }

  const dc1X = p.home + p.draw;
  const dcX2 = p.draw + p.away;
  const useDc1X = dc1X >= dcX2;
  const dcCode: '1X' | 'X2' = useDc1X ? '1X' : 'X2';
  const dcProb = useDc1X ? dc1X : dcX2;
  const dcOdds = round2(Math.max(1.05, 1 / Math.max(0.01, dcProb)));
  if (
    (relaxed ? dcProb >= FALLBACK_MIN_PROBABILITY && dcOdds <= 2.2 : dcProb >= DC_MIN_PROBABILITY && dcOdds <= 1.85)
  ) {
    out.push({
      ...base,
      market: 'DOUBLE_CHANCE',
      code: dcCode,
      tipType: 'DOUBLE_CHANCE',
      decimalOdds: dcOdds,
      probability: round4(dcProb),
      pickLabel: `Double Chance ${dcCode}`,
    });
  }

  return out;
}

export async function buildDailyThreeFoldCombo(
  now: Date = new Date()
): Promise<DailyThreeFoldCombo> {
  const cycleStart = footballDayStart(now);
  const cycleEnd = footballDayEnd(now);
  const lookaheadEnd = new Date(Math.max(cycleEnd.getTime(), now.getTime() + 36 * 60 * 60 * 1000));

  const rows = await prisma.prediction.findMany({
    where: {
      isSkipped: false,
      resultStatus: 'PENDING',
      match: {
        archivedAt: null,
        status: { notIn: ['FINISHED', 'VOID'] },
        kickoff: { gte: cycleStart, lte: lookaheadEnd },
      },
    },
    include: { match: true },
    orderBy: [{ confidence: 'desc' }, { publishedAt: 'desc' }],
    take: 120,
  });

  const strictCandidates: LegCandidate[] = [];
  const relaxedCandidates: LegCandidate[] = [];
  const seenPredictions = new Set<string>();

  for (const row of rows) {
    if (seenPredictions.has(row.id)) continue;
    seenPredictions.add(row.id);
    strictCandidates.push(...candidatesForPrediction(row, now, false));
    relaxedCandidates.push(...candidatesForPrediction(row, now, true));
  }

  const strictDistinctMatches = new Set(strictCandidates.map((c) => c.matchId)).size;
  const poolCandidates =
    strictDistinctMatches >= 3
      ? strictCandidates
      : [...strictCandidates, ...relaxedCandidates];

  const legs = selectBestThreeFoldLegs(poolCandidates);
  const complete = legs.length === 3;
  const combinedOdds = complete
    ? round2(legs.reduce((acc, leg) => acc * leg.decimalOdds, 1))
    : null;
  const combinedProbability = complete
    ? round4(legs.reduce((acc, leg) => acc * leg.probability, 1))
    : null;

  return {
    footballDay: cycleStart.toISOString().slice(0, 10),
    available: complete,
    combinedOdds,
    combinedProbability,
    legs,
  };
}

export function serializeDailyCombo(
  combo: DailyThreeFoldCombo,
  canViewFull: boolean
): SerializedDailyCombo {
  const legs: SerializedDailyComboLeg[] = [];

  for (let slot = 1; slot <= 3; slot += 1) {
    const leg = combo.legs[slot - 1] ?? null;
    if (!leg) {
      legs.push({
        index: slot,
        locked: false,
        placeholder: true,
        predictionId: null,
        isFree: null,
        league: null,
        homeTeam: null,
        awayTeam: null,
        kickoff: null,
        market: null,
        code: null,
        tipType: null,
        decimalOdds: null,
        probability: null,
        pickLabel: null,
      });
      continue;
    }

    const locked = slot === 3 && !canViewFull;
    legs.push({
      index: slot,
      locked,
      predictionId: locked ? null : leg.predictionId,
      isFree: locked ? null : leg.isFree,
      league: locked ? null : leg.league || null,
      homeTeam: locked ? null : leg.homeTeam,
      awayTeam: locked ? null : leg.awayTeam,
      kickoff: locked ? null : leg.kickoff,
      market: locked ? null : leg.market,
      code: locked ? null : leg.code,
      tipType: locked ? null : leg.tipType,
      decimalOdds: locked ? null : leg.decimalOdds,
      probability: locked ? null : leg.probability,
      pickLabel: locked ? null : leg.pickLabel,
    });
  }

  return {
    footballDay: combo.footballDay,
    available: combo.available,
    combinedOdds: combo.combinedOdds,
    combinedProbability: combo.combinedProbability,
    legs,
  };
}
