import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { settlePrediction } from '../utils/myanmarOdds';
import { teamNameSimilarity } from '../utils/teamMatch';
import type { ExtractedResult } from './resultExtraction';
import { refreshBankerFlag } from './banker';

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_TEAM_SIMILARITY = 0.58;

interface CandidateMatch {
  id: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: Date;
  status: string;
  finalScore: string | null;
  predictions: {
    id: string;
    tipType: string;
    bodyGoalLine: number | null;
    bodyModifierPct: number | null;
    bodySelection: string | null;
    goalGoalLine: number | null;
    goalModifierPct: number | null;
    goalTotalSide: string | null;
    resultStatus: string;
  }[];
}

interface CandidateChoice {
  candidate: CandidateMatch;
  score: number;
  orientation: 'HOME' | 'AWAY';
}

export interface SettledResultMatch {
  matchId: string;
  fixture: string;
  league: string;
  kickoff: string;
  finalScore: string;
  orientation: 'HOME' | 'AWAY';
  settled: number;
}

export interface UnmatchedResult {
  homeTeam: string;
  awayTeam: string;
  finalScore: string;
}

export interface ResultSettlementSummary {
  matched: number;
  settled: number;
  skipped: number;
  unmatched: number;
  matches: SettledResultMatch[];
  unmatchedResults: UnmatchedResult[];
}

function pickCandidate(
  result: ExtractedResult,
  candidates: CandidateMatch[]
): CandidateChoice | null {
  let best: CandidateChoice | null = null;

  for (const candidate of candidates) {
    const direct =
      (teamNameSimilarity(result.homeTeam, candidate.homeTeam) +
        teamNameSimilarity(result.awayTeam, candidate.awayTeam)) /
      2;
    const swapped =
      (teamNameSimilarity(result.homeTeam, candidate.awayTeam) +
        teamNameSimilarity(result.awayTeam, candidate.homeTeam)) /
      2;
    const orientation: 'HOME' | 'AWAY' = direct >= swapped ? 'HOME' : 'AWAY';
    const score = Math.max(direct, swapped);

    if (score >= MIN_TEAM_SIMILARITY && (!best || score > best.score)) {
      best = { candidate, score, orientation };
    }
  }

  return best;
}

/**
 * Reconcile extracted 555Mix past results with our stored matches, record the
 * final score and settle every attached prediction using Myanmar odds rules.
 * Already-settled identical results are skipped, not re-settled.
 */
export async function settleExtractedResults(
  results: ExtractedResult[],
  now: Date = new Date()
): Promise<ResultSettlementSummary> {
  const from = new Date(now.getTime() - (env.football.finishedLookbackDays + 3) * DAY_MS);
  const to = new Date(now.getTime() + DAY_MS);

  // Include archived matches so results for previous 12:00 PM MMT cycles can
  // still be corrected/settled from a "ပွဲစဉ်ဟောင်းများ" screenshot.
  const candidates = (await prisma.match.findMany({
    where: {
      kickoff: { gte: from, lte: to },
      status: { not: 'VOID' },
      predictions: { some: {} },
    },
    include: {
      predictions: {
        select: {
          id: true,
          tipType: true,
          bodyGoalLine: true,
          bodyModifierPct: true,
          bodySelection: true,
          goalGoalLine: true,
          goalModifierPct: true,
          goalTotalSide: true,
          resultStatus: true,
        },
      },
    },
    orderBy: { kickoff: 'desc' },
  })) as CandidateMatch[];

  const used = new Set<string>();
  const matches: SettledResultMatch[] = [];
  const unmatchedResults: UnmatchedResult[] = [];
  let settled = 0;
  let skipped = 0;

  for (const result of results) {
    const available = candidates.filter((candidate) => !used.has(candidate.id));
    const choice = pickCandidate(result, available);
    if (!choice) {
      unmatchedResults.push({
        homeTeam: result.homeTeam,
        awayTeam: result.awayTeam,
        finalScore: result.finalScore,
      });
      continue;
    }

    used.add(choice.candidate.id);
    const { candidate, orientation } = choice;
    const homeScore = orientation === 'HOME' ? result.homeScore : result.awayScore;
    const awayScore = orientation === 'HOME' ? result.awayScore : result.homeScore;
    const finalScore = `${homeScore} - ${awayScore}`;

    const alreadySettled =
      candidate.status === 'FINISHED' &&
      candidate.finalScore === finalScore &&
      candidate.predictions.every((prediction) => prediction.resultStatus !== 'PENDING');

    if (alreadySettled) {
      skipped += 1;
      matches.push({
        matchId: candidate.id,
        fixture: `${candidate.homeTeam} vs ${candidate.awayTeam}`,
        league: candidate.league,
        kickoff: candidate.kickoff.toISOString(),
        finalScore,
        orientation,
        settled: 0,
      });
      continue;
    }

    const updates = candidate.predictions.map((prediction) => {
      const settlement = settlePrediction(prediction, homeScore, awayScore);
      return prisma.prediction.update({
        where: { id: prediction.id },
        data: {
          resultStatus: settlement.outcome,
          profitUnits: settlement.profitUnits,
          settledAt: now,
        },
      });
    });

    await prisma.$transaction([
      prisma.match.update({
        where: { id: candidate.id },
        data: {
          status: 'FINISHED',
          homeScore,
          awayScore,
          finalScore,
        },
      }),
      ...updates,
    ]);

    settled += candidate.predictions.length;
    matches.push({
      matchId: candidate.id,
      fixture: `${candidate.homeTeam} vs ${candidate.awayTeam}`,
      league: candidate.league,
      kickoff: candidate.kickoff.toISOString(),
      finalScore,
      orientation,
      settled: candidate.predictions.length,
    });
  }

  if (settled > 0) {
    await refreshBankerFlag();
  }

  return {
    matched: matches.length,
    settled,
    skipped,
    unmatched: unmatchedResults.length,
    matches,
    unmatchedResults,
  };
}
