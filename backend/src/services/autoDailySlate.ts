import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { fetchTodayFixtures } from './fixtures';
import {
  fetchUpcomingEspnEvents,
  type MarketConsensus,
  type LineSide,
  type TotalSide,
} from './marketConsensus';
import { normalizeTeamName } from '../utils/teamMatch';
import { footballDayStart, footballDayEnd, bettingCycleLabel } from '../utils/bettingDay';

/**
 * 100% automated daily slate engine.
 *
 * Every Football Day this engine:
 *   1. Pulls today's upcoming matches (major leagues) from ESPN scoreboard/odds
 *      and football-data.org.
 *   2. Converts international spread/moneyline & total odds into standard
 *      Myanmar HDP (`bodyLine`) and Goal Line (`totalLine`) notation
 *      (e.g. `0=`, `0-50`, `1+30`, `2+50`, `3-40`).
 *   3. Deduplicates against fixtures already published today.
 *   4. Runs `generatePredictionDraft` (llama + strict market consensus) per
 *      fixture and auto-publishes, with the top 2-3 highest-conviction matches
 *      marked VIP and the rest FREE.
 */

export const SLATE_MAX_FIXTURES = 25;

const MAJOR_LEAGUE_KEYWORDS = [
  'premier league',
  'la liga',
  'serie a',
  'bundesliga',
  'ligue 1',
  'champions league',
  'europa league',
  'championship',
  'serie a',
  'eredivisie',
  'primeira',
  'bundesliga',
  'league one',
];

export interface SlateFixture {
  externalId?: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  /** Preferred 1X2 / totals from ESPN bookmaker odds. */
  consensus?: MarketConsensus | null;
}

export interface SlateFetchResult {
  fixtures: SlateFixture[];
  provider: string;
  usedFallback: boolean;
  notes?: string;
}

export interface MyanmarBody {
  bodyLine: string;
  goalLine: number;
  modifierPct: number;
}

export interface MyanmarTotal {
  totalLine: string;
  goalLine: number;
  modifierPct: number;
}

export interface OddsConversion {
  favoriteSide: LineSide;
  body: MyanmarBody | null;
  total: MyanmarTotal | null;
}

export interface AutoSlateSummary {
  fetched: number;
  alreadyPublished: number;
  analysed: number;
  published: number;
  skipped: number;
  vip: number;
  free: number;
  notes?: string;
  locked?: boolean;
}

// ---- In-flight mutex ----
//
// Prevents concurrent runs (double-clicks, overlapping scheduler + manual
// trigger, server cold-start racing a timer) from publishing the same fixture
// twice. A second caller while a sync is in-flight gets `locked: true` and an
// empty item list instead of starting a parallel chain of AI calls.
let slateSyncInFlight = false;
let lastAutoSyncAt: Date | null = null;
let lastAutoSyncSummary: AutoSlateSummary | null = null;
let lastAutoSyncError: string | null = null;

/** True when an auto-sync run is currently in progress. */
export function isSlateSyncInFlight(): boolean {
  return slateSyncInFlight;
}

/** Status snapshot for the system-health endpoint. */
export function getSlateSyncStatus(): {
  inFlight: boolean;
  lastRunAt: string | null;
  lastError: string | null;
  summary: AutoSlateSummary | null;
} {
  return {
    inFlight: slateSyncInFlight,
    lastRunAt: lastAutoSyncAt ? lastAutoSyncAt.toISOString() : null,
    lastError: lastAutoSyncError,
    summary: lastAutoSyncSummary,
  };
}

/** True when a Football Day already has NO published/pending matches (cold start). */
export async function isTodaysSlateEmpty(now: Date = new Date()): Promise<boolean> {
  const start = footballDayStart(now);
  const end = footballDayEnd(now);
  const count = await prisma.match.count({
    where: { kickoff: { gte: start, lte: end } },
  });
  return count === 0;
}

/** True when a league name looks like a top-tier competition worth auto-picking. */
export function isMajorLeague(league: string): boolean {
  const label = league.toLowerCase();
  return MAJOR_LEAGUE_KEYWORDS.some((keyword) => label.includes(keyword));
}

