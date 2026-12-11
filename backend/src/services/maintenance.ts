import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { settlePrediction } from '../utils/myanmarOdds';
import { teamNameSimilarity } from '../utils/teamMatch';
import { refreshBankerFlag } from './banker';
import {
  bettingCycleLabel,
  footballDayEnd,
  footballDayStart,
  footballDayWindowLabel,
  nextFootballDayStart,
} from '../utils/bettingDay';

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_WINDOW_MS = 36 * 60 * 60 * 1000;
const MIN_TEAM_SIMILARITY = 0.58;

export interface ArchiveSummary {
  archived: number;
  cycleStart: string;
  cycleEnd: string;
  bettingDay: string;
  footballDayWindow: string;
}

export interface FinishedFixture {
  externalId: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: Date;
  homeScore: number;
  awayScore: number;
}

export interface ResultCheckMatch {
  matchId: string;
  fixture: string;
  league: string;
  kickoff: string;
  finalScore: string;
  settled: number;
  orientation: 'HOME' | 'AWAY';
}

export interface ResultCheckSummary {
  provider: string;
  checked: number;
  matched: number;
  settled: number;
  skipped: number;
  unmatched: number;
  matches: ResultCheckMatch[];
  notes?: string;
}

export interface VipExpirySummary {
  expired: number;
}

function requiredApiKey(): string {
  const key = env.football.apiKey.trim();
  if (!key) throw new Error('FOOTBALL_DATA_API_KEY is not configured.');
  return key;
}

/**
 * Mark every match whose kickoff falls before the current 12:00 PM MMT Football
 * Day as archived. This runs at noon, never at midnight, so late-night European
 * fixtures stay on the Home feed through the night and morning.
 *
 * Archiving only hides matches from the Home feed; settled predictions remain in
 * the permanent public Track Record (history/stats do not filter archivedAt).
 */
export async function archiveOldMatches(now: Date = new Date()): Promise<ArchiveSummary> {
  const cycleStart = footballDayStart(now);
  const result = await prisma.match.updateMany({
    where: { archivedAt: null, kickoff: { lt: cycleStart } },
    data: { archivedAt: now },
  });

  if (result.count > 0) {
    await refreshBankerFlag();
  }

  return {
    archived: result.count,
    cycleStart: cycleStart.toISOString(),
    cycleEnd: footballDayEnd(now).toISOString(),
    bettingDay: bettingCycleLabel(now),
    footballDayWindow: footballDayWindowLabel(now),
  };
}

function normalizeFinishedMatches(data: any, now: Date, lookbackDays: number): FinishedFixture[] {
  const matches = Array.isArray(data?.matches) ? data.matches : [];
  const oldest = now.getTime() - (lookbackDays + 1) * DAY_MS;

  const normalized: (FinishedFixture | null)[] = (matches as any[]).map((match: any): FinishedFixture | null => {
      if (match?.status !== 'FINISHED') return null;
      const kickoff = match?.utcDate ? new Date(match.utcDate) : null;
      const homeScore = match?.score?.fullTime?.home;
      const awayScore = match?.score?.fullTime?.away;
      if (
        !match?.homeTeam?.name ||
        !match?.awayTeam?.name ||
        !kickoff ||
        Number.isNaN(kickoff.getTime()) ||
        kickoff.getTime() < oldest ||
        typeof homeScore !== 'number' ||
        typeof awayScore !== 'number'
      ) {
        return null;
      }

      return {
        externalId: String(match.id ?? `${match.homeTeam.name}-${match.utcDate}`),
        league: String(match?.competition?.name ?? 'Football'),
        homeTeam: String(match.homeTeam.name),
        awayTeam: String(match.awayTeam.name),
        kickoff,
        homeScore,
        awayScore,
      };
  });

  return normalized
    .filter((fixture): fixture is FinishedFixture => fixture !== null)
    .sort((a, b) => b.kickoff.getTime() - a.kickoff.getTime());
}

/** Fetch recently finished fixtures from football-data.org v4. */
export async function fetchFinishedFixtures(
  now: Date = new Date(),
  lookbackDays: number = env.football.finishedLookbackDays
): Promise<FinishedFixture[]> {
  const apiKey = requiredApiKey();
  const dateFrom = new Date(now.getTime() - lookbackDays * DAY_MS).toISOString().slice(0, 10);
  const dateTo = now.toISOString().slice(0, 10);
  const url = `${env.football.apiBase}/matches?status=FINISHED&dateFrom=${dateFrom}&dateTo=${dateTo}`;

  const response = await fetch(url, {
    headers: { 'X-Auth-Token': apiKey },
    signal: AbortSignal.timeout(20000),
  });

  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // handled by the clear error below
  }

  if (!response.ok) {
    const detail =
      (data && (data.message || data.error)) || text.slice(0, 200) || `HTTP ${response.status}`;
    throw new Error(`football-data.org request failed (${response.status}): ${detail}`);
  }

  return normalizeFinishedMatches(data, now, lookbackDays);
}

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

