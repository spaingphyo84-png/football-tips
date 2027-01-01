import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { settlePrediction } from '../utils/myanmarOdds';
import { normalizeTeamName, teamNameSimilarity } from '../utils/teamMatch';
import { notifyAdminAutoSettlement } from './telegram';

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_WINDOW_MS = 36 * 60 * 60 * 1000;
const SAME_DAY_TOLERANCE_MS = 6 * 60 * 60 * 1000;
const MIN_TEAM_SIMILARITY = 0.58;

/** A fixture must have kicked off at least this long ago before we settle it. */
export const AUTO_SETTLE_MIN_AGE_MINUTES = 115;
const AUTO_SETTLE_MIN_AGE_MS = AUTO_SETTLE_MIN_AGE_MINUTES * 60 * 1000;

export type FixtureProvider = 'football-data.org' | 'ESPN';

export interface FinishedFixture {
  externalId: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: Date;
  homeScore: number;
  awayScore: number;
  provider: FixtureProvider;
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
  providers: string[];
  usedFallback: boolean;
  checked: number;
  matched: number;
  settled: number;
  skipped: number;
  unmatched: number;
  matches: ResultCheckMatch[];
  notes?: string;
}

export interface FetchFinishedFixturesResult {
  fixtures: FinishedFixture[];
  providers: string[];
  usedFallback: boolean;
  notes?: string;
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
    specialDoubleChance?: string | null;
    resultStatus: string;
  }[];
}

interface CandidateChoice {
  candidate: CandidateMatch;
  score: number;
  orientation: 'HOME' | 'AWAY';
}

function utcDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** Same fixture date, with a small tolerance for providers crossing UTC midnight. */
function sameMatchDate(left: Date, right: Date): boolean {
  const delta = Math.abs(left.getTime() - right.getTime());
  if (delta > DATE_WINDOW_MS) return false;
  if (utcDay(left) === utcDay(right)) return true;
  return delta <= SAME_DAY_TOLERANCE_MS;
}

function pickCandidate(
  fixture: FinishedFixture,
  candidates: CandidateMatch[]
): CandidateChoice | null {
  let best: CandidateChoice | null = null;

  for (const candidate of candidates) {
    if (!sameMatchDate(candidate.kickoff, fixture.kickoff)) continue;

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

function normalizeFootballDataMatches(
  data: any,
  now: Date,
  lookbackDays: number
): FinishedFixture[] {
  const matches = Array.isArray(data?.matches) ? data.matches : [];
  const oldest = now.getTime() - (lookbackDays + 1) * DAY_MS;
  const fixtures: FinishedFixture[] = [];

  for (const match of matches) {
    if (match?.status !== 'FINISHED') continue;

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
      continue;
    }

    fixtures.push({
      externalId: String(match.id ?? `${match.homeTeam.name}-${match.utcDate}`),
      league: String(match?.competition?.name ?? 'Football'),
      homeTeam: String(match.homeTeam.name),
      awayTeam: String(match.awayTeam.name),
      kickoff,
      homeScore,
      awayScore,
      provider: 'football-data.org',
    });
  }

  return fixtures.sort((a, b) => b.kickoff.getTime() - a.kickoff.getTime());
}

/** Fetch recently finished fixtures from football-data.org v4. */
export async function fetchFootballDataFinishedFixtures(
  now: Date = new Date(),
  lookbackDays: number = env.football.finishedLookbackDays
): Promise<FinishedFixture[]> {
  const apiKey = env.football.apiKey.trim();
  if (!apiKey) throw new Error('FOOTBALL_DATA_API_KEY is not configured.');

  const dateFrom = new Date(now.getTime() - lookbackDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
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
      (data && (data.message || data.error)) ||
      text.slice(0, 200) ||
      `HTTP ${response.status}`;
    throw new Error(`football-data.org request failed (${response.status}): ${detail}`);
  }

  return normalizeFootballDataMatches(data, now, lookbackDays);
}

function espnDate(value: Date): string {
  return value.toISOString().slice(0, 10).replace(/-/g, '');
}

function espnDates(now: Date, lookbackDays: number): Date[] {
  const dates: Date[] = [];
  for (let offset = 0; offset <= lookbackDays; offset += 1) {
    const day = new Date(now.getTime() - offset * DAY_MS);
    dates.push(new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate())));
  }
  return dates.sort((a, b) => a.getTime() - b.getTime());
}

function numberFromScore(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value && typeof value === 'object') {
    const score = value as { value?: unknown; displayValue?: unknown };
    return numberFromScore(score.value) ?? numberFromScore(score.displayValue);
  }
  return null;
}

function espnCompetitorScore(competitor: any): number | null {
  return (
    numberFromScore(competitor?.score) ??
    numberFromScore(competitor?.scoreValue) ??
    null
  );
}