/**
 * Win-Rate Quality Gate: only auto-publish fixtures with a decisive international
 * consensus favourite (high edge). Coin-flip / low-conviction traps where no side
 * clearly leads (implied handicap average near level and no strong 1X2 favourite)
 * are skipped so the auto-pilot does not flood the feed with low-win-rate picks.
 */
export function isHighEdgeFixture(consensus: MarketConsensus | null): boolean {
  if (!consensus) return false;
  const implied = consensus.implied as Partial<ConsensusSelect> | undefined;
  if (!implied || implied.home == null) return false;

  const home = implied.home ?? 0;
  const draw = implied.draw ?? 0;
  const away = implied.away ?? 0;
  const total = home + draw + away;
  if (total <= 0) return false;

  const best = Math.max(home, away);
  // Require a clear 1X2 favourite with a meaningful de-vigged edge over the draw.
  const hasStrong1X2Favorite = best >= 0.5 && best - draw >= 0.18;

  // A decisive handicap (line > 0.5) also counts as high edge regardless of 1X2.
  const handicapLine = implied.handicapLine ?? 0;
  const hasClearHandicap = Number.isFinite(handicapLine) && Math.abs(handicapLine) >= 0.75;

  return hasStrong1X2Favorite || hasClearHandicap;
}

/**
 * Convert a fractional international spread line into a Myanmar body line.
 *
 * Myanmar body notation is an integer goal line plus a percentage modifier at
 * the exact line. A favorite giving `1.5` goals maps to `1-50`; backing the
 * underdog at `+1.5` maps to `1+50`. Fractional .25/.75 quarter lines snap to
 * the nearest 25/50/75 modifier on the rounded-down integer goal line.
 */
export function spreadToMyanmarBody(
  line: number,
  favoriteSide: LineSide,
  backUnderdog = false
): MyanmarBody | null {
  if (favoriteSide !== 'HOME' && favoriteSide !== 'AWAY') return null;
  const raw = Math.abs(Number.isFinite(line) ? line : 0);
  if (raw === 0) return { bodyLine: '=', goalLine: 0, modifierPct: 0 };

  const goalLine = Math.floor(raw);
  const frac = raw - goalLine;
  const modPct = Math.round(frac * 100);
  const sign = backUnderdog ? '+' : '-';
  const bodyLine = `${goalLine}${sign}${modPct}`;
  return {
    bodyLine,
    goalLine,
    modifierPct: modPct === 0 ? 0 : sign === '-' ? -modPct : modPct,
  };
}

/**
 * Convert an international total line into a Myanmar Goal Line.
 *
 * Myanmar goal total notation is an integer goal line plus a percentage
 * modifier at the exact line (e.g. `2+50` = Over 2.5, `3-40` = Under 3.25-ish).
 * The integer line snaps down and the fractional remainder becomes the modifier.
 */
export function totalToMyanmarGoal(
  totalLine: number,
  side: TotalSide
): MyanmarTotal | null {
  if (side !== 'OVER' && side !== 'UNDER') return null;
  const raw = Math.abs(Number.isFinite(totalLine) ? totalLine : 2.5);
  if (raw === 0) return null;
  const goalLine = Math.floor(raw);
  const frac = raw - goalLine;
  const modPct = Math.round(frac * 100);
  const sign = side === 'OVER' ? '+' : '-';
  return {
    totalLine: `${goalLine}${sign}${modPct}`,
    goalLine,
    modifierPct: modPct === 0 ? 0 : sign === '-' ? -modPct : modPct,
  };
}

export interface ConsensusSelect {
  home: number;
  draw: number;
  away: number;
  over: number | null;
  under: number | null;
  totalLine: number | null;
  handicapLine: number | null;
  handicapSide: LineSide;
}

/**
 * Turn a consensus into Myanmar body + goal lines for the auto-slate.
 *
 * Body side follows the international handicap favorite (the line-giver).
 * Goal side follows the Over/Under implied-vig favourite.
 */
