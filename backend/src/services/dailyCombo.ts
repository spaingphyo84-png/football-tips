import { prisma } from '../lib/prisma';
import { footballDayStart, footballDayEnd } from '../utils/bettingDay';
import { resolveInternationalOdds } from '../utils/marketGrading';

const DC_PREFERRED_PROBABILITY = 0.7;
const FAVORITE_MIN_WIN_PROBABILITY = 0.58;
const FAVORITE_MAX_PROB_GAP_VS_DC = 0.14;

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

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function pickLegForPrediction(
  row: any,
  now: Date
): (DailyComboCandidateLeg & { startedRank: number }) | null {
  const match = row.match;
  if (!match || match.archivedAt || match.status === 'FINISHED' || match.status === 'VOID') {
    return null;
  }

  const resolved = resolveInternationalOdds(row);
  const p = resolved.impliedProbabilities;
  const dc1X = p.home + p.draw;
  const dcX2 = p.draw + p.away;
  const useDc1X = dc1X >= dcX2;
  const dcCode: '1X' | 'X2' = useDc1X ? '1X' : 'X2';
  const dcProb = useDc1X ? dc1X : dcX2;
  const dcOdds = round2(Math.max(1.05, 1 / Math.max(0.01, dcProb)));

  const homeWin = p.home >= p.away;
  const favProb = homeWin ? p.home : p.away;
  const favOdds = homeWin ? resolved.odds.home : resolved.odds.away;

  const useFavorite =
    favProb >= FAVORITE_MIN_WIN_PROBABILITY &&
    favProb >= dcProb - FAVORITE_MAX_PROB_GAP_VS_DC &&
    (dcProb < DC_PREFERRED_PROBABILITY || favProb >= dcProb - 0.06);

  const kickoff = new Date(match.kickoff);
  const base = {
    predictionId: String(row.id),
    isFree: Boolean(row.isFree),
    league: String(match.league ?? ''),
    homeTeam: String(match.homeTeam ?? ''),
    awayTeam: String(match.awayTeam ?? ''),
    kickoff: kickoff.toISOString(),
  };

  if (useFavorite) {
    return {
      ...base,
      market: '1X2',
      code: homeWin ? '1' : '2',
      tipType: homeWin ? 'HOME_WIN' : 'AWAY_WIN',
      decimalOdds: round2(Math.max(1.05, Number(favOdds) || 1.5)),
      probability: round4(favProb),
      pickLabel: homeWin ? `${match.homeTeam} Win` : `${match.awayTeam} Win`,
      startedRank: kickoff.getTime() < now.getTime() ? 1 : 0,
    };
  }

  return {
    ...base,
    market: 'DOUBLE_CHANCE',
    code: dcCode,
    tipType: 'DOUBLE_CHANCE',
    decimalOdds: dcOdds,
    probability: round4(dcProb),
    pickLabel: `Double Chance ${dcCode}`,
    startedRank: kickoff.getTime() < now.getTime() ? 1 : 0,
  };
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

  const seenMatches = new Set<string>();
  const candidates: Array<DailyComboCandidateLeg & { startedRank: number }> = [];
  for (const row of rows) {
    if (!row.matchId || seenMatches.has(row.matchId)) continue;
    seenMatches.add(row.matchId);
    const leg = pickLegForPrediction(row, now);
    if (leg) candidates.push(leg);
  }

  candidates.sort((a, b) => {
    if (a.startedRank !== b.startedRank) return a.startedRank - b.startedRank;
    if (b.probability !== a.probability) return b.probability - a.probability;
    return new Date(a.kickoff).getTime() - new Date(b.kickoff).getTime();
  });

  const legs: DailyComboCandidateLeg[] = candidates.slice(0, 3).map(({ startedRank: _startedRank, ...leg }) => leg);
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
      league: leg.league || null,
      homeTeam: locked ? null : leg.homeTeam,
      awayTeam: locked ? null : leg.awayTeam,
      kickoff: leg.kickoff,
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