function espnCompleted(event: any, competition: any): boolean {
  const type = competition?.status?.type ?? event?.status?.type;
  if (!type) return false;
  const label = `${type.name ?? ''} ${type.description ?? ''} ${type.detail ?? ''} ${
    type.shortDetail ?? ''
  }`;
  return (
    type.completed === true ||
    type.state === 'post' ||
    /full.?time|final|\bft\b|after extra|penalt/i.test(label)
  );
}

function espnTeamName(competitor: any): string {
  const team = competitor?.team ?? {};
  return String(
    team.displayName ?? team.name ?? team.shortDisplayName ?? team.abbreviation ?? ''
  );
}

function normalizeEspnEvents(
  data: any,
  now: Date,
  lookbackDays: number
): FinishedFixture[] {
  const events = Array.isArray(data?.events) ? data.events : [];
  const oldest = now.getTime() - (lookbackDays + 1) * DAY_MS;
  const fixtures: FinishedFixture[] = [];

  for (const event of events) {
    const competitions = Array.isArray(event?.competitions) ? event.competitions : [];
    const competition = competitions[0] ?? event?.competition ?? null;
    if (!espnCompleted(event, competition)) continue;

    const competitors = Array.isArray(competition?.competitors)
      ? competition.competitors
      : Array.isArray(event?.competitors)
        ? event.competitors
        : [];
    const home =
      competitors.find((item: any) => item?.homeAway === 'home') ?? competitors[0];
    const away =
      competitors.find((item: any) => item?.homeAway === 'away') ?? competitors[1];
    if (!home || !away) continue;

    const homeTeam = espnTeamName(home);
    const awayTeam = espnTeamName(away);
    const homeScore = espnCompetitorScore(home);
    const awayScore = espnCompetitorScore(away);
    const kickoffValue = event?.date ?? competition?.date;
    const kickoff = kickoffValue ? new Date(kickoffValue) : null;
    if (
      !homeTeam ||
      !awayTeam ||
      !kickoff ||
      Number.isNaN(kickoff.getTime()) ||
      kickoff.getTime() < oldest ||
      homeScore === null ||
      awayScore === null
    ) {
      continue;
    }

    const league =
      competition?.league?.name ??
      event?.league?.name ??
      competition?.notes?.[0]?.headline ??
      event?.season?.slug ??
      'ESPN Soccer';

    fixtures.push({
      externalId: String(
        event?.id ?? competition?.id ?? `${homeTeam}-${awayTeam}-${kickoff.toISOString()}`
      ),
      league: String(league),
      homeTeam,
      awayTeam,
      kickoff,
      homeScore,
      awayScore,
      provider: 'ESPN',
    });
  }

  return fixtures.sort((a, b) => b.kickoff.getTime() - a.kickoff.getTime());
}

async function fetchEspnDate(date: Date): Promise<FinishedFixture[]> {
  const url = `${env.football.espnApiBase}?dates=${espnDate(date)}&limit=1000`;
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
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
    const detail = text.slice(0, 200) || `HTTP ${response.status}`;
    throw new Error(`ESPN scoreboard request failed (${response.status}): ${detail}`);
  }
  return normalizeEspnEvents(data, date, 1);
}

/**
 * Fetch finished fixtures from ESPN's public soccer scoreboard. This is used as
 * a free fallback for minor/Asian leagues that football-data.org does not cover.
 */
export async function fetchEspnFinishedFixtures(
  now: Date = new Date(),
  lookbackDays: number = env.football.finishedLookbackDays,
  dates?: Date[]
): Promise<FinishedFixture[]> {
  const fetchDates = dates?.length ? dates : espnDates(now, lookbackDays);
  const unique = [
    ...new Map(fetchDates.map((date) => [espnDate(date), date])).values(),
  ].sort((a, b) => a.getTime() - b.getTime());

  const fixtures: FinishedFixture[] = [];
  const errors: string[] = [];
  for (const date of unique) {
    try {
      fixtures.push(...(await fetchEspnDate(date)));
    } catch (err) {
      errors.push((err as Error).message);
    }
  }

  if (fixtures.length === 0 && errors.length > 0) {
    throw new Error(errors.join('; '));
  }
  return fixtures;
}

function dedupeFixtures(fixtures: FinishedFixture[]): FinishedFixture[] {
  const seen = new Set<string>();
  const unique: FinishedFixture[] = [];
  for (const fixture of fixtures) {
    const key = [
      normalizeTeamName(fixture.homeTeam),
      normalizeTeamName(fixture.awayTeam),
      utcDay(fixture.kickoff),
      fixture.homeScore,
      fixture.awayScore,
    ].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(fixture);
  }
  return unique;
}