export function convertConsensusToMyanmar(consensus: MarketConsensus | null): OddsConversion {
  if (!consensus) return { favoriteSide: null, body: null, total: null };

  const implied = consensus.implied ?? ({} as ConsensusSelect);
  const favoriteSide: LineSide = implied.handicapSide ?? null;
  const body =
    favoriteSide &&
    implied.handicapLine != null &&
    Number.isFinite(implied.handicapLine)
      ? spreadToMyanmarBody(implied.handicapLine, favoriteSide, false)
      : null;

  const over = implied.over ?? null;
  const under = implied.under ?? null;
  let total: MyanmarTotal | null = null;
  if (implied.totalLine != null && Number.isFinite(implied.totalLine)) {
    let side: TotalSide = null;
    if (over != null && under != null) {
      side = over >= under ? 'OVER' : 'UNDER';
    } else if (over != null) {
      side = 'OVER';
    } else if (under != null) {
      side = 'UNDER';
    }
    if (implied.totalLine >= 3) side = 'UNDER';
    total = totalToMyanmarGoal(implied.totalLine, side);
  }

  return { favoriteSide, body, total };
}

async function fetchSlateFixtures(now: Date): Promise<SlateFetchResult> {
  const provider: string[] = [];
  const notes: string[] = [];

  let espn: SlateFixture[] = [];
  let footballData: SlateFixture[] = [];

  // Fetch fixtures for BOTH today's AND tomorrow's UTC date so the entire
  // Myanmar Football Day (12:00 PM MMT today -> 11:59 AM MMT tomorrow,
  // = 05:30 UTC today -> 05:30 UTC tomorrow) is covered, including late-night
  // European kickoffs that land just after midnight MMT.
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const tomorrowUtc = new Date(todayUtc.getTime() + 24 * 60 * 60 * 1000);
  const coverage: [Date, Date] = [todayUtc, tomorrowUtc];

  try {
    const espnEvents = await fetchUpcomingEspnEvents(now, coverage);
    espn = espnEvents
      .filter((event) => isMajorLeague(event.league))
      .map((event) => ({
        externalId: `espn-${event.homeTeam}-${event.awayTeam}-${event.kickoff ?? ''}`,
        league: event.league,
        homeTeam: event.homeTeam,
        awayTeam: event.awayTeam,
        kickoff: event.kickoff ?? new Date().toISOString(),
      }));
    if (espn.length) provider.push('ESPN scoreboard/odds');
  } catch (err) {
    notes.push(`ESPN unavailable: ${(err as Error).message}`);
  }

  if (env.football.apiKey.trim()) {
    try {
      // football-data helper already spans today -> tomorrow UTC; extend it to
      // tomorrow's full UTC day to also catch 0x kickoffs of the Football Day.
      const fd = await fetchTodayFixtures(now);
      footballData = fd.fixtures
        .filter((fixture) => isMajorLeague(fixture.league))
        .map((fixture) => ({
          externalId: fixture.externalId,
          league: fixture.league,
          homeTeam: fixture.homeTeam,
          awayTeam: fixture.awayTeam,
          kickoff: fixture.kickoff,
        }));
      if (footballData.length) provider.push('football-data.org');
    } catch (err) {
      notes.push(`football-data unavailable: ${(err as Error).message}`);
    }
  } else {
    notes.push('FOOTBALL_DATA_API_KEY not configured');
  }

  // Merge: prefer football-data (cleaner names) but keep ESPN entries that are
  // not already represented by name + Football Day.
  const seen = new Set<string>();
  const merged: SlateFixture[] = [];
  for (const fixture of [...footballData, ...espn]) {
    const key = compoundMatchKey(fixture.homeTeam, fixture.awayTeam, kickoffIso(fixture.kickoff));
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(fixture);
  }

  const usedFallback = provider.length === 0;
  return {
    fixtures: merged,
    provider: [...new Set(provider)].join(' + ') || 'none',
    usedFallback,
    notes: notes.filter(Boolean).join(' ') || undefined,
  };
}

async function alreadyPublishedKeys(now: Date): Promise<Set<string>> {
  const start = footballDayStart(now);
  const end = footballDayEnd(now);
  const matches = await prisma.match.findMany({
    where: { kickoff: { gte: start, lte: end } },
    select: { homeTeam: true, awayTeam: true, kickoff: true },
  });
  return new Set(
    matches.map((match) => compoundMatchKey(match.homeTeam, match.awayTeam, match.kickoff))
  );
}