function pickCandidate(
  fixture: FinishedFixture,
  candidates: CandidateMatch[]
): CandidateChoice | null {
  let best: CandidateChoice | null = null;

  for (const candidate of candidates) {
    if (Math.abs(candidate.kickoff.getTime() - fixture.kickoff.getTime()) > DATE_WINDOW_MS) {
      continue;
    }

    const direct =
      (teamNameSimilarity(fixture.homeTeam, candidate.homeTeam) +
        teamNameSimilarity(fixture.awayTeam, candidate.awayTeam)) /
      2;
    const swapped =
      (teamNameSimilarity(fixture.homeTeam, candidate.awayTeam) +
        teamNameSimilarity(fixture.awayTeam, candidate.homeTeam)) /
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
 * Downgrade expired VIP users back to FREE. ADMIN accounts are never downgraded.
 */
export async function expireVipUsers(now: Date = new Date()): Promise<VipExpirySummary> {
  const result = await prisma.user.updateMany({
    where: {
      role: 'VIP',
      vipExpiresAt: { not: null, lt: now },
    },
    data: { role: 'FREE' },
  });
  return { expired: result.count };
}

/**
 * Reconcile recently finished football-data.org fixtures with our published
 * matches, record the final score and settle every attached prediction.
 */
export async function runResultCheck(now: Date = new Date()): Promise<ResultCheckSummary> {
  const lookbackDays = env.football.finishedLookbackDays;
  const fixtures = await fetchFinishedFixtures(now, lookbackDays);
  const from = new Date(now.getTime() - (lookbackDays + 3) * DAY_MS);
  const to = new Date(now.getTime() + DAY_MS);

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
  })) as CandidateMatch[];

  const used = new Set<string>();
  const matches: ResultCheckMatch[] = [];
  let settled = 0;
  let skipped = 0;
  let unmatched = 0;

  for (const fixture of fixtures) {
    const available = candidates.filter((candidate) => !used.has(candidate.id));
    const choice = pickCandidate(fixture, available);
    if (!choice) {
      unmatched += 1;
      continue;
    }

    used.add(choice.candidate.id);
    const { candidate, orientation } = choice;
    const homeScore = orientation === 'HOME' ? fixture.homeScore : fixture.awayScore;
    const awayScore = orientation === 'HOME' ? fixture.awayScore : fixture.homeScore;
    const finalScore = `${homeScore} - ${awayScore}`;

    if (
      candidate.status === 'FINISHED' &&
      candidate.finalScore === finalScore &&
      candidate.predictions.every((prediction) => prediction.resultStatus !== 'PENDING')
    ) {
      skipped += 1;
      continue;
    }

    const updates = candidate.predictions.map((prediction) => {
      const settlement = settlePrediction(prediction, homeScore, awayScore);
      return prisma.prediction.update({
        where: { id: prediction.id },
        data: {
          resultStatus: settlement.outcome,
          profitUnits: settlement.profitUnits,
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
      fixture: `${fixture.homeTeam} vs ${fixture.awayTeam}`,
      league: candidate.league,
      kickoff: candidate.kickoff.toISOString(),
      finalScore,
      settled: candidate.predictions.length,
      orientation,
    });
  }

  if (settled > 0) {
    await refreshBankerFlag();
  }

  return {
    provider: 'football-data.org',
    checked: fixtures.length,
    matched: matches.length,
    settled,
    skipped,
    unmatched,
    matches,
    notes: fixtures.length
      ? undefined
      : `No finished fixtures found in the last ${lookbackDays} day(s).`,
  };
}

let resultTimer: NodeJS.Timeout | null = null;
let archiveTimer: NodeJS.Timeout | null = null;
let vipExpiryTimer: NodeJS.Timeout | null = null;
let schedulerStarted = false;

function log(scope: string, message: string): void {
  // eslint-disable-next-line no-console
  console.log(`[maintenance:${scope}] ${message}`);
}

async function safeArchive(): Promise<void> {
  try {
    const summary = await archiveOldMatches();
    if (summary.archived > 0) {
      log('archive', `Archived ${summary.archived} match(es) for ${summary.bettingDay}.`);
    }
  } catch (err) {
    log('archive', `Archive failed: ${(err as Error).message}`);
  }
}

async function safeResultCheck(): Promise<void> {
  try {
    const summary = await runResultCheck();
    if (summary.matched > 0) {
      log(
        'results',
        `Checked ${summary.checked}, matched ${summary.matched}, settled ${summary.settled} prediction(s).`
      );
    }
  } catch (err) {
    log('results', `Result check failed: ${(err as Error).message}`);
  }
}

async function safeVipExpiry(): Promise<void> {
  try {
    const summary = await expireVipUsers();
    if (summary.expired > 0) {
      log('vip', `Downgraded ${summary.expired} expired VIP user(s) to FREE.`);
    }
  } catch (err) {
    log('vip', `VIP expiry check failed: ${(err as Error).message}`);
  }
}

function scheduleDailyArchive(): void {
  const next = nextFootballDayStart(new Date());
  const delay = Math.max(1000, next.getTime() - Date.now() + 5000);
  archiveTimer = setTimeout(async () => {
    await safeArchive();
    scheduleDailyArchive();
  }, delay);
}

/**
 * Start the daily 12:00 PM MMT (05:30 UTC) archive job and the 30-minute result
 * checker. The archive timer is anchored to the Football Day boundary, not to
 * local midnight. Safe to call once from the server entrypoint (never in tests).
 */
export function startMaintenanceScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  void safeArchive();
  void safeVipExpiry();
  setTimeout(() => void safeResultCheck(), 5000);

  const intervalMs = Math.max(1, env.football.resultCheckIntervalMinutes) * 60 * 1000;
  resultTimer = setInterval(() => void safeResultCheck(), intervalMs);
  vipExpiryTimer = setInterval(() => void safeVipExpiry(), 60 * 60 * 1000);
  scheduleDailyArchive();

  log(
    'scheduler',
    `Started: archive at 12:00 MMT (05:30 UTC) daily, results every ${env.football.resultCheckIntervalMinutes} min, VIP expiry hourly.`
  );
}

export function stopMaintenanceScheduler(): void {
  if (resultTimer) clearInterval(resultTimer);
  if (archiveTimer) clearTimeout(archiveTimer);
  if (vipExpiryTimer) clearInterval(vipExpiryTimer);
  resultTimer = null;
  archiveTimer = null;
  vipExpiryTimer = null;
  schedulerStarted = false;
}