export async function fetchFinishedFixturesDetailed(
  now: Date = new Date(),
  lookbackDays: number = env.football.finishedLookbackDays,
  dates?: Date[]
): Promise<FetchFinishedFixturesResult> {
  const providers: string[] = [];
  const errors: string[] = [];
  let footballData: FinishedFixture[] = [];
  let espn: FinishedFixture[] = [];

  if (env.football.apiKey.trim()) {
    try {
      footballData = await fetchFootballDataFinishedFixtures(now, lookbackDays);
      providers.push('football-data.org');
    } catch (err) {
      errors.push((err as Error).message);
    }
  } else {
    errors.push('football-data.org skipped: FOOTBALL_DATA_API_KEY is not configured');
  }

  try {
    espn = await fetchEspnFinishedFixtures(now, lookbackDays, dates);
    providers.push('ESPN');
  } catch (err) {
    errors.push(`ESPN: ${(err as Error).message}`);
  }

  const fixtures = dedupeFixtures([...footballData, ...espn]);
  const fixtureProviders = [...new Set(fixtures.map((fixture) => fixture.provider))];
  const usedFallback =
    fixtures.length > 0 && fixtures.every((fixture) => fixture.provider === 'ESPN');

  if (fixtures.length === 0 && errors.length > 0 && providers.length === 0) {
    throw new Error(`All result providers failed: ${errors.join('; ')}`);
  }

  return {
    fixtures,
    providers: fixtureProviders.length ? fixtureProviders : providers,
    usedFallback,
    notes: errors.length ? errors.join('; ') : undefined,
  };
}

/** Backwards-compatible helper: fetch just the finished fixture list. */
export async function fetchFinishedFixtures(
  now: Date = new Date(),
  lookbackDays: number = env.football.finishedLookbackDays,
  dates?: Date[]
): Promise<FinishedFixture[]> {
  return (await fetchFinishedFixturesDetailed(now, lookbackDays, dates)).fixtures;
}

function candidateDates(candidates: CandidateMatch[]): Date[] {
  const dates = candidates.map((candidate) => {
    const day = utcDay(candidate.kickoff);
    return new Date(`${day}T00:00:00.000Z`);
  });
  return [...new Map(dates.map((date) => [utcDay(date), date])).values()].sort(
    (a, b) => a.getTime() - b.getTime()
  );
}

function emptySummary(now: Date, notes: string): ResultCheckSummary {
  return {
    provider: 'none',
    providers: [],
    usedFallback: false,
    checked: 0,
    matched: 0,
    settled: 0,
    skipped: 0,
    unmatched: 0,
    matches: [],
    notes,
  };
}

/**
 * Find predictions that kicked off at least 115 minutes ago, fetch finished
 * scores from football-data.org plus ESPN, fuzzy-match the teams on the same
 * date, and apply the existing Myanmar body/goal handicap settlement.
 */
export async function runResultCheck(now: Date = new Date()): Promise<ResultCheckSummary> {
  const lookbackDays = env.football.finishedLookbackDays;
  const from = new Date(now.getTime() - (lookbackDays + 3) * DAY_MS);
  const cutoff = new Date(now.getTime() - AUTO_SETTLE_MIN_AGE_MS);

  const candidates = (await prisma.match.findMany({
    where: {
      kickoff: { gte: from, lte: cutoff },
      status: { not: 'VOID' },
      predictions: { some: { resultStatus: 'PENDING' } },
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
          specialDoubleChance: true,
          resultStatus: true,
        },
      },
    },
    orderBy: { kickoff: 'desc' },
  })) as CandidateMatch[];

  if (candidates.length === 0) {
    return emptySummary(now, `No pending predictions older than ${AUTO_SETTLE_MIN_AGE_MINUTES} minutes.`);
  }

  const fetchResult = await fetchFinishedFixturesDetailed(
    now,
    lookbackDays,
    candidateDates(candidates)
  );
  const fixtures = fetchResult.fixtures;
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
    const pending = candidate.predictions.filter(
      (prediction) => prediction.resultStatus === 'PENDING'
    );

    if (
      candidate.status === 'FINISHED' &&
      candidate.finalScore === finalScore &&
      pending.length === 0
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

    settled += pending.length;
    matches.push({
      matchId: candidate.id,
      fixture: `${fixture.homeTeam} vs ${fixture.awayTeam}`,
      league: candidate.league,
      kickoff: candidate.kickoff.toISOString(),
      finalScore,
      settled: pending.length,
      orientation,
    });
  }

  if (settled > 0) {
    void notifyAdminAutoSettlement({
      settled,
      matches: matches.map((match) => ({
        fixture: match.fixture,
        finalScore: match.finalScore,
        settled: match.settled,
      })),
      providers: fetchResult.providers,
    });
  }

  return {
    provider: fetchResult.providers.join(' + ') || 'none',
    providers: fetchResult.providers,
    usedFallback: fetchResult.usedFallback,
    checked: fixtures.length,
    matched: matches.length,
    settled,
    skipped,
    unmatched,
    matches,
    notes:
      fetchResult.notes ??
      (fixtures.length
        ? undefined
        : `No finished fixtures found for ${candidates.length} pending match(es).`),
  };
}