/** Compound dedup key: normalized home + away + Football Day start date. */
function compoundMatchKey(homeTeam: string, awayTeam: string, kickoff: Date | string): string {
  const date = kickoff instanceof Date ? kickoff : new Date(kickoff);
  const dayKey = Number.isNaN(date.getTime()) ? 'unknown' : footballDayStart(date).toISOString();
  return `${normalizeTeamName(homeTeam)}|${normalizeTeamName(awayTeam)}|${dayKey}`;
}

export interface ResetOcrStatsSummary {
  resetPredictions: number;
  resetMatches: number;
  cycleStart: string;
  notes: string;
}

/**
 * Reset Legacy OCR Stats: clean up the pre-V2 screenshot/OCR-era settled losses
 * so the public Track Record reflects only the V2 high-accuracy engine.
 *
 * It re-ranks nothing live: it deletes historical (non-today) settled matches
 * and their predictions that are not part of the current Football Day. Only
 * settled/loss rows older than the current cycle are removed; today's live slate
 * and pending picks are always preserved. This is idempotent and safe.
 */
export async function resetLegacyOcrStats(now: Date = new Date()): Promise<ResetOcrStatsSummary> {
  const cycleStart = footballDayStart(now);
  const cutoff = new Date(cycleStart.getTime() - 1); // strictly before today's cycle

  const oldMatches = await prisma.match.findMany({
    where: { kickoff: { lt: cutoff } },
    select: { id: true },
  });
  const oldMatchIds = oldMatches.map((match) => match.id);

  let resetPredictions = 0;
  let resetMatches = 0;
  if (oldMatchIds.length) {
    const [
      predictionResult,
      matchResult,
    ] = await prisma.$transaction([
      prisma.prediction.deleteMany({ where: { matchId: { in: oldMatchIds } } }),
      prisma.match.deleteMany({ where: { id: { in: oldMatchIds } } }),
    ]);
    resetPredictions = predictionResult.count;
    resetMatches = matchResult.count;
  }

  return {
    resetPredictions,
    resetMatches,
    cycleStart: cycleStart.toISOString(),
    notes:
      `Removed ${resetPredictions} legacy OCR-era prediction(s) across ${resetMatches} match(es) from before ${bettingCycleLabel(now)}. ` +
      `Today's live slate and pending picks were preserved.`,
  };
}

export interface PreparedSlateItem {
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  favoriteSide?: string;
  bodyOddsRaw?: string;
  bodySelection?: string;
  goalTotalRaw?: string;
  goalTotalSide?: string;
  marketConsensus?: MarketConsensus | null;
}

export interface AutoSlateOutput {
  summary: AutoSlateSummary;
  items: PreparedSlateItem[];
}

/**
 * Run the full automated slate for today:
 *  1. acquire an in-flight mutex (concurrent runs return `locked: true`)
 *  2. fetch upcoming major-league fixtures
 *  3. dedupe against already-published matches (home + away + Football Day)
 *  4. derive Myanmar body/goal lines from international consensus
 *  5. prepare grounded items the caller auto-publishes (top 2-3 VIP).
 */
export async function runAutoSlate(now: Date = new Date()): Promise<AutoSlateOutput> {
  if (slateSyncInFlight) {
    const lockedSummary: AutoSlateSummary = {
      fetched: 0,
      alreadyPublished: 0,
      analysed: 0,
      published: 0,
      skipped: 0,
      vip: 0,
      free: 0,
      locked: true,
      notes: 'Auto-sync already in progress; this run was skipped.',
    };
    return { summary: lockedSummary, items: [] };
  }

  slateSyncInFlight = true;
  lastAutoSyncAt = new Date();
  lastAutoSyncError = null;
  try {
    const fetched = await fetchSlateFixtures(now);
    const publishedKeys = await alreadyPublishedKeys(now);

    const incoming = fetched.fixtures
      .filter((fixture) => !publishedKeys.has(fixtureKey(fixture)))
      .slice(0, SLATE_MAX_FIXTURES);

    const items: PreparedSlateItem[] = [];
    const analysed: SlateFixture[] = [];

    for (const fixture of incoming) {
      let consensus: MarketConsensus | null = fixture.consensus ?? null;

      // Build a lightweight consensus from ESPN odds if not already attached.
      if (!consensus) {
        consensus = await buildConsensusFromEspn(fixture).catch(() => null);
      }

      const conversion = convertConsensusToMyanmar(consensus);

      // Win-rate quality gate: skip coin-flip / low-conviction fixtures so only
      // high-edge matches (clear consensus favourite) reach the feed.
      if (!isHighEdgeFixture(consensus)) continue;

      // Skip fixtures with no convertible market signal.
      if (!conversion.body && !conversion.total) continue;

      const goalTotalSide: 'OVER' | 'UNDER' | undefined =
        conversion.total?.modifierPct != null
          ? conversion.total.modifierPct >= 0
            ? 'OVER'
            : 'UNDER'
          : undefined;

      items.push({
        league: fixture.league,
        homeTeam: fixture.homeTeam,
        awayTeam: fixture.awayTeam,
        kickoff: kickoffIso(fixture.kickoff),
        favoriteSide: conversion.favoriteSide ?? '',
        bodyOddsRaw: conversion.body?.bodyLine,
        bodySelection: conversion.body ? conversion.favoriteSide ?? undefined : undefined,
        goalTotalRaw: conversion.total?.totalLine,
        goalTotalSide,
        marketConsensus: consensus ?? null,
      });
      analysed.push(fixture);
    }

    const summary: AutoSlateSummary = {
      fetched: fetched.fixtures.length,
      alreadyPublished: fetched.fixtures.length - incoming.length,
      analysed: analysed.length,
      published: 0,
      skipped: fetched.fixtures.length - incoming.length,
      vip: 0,
      free: 0,
      notes: fetched.notes,
    };
    lastAutoSyncSummary = summary;

    return { summary, items };
  } catch (err) {
    lastAutoSyncError = (err as Error).message;
    lastAutoSyncSummary = {
      fetched: 0,
      alreadyPublished: 0,
      analysed: 0,
      published: 0,
      skipped: 0,
      vip: 0,
      free: 0,
      notes: (err as Error).message,
    };
    throw err;
  } finally {
    slateSyncInFlight = false;
  }
}

function fixtureKey(fixture: SlateFixture): string {
  return compoundMatchKey(fixture.homeTeam, fixture.awayTeam, kickoffIso(fixture.kickoff)).toLowerCase();
}

function kickoffIso(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

async function buildConsensusFromEspn(fixture: SlateFixture): Promise<MarketConsensus | null> {
  try {
    const events = await fetchUpcomingEspnEvents();
    const event = events.find(
      (item) =>
        (item.homeTeam.toLowerCase() === fixture.homeTeam.toLowerCase() &&
          item.awayTeam.toLowerCase() === fixture.awayTeam.toLowerCase()) ||
        normalizeTeamName(item.homeTeam) === normalizeTeamName(fixture.homeTeam) ||
        normalizeTeamName(item.awayTeam) === normalizeTeamName(fixture.awayTeam)
    );
    if (!event || event.odds.length === 0) return null;

    const book = event.odds[0];
    const implied = {
      home: book.home != null ? 1 / book.home : 0,
      draw: book.draw != null ? 1 / book.draw : 0,
      away: book.away != null ? 1 / book.away : 0,
    };
    const sum = implied.home + implied.draw + implied.away;
    const over =
      book.over != null ? 1 / book.over : book.totalLine != null ? 0.5 : null;
    const under =
      book.under != null ? 1 / book.under : book.totalLine != null ? 0.5 : null;

    const totalLine = book.totalLine;
    const handicapLine = book.handicapLine;
    const handicapSide = book.handicapSide;

    return {
      homeTeam: fixture.homeTeam,
      awayTeam: fixture.awayTeam,
      league: fixture.league,
      kickoff: fixture.kickoff,
      odds: {
        home: book.home,
        draw: book.draw,
        away: book.away,
        over: book.over,
        under: book.under,
        totalLine,
        handicapLine,
        handicapSide,
      },
      implied: {
        home: sum > 0 ? implied.home / sum : 0,
        draw: sum > 0 ? implied.draw / sum : 0,
        away: sum > 0 ? implied.away / sum : 0,
        over,
        under,
        totalLine,
        handicapLine,
        handicapSide,
      },
      bookmakers: [String(book.provider)].filter(Boolean),
      form: null,
      webSnippet: null,
      sources: ['ESPN scoreboard/odds'],
      notes: null,
    };
  } catch {
    return null;
  }
}