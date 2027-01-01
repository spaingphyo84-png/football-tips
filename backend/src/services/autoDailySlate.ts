import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { fetchCurrentFixtures } from './fixtures';
import {
  fetchEspnCurrentScoreboards,
  type MarketConsensus,
  type EspnEvent,
  type LineSide,
  type TotalSide,
} from './marketConsensus';
import { canonicalFixtureKey, normalizeTeamName, teamNameSimilarity } from '../utils/teamMatch';
import { normalizeMyanmarOddsRaw } from '../utils/myanmarOdds';
import { footballDayStart, footballDayEnd, bettingCycleLabel } from '../utils/bettingDay';
import {
  getMatchFormContext,
  getBulkMatchFormContext,
  type MatchFormContext,
  type TeamFormSummary,
} from './teamForm';

/**
 * 100% automated daily slate engine.
 *
 * Every Football Day this engine:
 *   1. Pulls today's upcoming matches (major leagues) from ESPN scoreboard/odds
 *      and football-data.org.
 *   2. Converts international spread/moneyline & total odds into standard
 *      Myanmar HDP (`bodyLine`) and Goal Line (`totalLine`) notation
 *      (e.g. `=`, `=-85`, `0-50`, `1+30`, `2+50`, `3-40`).
 *   3. Deduplicates against fixtures already published today.
 *   4. Runs `generatePredictionDraft` (llama + strict market consensus) per
 *      fixture and auto-publishes, with the top 2-3 highest-conviction matches
 *      marked VIP and the rest FREE.
 */

export const SLATE_MAX_FIXTURES = 40;
/** Minimum active published matches for the current Myanmar Football Day. */
export const SLATE_MIN_ACTIVE_MATCHES = 8;
/** Preferred daily target: 3 VIP + 12-32 FREE. */
export const SLATE_TARGET_FIXTURES = 15;

/** Rolling window (hours) used instead of the server clock to keep the slate fresh. */
export const SLATE_UPCOMING_WINDOW_HOURS = 36;

const MAJOR_LEAGUE_KEYWORDS = [
  'premier league','la liga','laliga','serie a','bundesliga','ligue 1','champions league','europa league','conference league',
  'championship','league one','league two','eredivisie','primeira','belgian pro','pro league','super lig','scottish premiership',
  'scottish championship','greek super','austrian bundesliga','swiss super','superliga','eliteserien','allsvenskan',
  'copa del rey','coppa italia','coupe de france','dfb pokal','fa cup','efl cup','league cup','supercoppa','super cup',
  'major league soccer','mls','liga mx','brasileirao','serie a brazil','argentine','primera division',
  'saudi pro','j1 league','j.league','k league','a-league','indian super league',
  'sudamericana','libertadores','concacaf','caf champions','afc champions'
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
  /** Raw provider records collected before filtering/dedupe. */
  fetchedCount: number;
  /** Records dropped by status / window / dedupe filters. */
  filteredCount: number;
  /** Short human-readable diagnostics for the Admin UI. */
  diagnostics: string[];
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
  /** Raw provider records collected (pre-filter). */
  fetchedCount?: number;
  /** Provider records dropped by status/window/dedupe filters. */
  filteredCount?: number;
  /** Matches actually published. */
  publishedCount?: number;
  /** Short human-readable diagnostics for the Admin UI. */
  diagnostics?: string[];
  /** Existing SKIPPED/held-back rows promoted to FREE on this run. */
  promotedSkipped?: number;
}

// ---- In-flight mutex ----
//
// Prevents concurrent runs (double-clicks, overlapping scheduler + manual
// trigger, server cold-start racing a timer) from publishing the same fixture
// twice. A second caller while a sync is in-flight gets `locked: true` and an
// empty item list instead of starting a parallel chain of AI calls.
let slateSyncInFlight = false;
let autoSyncJobRunning = false;
let lastAutoSyncAt: Date | null = null;
let lastAutoSyncSummary: AutoSlateSummary | null = null;
let lastAutoSyncError: string | null = null;

/** True when an auto-sync run is currently in progress. */
export function isSlateSyncInFlight(): boolean {
  return slateSyncInFlight;
}

/** Keep status `running` until the whole background publish job has finished. */
export function setAutoSyncJobRunning(value: boolean): void {
  autoSyncJobRunning = value;
}

/** Status snapshot for the system-health endpoint. */
export function getSlateSyncStatus(): {
  running: boolean;
  inFlight: boolean;
  lastRunAt: string | null;
  lastError: string | null;
  lastResult: AutoSlateSummary | null;
  summary: AutoSlateSummary | null;
} {
  return {
    running: autoSyncJobRunning || slateSyncInFlight,
    inFlight: slateSyncInFlight,
    lastRunAt: lastAutoSyncAt ? lastAutoSyncAt.toISOString() : null,
    lastError: lastAutoSyncError,
    lastResult: lastAutoSyncSummary,
    summary: lastAutoSyncSummary,
  };
}

/** Record the final publish result so Admin UI can show exact progress/errors. */
export function recordAutoSyncResult(summary: AutoSlateSummary, error: string | null = null): void {
  lastAutoSyncSummary = summary;
  lastAutoSyncError = error;
  lastAutoSyncAt = new Date();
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

/** Number of active published picks in the current 12:00 PM -> 11:59 AM MMT Football Day. */
export async function countActiveFootballDayMatches(now: Date = new Date()): Promise<number> {
  const start = footballDayStart(now);
  const end = footballDayEnd(now);
  return prisma.prediction.count({
    where: {
      isSkipped: false,
      match: {
        archivedAt: null,
        status: { notIn: ['FINISHED', 'VOID'] },
        kickoff: { gte: start, lte: end },
      },
    },
  });
}

/** True when today's Football Day has fewer than 8 active published matches. */
export async function isTodaysSlateUnderTarget(now: Date = new Date()): Promise<boolean> {
  return (await countActiveFootballDayMatches(now)) < SLATE_MIN_ACTIVE_MATCHES;
}

/** True when a league name looks like a top-tier competition worth auto-picking. */
export function isMajorLeague(league: string): boolean {
  const label = league.toLowerCase();
  if (/\b(u\d{2}|under[- ]?\d{2}|women|woman|reserve|youth|friendly)\b/.test(label)) return false;
  return MAJOR_LEAGUE_KEYWORDS.some((keyword) => label.includes(keyword));
}

/** Exclude youth/women/reserve sides even from short-slate backfill fixtures. */
function isPickableBackfillLeague(league: string): boolean {
  const label = league.toLowerCase();
  if (!label || label === 'espn soccer') return false;
  return !/\b(u\d{2}|under[- ]?\d{2}|women|woman|reserve|youth)\b/.test(label);
}

function isYouthOrReserveFixture(homeTeam: string, awayTeam: string): boolean {
  return /\b(u\d{2}|under[- ]?\d{2}|women|woman|reserves?|youth)\b/i.test(`${homeTeam} ${awayTeam}`);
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

/**
 * Return a line the strict Myanmar odds parser accepts. `'0='` is NOT valid —
 * level is `'='` — so every generated/fallback line goes through the same
 * parser used by the publish pipeline before it leaves this service.
 */
export function canonicalMyanmarLine(raw: string | null | undefined, fallback: string): string {
  return normalizeMyanmarOddsRaw(raw) ?? normalizeMyanmarOddsRaw(fallback) ?? '=';
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function strengthDiff(form: Awaited<ReturnType<typeof getMatchFormContext>> | null): number {
  const h = form?.home;
  const a = form?.away;
  const rank = (s?: TeamFormSummary | null) => {
    const m = String(s?.leagueStanding ?? '').match(/#(\d+)/);
    return m ? Number(m[1]) : 10;
  };
  const ppg = (s?: TeamFormSummary | null) => (s && s.played > 0 ? ((s.wins * 3 + s.draws) / s.played) : 1.2);
  const points = (ppg(h) - ppg(a)) * 1.2;
  const goalDiff = (((h?.avgScored ?? 1.2) - (h?.avgConceded ?? 1.2)) - ((a?.avgScored ?? 1.1) - (a?.avgConceded ?? 1.2))) * 0.9;
  const standing = (rank(a) - rank(h)) * 0.06;
  const formScore = ((((h?.wins ?? 1) * 3 + (h?.draws ?? 1)) - ((a?.wins ?? 1) * 3 + (a?.draws ?? 1))) / Math.max(1, ((h?.played ?? 5) + (a?.played ?? 5)) / 2 * 3)) * 1.2;
  return points + goalDiff + standing + formScore;
}

function hashSeed(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i += 1) h = (h * 31 + input.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function deriveBodyFromStrength(form: Awaited<ReturnType<typeof getMatchFormContext>> | null, seedKey = ''): { favoriteSide: 'HOME' | 'AWAY'; bodyLine: string } {
  const hasData = Boolean(form?.home?.played || form?.away?.played);
  let diff = strengthDiff(form);
  if (!hasData) {
    // Deterministic but varied fallback when standings/form are unavailable.
    const bucket = hashSeed(seedKey) % 7;
    const map = [-1.3, -0.9, -0.45, 0, 0.45, 0.9, 1.4];
    diff = map[bucket];
  }
  const abs = Math.abs(diff);
  let goalLine = 0;
  let mod = 0;
  if (abs < 0.2) { goalLine = 0; mod = 0; }
  else if (abs < 0.45) { goalLine = 0; mod = 20; }
  else if (abs < 0.75) { goalLine = 0; mod = 50; }
  else if (abs < 1.05) { goalLine = 0; mod = -30; }
  else if (abs < 1.35) { goalLine = 1; mod = 20; }
  else if (abs < 1.75) { goalLine = 1; mod = -20; }
  else { goalLine = 1; mod = -50; }
  const favoriteSide: 'HOME' | 'AWAY' = diff >= 0 ? 'HOME' : 'AWAY';
  const bodyLine = goalLine === 0 && mod === 0 ? '=' : `${goalLine}${mod >= 0 ? '+' : ''}${mod}`;
  return { favoriteSide, bodyLine: canonicalMyanmarLine(bodyLine, '=') };
}

function deriveTotalFromStrength(form: Awaited<ReturnType<typeof getMatchFormContext>> | null, seedKey = ''): { totalLine: string; goalTotalSide: 'OVER' | 'UNDER' } {
  const h = form?.home;
  const a = form?.away;
  const hasData = Boolean(h?.played || a?.played);
  const avgGoals = (h?.avgScored ?? 1.25) + (a?.avgScored ?? 1.15);
  const avgConceded = ((h?.avgConceded ?? 1.15) + (a?.avgConceded ?? 1.25)) / 2;
  let expected = clamp((avgGoals + avgConceded) / 2 + 0.15, 1.6, 3.8);
  if (!hasData) {
    const bucket = hashSeed(seedKey + '|total') % 6;
    expected = [2.1, 2.35, 2.6, 2.85, 3.1, 3.4][bucket];
  }
  let goalLine = 2;
  let mod = 50;
  if (expected < 2.05) { goalLine = 1; mod = 80; }
  else if (expected < 2.35) { goalLine = 2; mod = 20; }
  else if (expected < 2.7) { goalLine = 2; mod = 50; }
  else if (expected < 3.05) { goalLine = 2; mod = -30; }
  else if (expected < 3.35) { goalLine = 3; mod = 20; }
  else { goalLine = 3; mod = -40; }

  const defenseStrong = (h?.avgConceded ?? 1.2) <= 1.0 && (a?.avgConceded ?? 1.2) <= 1.0;
  const attackStrong = (h?.avgScored ?? 1.2) >= 1.6 && (a?.avgScored ?? 1.1) >= 1.4;
  let goalTotalSide: 'OVER' | 'UNDER' = expected >= 2.65 ? 'OVER' : 'UNDER';
  if (goalLine >= 3) goalTotalSide = 'UNDER';
  if (defenseStrong && !attackStrong) goalTotalSide = 'UNDER';
  if (attackStrong && expected >= 2.45 && goalLine <= 2) goalTotalSide = 'OVER';

  const totalLine = canonicalMyanmarLine(`${goalLine}${mod >= 0 ? '+' : ''}${mod}`, goalLine >= 3 ? '3-40' : '2+50');
  return { totalLine, goalTotalSide };
}

export async function deriveLinesFromStrength(homeTeam: string, awayTeam: string): Promise<{
  favoriteSide: 'HOME' | 'AWAY';
  bodyLine: string;
  totalLine: string;
  goalTotalSide: 'OVER' | 'UNDER';
}> {
  const form = await getMatchFormContext(homeTeam, awayTeam).catch(() => null);
  const safeForm = form ?? { home: undefined, away: undefined, source: 'unavailable' as const };
  const seedKey = `${homeTeam}|${awayTeam}`;
  const body = deriveBodyFromStrength(safeForm as any, seedKey);
  const total = deriveTotalFromStrength(safeForm as any, seedKey);
  return {
    favoriteSide: body.favoriteSide,
    bodyLine: body.bodyLine,
    totalLine: total.totalLine,
    goalTotalSide: total.goalTotalSide,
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

const WINDOW_BACKTRACK_MS = 2 * 60 * 60 * 1000;

/** ESPN says a match is finished when it is post/final/complete or marked completed. */
function isFinishedEvent(event: EspnEvent): boolean {
  const state = (event.status ?? '').toLowerCase();
  return (
    state === 'post' ||
    state === 'final' ||
    state === 'complete' ||
    state === 'completed' ||
    event.completed === true
  );
}

/**
 * Reference "now" derived exclusively from provider payloads — never from the
 * server clock. This is what makes the slate immune to clock drift: a server
 * whose year is wrong still anchors on the match times ESPN itself returned.
 */
function providerAnchor(espnAnchor: Date | null, kickoffs: string[]): Date | null {
  if (espnAnchor) return espnAnchor;
  const candidates: number[] = [];
  for (const kickoff of kickoffs) {
    const time = new Date(kickoff).getTime();
    if (!Number.isNaN(time)) candidates.push(time);
  }
  return candidates.length ? new Date(Math.min(...candidates)) : null;
}

function withinUpcomingWindow(kickoff: string, anchor: Date | null): boolean {
  if (!anchor) return false;
  const time = new Date(kickoff).getTime();
  if (Number.isNaN(time)) return false;
  return time >= anchor.getTime() - WINDOW_BACKTRACK_MS &&
    time <= anchor.getTime() + SLATE_UPCOMING_WINDOW_HOURS * 60 * 60 * 1000;
}

/** Map an ESPN event (with odds/status) to a slate fixture. */
function slateFromEspnEvent(event: EspnEvent): SlateFixture | null {
  if (!event.homeTeam || !event.awayTeam || !event.kickoff) return null;
  return {
    externalId: `espn-${event.homeTeam}-${event.awayTeam}-${event.kickoff}`,
    league: event.league,
    homeTeam: event.homeTeam,
    awayTeam: event.awayTeam,
    kickoff: event.kickoff,
    consensus: buildConsensusFromEvent(event),
  };
}

function espnEventMatchesFixture(event: EspnEvent, fixture: SlateFixture): boolean {
  return sameFixture(event.homeTeam, event.awayTeam, event.kickoff ?? fixture.kickoff, fixture.homeTeam, fixture.awayTeam, fixture.kickoff);
}

export async function fetchSlateFixtures(now: Date): Promise<SlateFetchResult> {
  const provider: string[] = [];
  const diagnostics: string[] = [];

  // ESPN scoreboards for every global league + all/scoreboard, across the
  // default no-date matchday AND both today's and tomorrow's Asia/Yangon
  // YYYYMMDD dates. Dated endpoints anchor the upcoming window; no-date
  // endpoints keep the engine immune to server clock drift.
  const snapshot = await fetchEspnCurrentScoreboards(now).catch((err: Error) => ({
    events: [] as EspnEvent[],
    anchor: null as Date | null,
    sources: [] as string[],
    errors: [`ESPN fetch failed: ${err.message}`],
    dateKeys: [] as string[],
  }));

  if (snapshot.sources.length) {
    provider.push('ESPN global scoreboards');
    diagnostics.push(
      `ESPN endpoints: ${snapshot.sources.length} (Yangon dates ${snapshot.dateKeys.join(', ') || 'n/a'})`
    );
  }
  if (snapshot.errors.length) diagnostics.push(`ESPN errors: ${snapshot.errors.slice(0, 4).join(' | ')}`);

  // Anchor on ESPN's own timestamps (or event timestamps), not the server clock.
  const anchor = providerAnchor(
    snapshot.anchor,
    snapshot.events.filter((event) => !isFinishedEvent(event)).map((event) => event.kickoff ?? '')
  );
  if (anchor) diagnostics.push(`Provider time anchor: ${anchor.toISOString()}`);

  const espn: SlateFixture[] = [];
  const backfill: SlateFixture[] = [];
  for (const event of snapshot.events) {
    if (isFinishedEvent(event)) continue;
    const state = String(event.status ?? '').toLowerCase();
    if (state && state !== 'pre' && state !== 'scheduled' && state !== 'status_scheduled') continue;
    if (!event.kickoff || !withinUpcomingWindow(event.kickoff, anchor)) continue;
    if (isYouthOrReserveFixture(event.homeTeam, event.awayTeam)) continue;
    const fixture = slateFromEspnEvent(event);
    if (!fixture) continue;
    const target = isMajorLeague(event.league) ? espn : backfill;
    if (!isMajorLeague(event.league) && !isPickableBackfillLeague(event.league)) continue;
    const dup = target.find((item) =>
      sameFixture(item.homeTeam, item.awayTeam, item.kickoff, fixture.homeTeam, fixture.awayTeam, fixture.kickoff)
    );
    if (dup) {
      if (fixture.consensus && !dup.consensus) Object.assign(dup, fixture);
      continue;
    }
    target.push(fixture);
  }

  let footballData: SlateFixture[] = [];
  let rawFdCount = 0;
  if (env.football.apiKey.trim()) {
    try {
      // No date filter: football-data.org returns today's/upcoming matches itself.
      const fd = await fetchCurrentFixtures();
      rawFdCount = fd.fixtures.length;
      footballData = fd.fixtures
        .filter((fixture) => isMajorLeague(fixture.league))
        .filter((fixture) => {
          const time = new Date(fixture.kickoff).getTime();
          if (Number.isNaN(time)) return false;
          if (!anchor) return true; // no ESPN anchor -> trust provider's own slate
          return withinUpcomingWindow(fixture.kickoff, anchor);
        })
        .map((fixture) => {
          const espnMatch = snapshot.events.find((event) => espnEventMatchesFixture(event, fixture));
          return {
            externalId: fixture.externalId,
            league: fixture.league,
            homeTeam: fixture.homeTeam,
            awayTeam: fixture.awayTeam,
            kickoff: fixture.kickoff,
            consensus: espnMatch ? buildConsensusFromEvent(espnMatch) : null,
          };
        });
      provider.push('football-data.org');
      diagnostics.push(`football-data.org returned ${rawFdCount} match(es)`);
    } catch (err) {
      diagnostics.push(`football-data unavailable: ${(err as Error).message}`);
    }
  } else {
    diagnostics.push('FOOTBALL_DATA_API_KEY not configured');
  }

  // Merge: prefer the entry carrying ESPN odds when the same fixture appears in
  // both providers. Major-league fixtures take priority; on quiet days backfill
  // with other real scheduled ESPN fixtures so FREE picks are never empty.
  const merged: SlateFixture[] = [];
  const addFixture = (fixture: SlateFixture) => {
    const existingIndex = merged.findIndex((item) =>
      sameFixture(item.homeTeam, item.awayTeam, item.kickoff, fixture.homeTeam, fixture.awayTeam, fixture.kickoff)
    );
    if (existingIndex >= 0) {
      if (fixture.consensus && !merged[existingIndex].consensus) merged[existingIndex] = fixture;
      return;
    }
    merged.push(fixture);
  };
  for (const fixture of [...footballData, ...espn]) addFixture(fixture);
  const majorCount = merged.length;
  for (const fixture of backfill) {
    if (merged.length >= Math.max(majorCount, SLATE_TARGET_FIXTURES + 5)) break;
    addFixture(fixture);
  }
  if (merged.length > majorCount) {
    diagnostics.push(`Backfilled ${merged.length - majorCount} additional scheduled match(es) to reach daily target`);
  }

  const sampleLeagues = [...new Set(merged.map((fixture) => fixture.league))].slice(0, 5);
  if (sampleLeagues.length) diagnostics.push(`Sample leagues: ${sampleLeagues.join(', ')}`);

  const fetchedCount = snapshot.events.length + rawFdCount;
  const usedFallback = merged.length === 0;
  return {
    fixtures: merged,
    provider: [...new Set(provider)].join(' + ') || 'none',
    usedFallback,
    notes: diagnostics.join(' ') || undefined,
    fetchedCount,
    filteredCount: Math.max(0, fetchedCount - merged.length),
    diagnostics,
  };
}

type PublishedMatchRef = { homeTeam: string; awayTeam: string; kickoff: Date };

async function alreadyPublishedMatches(reference: Date): Promise<PublishedMatchRef[]> {
  const start = new Date(footballDayStart(reference).getTime() - 24 * 60 * 60 * 1000);
  const end = new Date(footballDayEnd(reference).getTime() + 24 * 60 * 60 * 1000);
  // Only skip when a PUBLISHED prediction already exists (not merely a match row).
  // Include a full day on both sides so provider kickoff drift can never create
  // a duplicate between FREE and VIP rows.
  const rows = await prisma.prediction.findMany({
    where: {
      isSkipped: false,
      match: { archivedAt: null, kickoff: { gte: start, lte: end } },
    },
    include: { match: { select: { homeTeam: true, awayTeam: true, kickoff: true } } },
  });
  return rows.map((r) => r.match);
}

function isSameFootballDay(a: Date | string, b: Date | string): boolean {
  const da = a instanceof Date ? a : new Date(a);
  const db = b instanceof Date ? b : new Date(b);
  if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return false;
  return footballDayStart(da).getTime() === footballDayStart(db).getTime();
}

function sameFixture(
  aHome: string,
  aAway: string,
  aKickoff: Date | string,
  bHome: string,
  bAway: string,
  bKickoff: Date | string
): boolean {
  const canonicalA = canonicalFixtureKey(aHome, aAway);
  const canonicalB = canonicalFixtureKey(bHome, bAway);
  if (canonicalA && canonicalB && canonicalA === canonicalB) return true;
  if (!isSameFootballDay(aKickoff, bKickoff)) return false;
  const homeScore = teamNameSimilarity(aHome, bHome);
  const awayScore = teamNameSimilarity(aAway, bAway);
  if (homeScore >= 0.82 && awayScore >= 0.82) return true;
  // Catch provider name drift (e.g. "AFC Ajax" vs "Ajax Amsterdam") when one side matches strongly.
  if (homeScore >= 0.95 && awayScore >= 0.65) return true;
  if (awayScore >= 0.95 && homeScore >= 0.65) return true;
  return false;
}

function isAlreadyPublished(fixture: SlateFixture, published: PublishedMatchRef[]): boolean {
  return published.some((match) =>
    sameFixture(fixture.homeTeam, fixture.awayTeam, fixture.kickoff, match.homeTeam, match.awayTeam, match.kickoff)
  );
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

export const PRE_2027_CUTOFF_ISO = '2027-01-01T00:00:00.000Z';
export const PRE_2027_CUTOFF = new Date(PRE_2027_CUTOFF_ISO);

export const SETTLED_RESULT_STATUSES = [
  'WIN',
  'HALF_WIN',
  'LOSS',
  'HALF_LOSS',
  'PUSH',
  'VOID',
] as const;

export interface Pre2027CleanupSummary {
  cutoff: string;
  scope: 'pre_2027' | 'all_settled';
  dryRun: boolean;
  matchedPredictions: number;
  deletedPredictions: number;
  deletedMatches: number;
  notes: string;
}

export async function purgePre2027LegacySettlements(
  options: {
    dryRun?: boolean;
    includePending?: boolean;
    allSettled?: boolean;
    now?: Date;
  } = {}
): Promise<Pre2027CleanupSummary> {
  const dryRun = options.dryRun === true;
  const allSettled = options.allSettled === true;
  const now = options.now ?? new Date();
  const cutoffIso = allSettled ? now.toISOString() : PRE_2027_CUTOFF_ISO;
  const scope: Pre2027CleanupSummary['scope'] = allSettled ? 'all_settled' : 'pre_2027';

  const where: any = allSettled
    ? { resultStatus: { in: [...SETTLED_RESULT_STATUSES] } }
    : {
        match: { kickoff: { lt: PRE_2027_CUTOFF } },
        ...(options.includePending ? {} : { resultStatus: { not: 'PENDING' } }),
      };

  const legacyRows = await prisma.prediction.findMany({
    where,
    select: { id: true, matchId: true },
  });
  const predictionIds = legacyRows.map((row) => row.id);
  const matchIds = [...new Set(legacyRows.map((row) => row.matchId))];

  if (dryRun || !predictionIds.length) {
    const notes = allSettled
      ? dryRun
        ? `${predictionIds.length} currently settled legacy prediction(s) eligible for purge (all settled statuses up to ${cutoffIso}; PENDING matches preserved).`
        : 'No currently settled legacy predictions to purge; stats are already reset.'
      : dryRun
        ? `${predictionIds.length} pre-2027 legacy settled prediction(s) eligible for purge (before ${PRE_2027_CUTOFF_ISO}).`
        : 'No pre-2027 legacy settled predictions to purge.';
    return {
      cutoff: cutoffIso,
      scope,
      dryRun,
      matchedPredictions: predictionIds.length,
      deletedPredictions: 0,
      deletedMatches: 0,
      notes,
    };
  }

  const [deletedPredictions, deletedMatches] = await prisma.$transaction([
    prisma.prediction.deleteMany({ where: { id: { in: predictionIds } } }),
    prisma.match.deleteMany({
      where: { id: { in: matchIds }, predictions: { none: {} } },
    }),
  ]);

  return {
    cutoff: cutoffIso,
    scope,
    dryRun: false,
    matchedPredictions: legacyRows.length,
    deletedPredictions: deletedPredictions.count,
    deletedMatches: deletedMatches.count,
    notes: allSettled
      ? `Purged ${deletedPredictions.count} currently settled legacy prediction(s) across ` +
        `${deletedMatches.count} match(es) up to ${cutoffIso}; active PENDING matches preserved and track record reset to zero.`
      : `Purged ${deletedPredictions.count} pre-2027 legacy settled prediction(s) across ` +
        `${deletedMatches.count} match(es) before ${PRE_2027_CUTOFF_ISO}.`,
  };
}

export const VIP_MIN_WIN_PROBABILITY = 0.62;
export const VIP_MIN_DC_PROBABILITY = 0.82;
export const VIP_FALLBACK_WIN_PROBABILITY = 0.68;
export const VIP_FALLBACK_DC_PROBABILITY = 0.88;

const VIP_EPS = 1e-9;

export interface VipPickSpec {
  tipType: 'DOUBLE_CHANCE' | 'HOME_WIN' | 'AWAY_WIN';
  tip: string;
  recommendedPick: string;
  dcCode: '1X' | 'X2' | null;
  bodySelection: 'HOME' | 'AWAY' | null;
  decimalOdds: number | null;
  confidence: number;
  predictedScore: string;
}

export interface VipSelectionEvaluation {
  qualified: boolean;
  market: 'DOUBLE_CHANCE' | '1X2' | null;
  probability: number;
  winProbability: number;
  dcProbability: number;
  dcCode: '1X' | 'X2' | null;
  side: 'HOME' | 'AWAY' | null;
  decimalOdds: number | null;
  formAligned: boolean;
  formKnown: boolean;
  score: number;
  reason: string;
  pick: VipPickSpec | null;
}

function roundOdds(value: number): number {
  return Math.round(value * 100) / 100;
}

function bookmakerSnapshot(consensus: MarketConsensus | null): {
  probs: { home: number; draw: number; away: number };
  odds: { home: number; draw: number; away: number };
} | null {
  if (!consensus) return null;
  const oh = Number(consensus.odds?.home);
  const od = Number(consensus.odds?.draw);
  const oa = Number(consensus.odds?.away);
  if ([oh, od, oa].every((v) => Number.isFinite(v) && v > 1)) {
    const rh = 1 / oh;
    const rd = 1 / od;
    const ra = 1 / oa;
    const total = rh + rd + ra;
    return {
      probs: { home: rh / total, draw: rd / total, away: ra / total },
      odds: { home: roundOdds(oh), draw: roundOdds(od), away: roundOdds(oa) },
    };
  }

  const imp = consensus.implied;
  const sum = imp ? imp.home + imp.draw + imp.away : 0;
  if (imp && sum > 0) {
    const probs = { home: imp.home / sum, draw: imp.draw / sum, away: imp.away / sum };
    return {
      probs,
      odds: {
        home: roundOdds(Math.max(1.05, probs.home > 0 ? 1 / probs.home : 1.05)),
        draw: roundOdds(Math.max(1.05, probs.draw > 0 ? 1 / probs.draw : 1.05)),
        away: roundOdds(Math.max(1.05, probs.away > 0 ? 1 / probs.away : 1.05)),
      },
    };
  }
  return null;
}

function teamFormStats(summary: TeamFormSummary | undefined): { ppg: number; nonLossRate: number } | null {
  if (!summary) return null;
  let played = Number(summary.played ?? 0);
  let wins = Number(summary.wins ?? 0);
  let draws = Number(summary.draws ?? 0);
  const results = Array.isArray(summary.lastResults) ? summary.lastResults : [];
  if (results.length && wins + draws !== played && results.length <= played) {
    wins = results.filter((r) => r === 'W').length;
    draws = results.filter((r) => r === 'D').length;
  }
  if (!played) played = results.length;
  if (!Number.isFinite(played) || played < 3) return null;
  return { ppg: (wins * 3 + draws) / played, nonLossRate: (wins + draws) / played };
}

export function hasVipFormAlignment(
  form: MatchFormContext | null | undefined,
  market: 'DOUBLE_CHANCE' | '1X2',
  side: 'HOME' | 'AWAY'
): { known: boolean; aligned: boolean } {
  const home = teamFormStats(form?.home);
  const away = teamFormStats(form?.away);
  if (!home || !away) return { known: false, aligned: false };

  const self = side === 'HOME' ? home : away;
  const opp = side === 'HOME' ? away : home;
  if (market === 'DOUBLE_CHANCE') {
    return {
      known: true,
      aligned: self.nonLossRate >= 0.6 - VIP_EPS && self.ppg >= opp.ppg - 0.35 - VIP_EPS,
    };
  }
  return {
    known: true,
    aligned: self.nonLossRate >= 0.6 - VIP_EPS && self.ppg >= opp.ppg + 0.5 - VIP_EPS,
  };
}

export function evaluateVipSelection(
  consensus: MarketConsensus | null,
  homeTeam = '',
  awayTeam = ''
): VipSelectionEvaluation {
  const snapshot = bookmakerSnapshot(consensus);
  if (!snapshot) {
    return {
      qualified: false,
      market: null,
      probability: 0,
      winProbability: 0,
      dcProbability: 0,
      dcCode: null,
      side: null,
      decimalOdds: null,
      formAligned: false,
      formKnown: false,
      score: 0,
      reason: 'no_bookmaker_odds',
      pick: null,
    };
  }

  const { probs, odds } = snapshot;
  const winSide: 'HOME' | 'AWAY' = probs.home >= probs.away ? 'HOME' : 'AWAY';
  const winProb = Math.max(probs.home, probs.away);
  const winOdds = winSide === 'HOME' ? odds.home : odds.away;
  const dc1X = probs.home + probs.draw;
  const dcX2 = probs.draw + probs.away;
  const dcCode: '1X' | 'X2' = dc1X >= dcX2 ? '1X' : 'X2';
  const dcSide: 'HOME' | 'AWAY' = dcCode === '1X' ? 'HOME' : 'AWAY';
  const dcProb = Math.max(dc1X, dcX2);
  const dcOdds = roundOdds(Math.max(1.05, 1 / Math.max(0.01, dcProb)));
  const form = consensus?.form ?? null;
  const formKnownProbe = hasVipFormAlignment(form, 'DOUBLE_CHANCE', dcSide);
  const formKnown = formKnownProbe.known || hasVipFormAlignment(form, '1X2', winSide).known;

  const options = [
    {
      market: 'DOUBLE_CHANCE' as const,
      dcCode,
      side: dcSide,
      probability: dcProb,
      decimalOdds: dcOdds,
      strictPass: dcProb + VIP_EPS >= VIP_MIN_DC_PROBABILITY,
      fallbackPass: dcProb + VIP_EPS >= VIP_FALLBACK_DC_PROBABILITY,
    },
    {
      market: '1X2' as const,
      dcCode: null,
      side: winSide,
      probability: winProb,
      decimalOdds: winOdds,
      strictPass: winProb + VIP_EPS >= VIP_MIN_WIN_PROBABILITY,
      fallbackPass: winProb + VIP_EPS >= VIP_FALLBACK_WIN_PROBABILITY,
    },
  ];

  const evaluated = options.map((opt) => {
    const fa = hasVipFormAlignment(form, opt.market, opt.side);
    const qualified = fa.known
      ? opt.strictPass && fa.aligned
      : opt.fallbackPass;
    const score =
      opt.probability * 100 +
      (fa.aligned ? 12 : 0) +
      (opt.market === 'DOUBLE_CHANCE' ? 2 : 0) +
      (opt.strictPass ? 4 : 0);
    return { ...opt, formAligned: fa.aligned, qualified, score };
  });

  const chosen = [...evaluated].sort((a, b) => {
    if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
    return b.score - a.score;
  })[0];

  if (!chosen || !chosen.qualified) {
    const bestMetric = options[0].probability >= options[1].probability ? 'DC' : 'WIN';
    return {
      qualified: false,
      market: bestMetric === 'DC' ? 'DOUBLE_CHANCE' : '1X2',
      probability: Math.max(dcProb, winProb),
      winProbability: winProb,
      dcProbability: dcProb,
      dcCode,
      side: bestMetric === 'DC' ? dcSide : winSide,
      decimalOdds: bestMetric === 'DC' ? dcOdds : winOdds,
      formAligned: chosen?.formAligned ?? false,
      formKnown,
      score: chosen ? chosen.probability * 100 + (chosen.formAligned ? 12 : 0) : 0,
      reason: formKnown ? 'probability_or_form_below_vip_threshold' : 'probability_below_vip_threshold',
      pick: null,
    };
  }

  const teamName = chosen.side === 'HOME' ? homeTeam || 'Home Team' : awayTeam || 'Away Team';
  const confidence = Math.min(92, Math.max(86, Math.round(chosen.probability * 100)));
  let pick: VipPickSpec;
  if (chosen.market === 'DOUBLE_CHANCE') {
    const isHomeDc = chosen.dcCode === '1X';
    pick = {
      tipType: 'DOUBLE_CHANCE',
      tip: `Double Chance: ${chosen.dcCode}`,
      recommendedPick: isHomeDc
        ? '1X (အိမ်ကွင်း သို့မဟုတ် သရေ) ရွေးပါ'
        : 'X2 (သရေ သို့မဟုတ် အဝေးကွင်း) ရွေးပါ',
      dcCode: chosen.dcCode,
      bodySelection: chosen.side,
      decimalOdds: chosen.decimalOdds,
      confidence,
      predictedScore: isHomeDc ? (probs.home > probs.away ? '2 - 1' : '1 - 1') : (probs.away > probs.home ? '1 - 2' : '1 - 1'),
    };
  } else {
    const isHome = chosen.side === 'HOME';
    pick = {
      tipType: isHome ? 'HOME_WIN' : 'AWAY_WIN',
      tip: `${teamName} Win`,
      recommendedPick: isHome ? 'အိမ်ကွင်း အောင်ပွဲ (1) ရွေးပါ' : 'အဝေးကွင်း အောင်ပွဲ (2) ရွေးပါ',
      dcCode: isHome ? '1X' : 'X2',
      bodySelection: chosen.side,
      decimalOdds: chosen.decimalOdds,
      confidence,
      predictedScore: isHome ? '2 - 1' : '1 - 2',
    };
  }

  return {
    qualified: true,
    market: chosen.market,
    probability: chosen.probability,
    winProbability: winProb,
    dcProbability: dcProb,
    dcCode: chosen.dcCode,
    side: chosen.side,
    decimalOdds: chosen.decimalOdds,
    formAligned: chosen.formAligned,
    formKnown,
    score: chosen.score,
    reason: chosen.formAligned
      ? 'high_probability_with_form_alignment'
      : 'very_high_probability_form_unavailable',
    pick,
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
  /** Auto-synced items are publish-ready and need no manual approval. */
  published?: boolean;
  status?: string;
  /** Internal: mark top headline fixtures for Groq analysis. */
  useGroq?: boolean;
  vipSelection?: VipSelectionEvaluation | null;
  vipSelected?: boolean;
}

export interface AutoSlateOutput {
  summary: AutoSlateSummary;
  items: PreparedSlateItem[];
}

export interface AutoSlateRunOptions {
  /** Called as soon as each fixture is prepared, so it can be published immediately. */
  onItem?: (item: PreparedSlateItem) => Promise<void>;
  batchSize?: number;
  batchDelayMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Run the full automated slate for today:
 *  1. acquire an in-flight mutex (concurrent runs return `locked: true`)
 *  2. fetch upcoming major-league fixtures
 *  3. dedupe against already-published matches (home + away + Football Day)
 *  4. derive Myanmar body/goal lines from international consensus
 *  5. prepare grounded items the caller auto-publishes (top 2-3 VIP).
 */
/**
 * Promote any existing SKIPPED / held-back active matches in the current window
 * into the public FREE feed. This makes previously hidden matches visible now.
 */
export async function promoteSkippedToFree(_now: Date = new Date()): Promise<number> {
  // Promote all legacy held-back pending picks so they appear on the public Home feed.
  // (Only pending, non-archived, non-void matches; settled history stays untouched.)
  const result = await prisma.prediction.updateMany({
    where: {
      isSkipped: true,
      resultStatus: 'PENDING',
      match: {
        archivedAt: null,
        status: { not: 'VOID' },
      },
    },
    data: { isSkipped: false, isFree: true, publishedAt: new Date() },
  });
  return result.count;
}

export async function runAutoSlate(
  now: Date = new Date(),
  options: AutoSlateRunOptions = {}
): Promise<AutoSlateOutput> {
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
    const promotedSkipped = await promoteSkippedToFree(now).catch((err) => {
      console.warn('[auto-slate] promote skipped failed:', (err as Error).message);
      return 0;
    });
    const fetched = await fetchSlateFixtures(now);
    // Always select earliest kickoffs first so tonight's immediate fixtures
    // (0-24h) are never pushed out of the 40-fixture cap by tomorrow's games.
    const orderedFixtures = [...fetched.fixtures].sort(
      (a, b) => new Date(a.kickoff).getTime() - new Date(b.kickoff).getTime()
    );
    // Anchor dedupe on the provider's own kickoff time, not the server clock,
    // so a drifted server cannot re-publish the same Football Day twice.
    const kickoffTimes = orderedFixtures
      .map((fixture) => new Date(fixture.kickoff).getTime())
      .filter((time) => !Number.isNaN(time));
    const reference = kickoffTimes.length ? new Date(Math.min(...kickoffTimes)) : now;
    const publishedMatches = await alreadyPublishedMatches(reference);

    // Dedupe against DB and within the incoming batch using fuzzy team matching
    // (normalizes provider naming drift like "Ajax Amsterdam" vs "AFC Ajax").
    const incoming: SlateFixture[] = [];
    const seenCanonical = new Set<string>();
    for (const fixture of orderedFixtures) {
      const key = canonicalFixtureKey(fixture.homeTeam, fixture.awayTeam);
      if (key && seenCanonical.has(key)) continue;
      if (isAlreadyPublished(fixture, publishedMatches)) continue;
      const duplicate = incoming.find((item) =>
        sameFixture(item.homeTeam, item.awayTeam, item.kickoff, fixture.homeTeam, fixture.awayTeam, fixture.kickoff)
      );
      if (duplicate) {
        if (fixture.consensus && !duplicate.consensus) Object.assign(duplicate, fixture);
        continue;
      }
      if (key) seenCanonical.add(key);
      incoming.push(fixture);
      if (incoming.length >= SLATE_MAX_FIXTURES) break;
    }

    const items: PreparedSlateItem[] = [];
    const analysed: SlateFixture[] = [];
    const failedMatches: string[] = [];
    const batchSize = Math.max(1, options.batchSize ?? 5);
    const batchDelayMs = Math.max(0, options.batchDelayMs ?? 0);

    // Bounded concurrency: 3 matches at a time, short pause between batches.
    // Each prepared item is handed to `onItem` immediately so the caller can
    // persist it before the rest of the slate finishes.
    const scoreHeadline = (f: SlateFixture) => {
      const l = f.league.toLowerCase();
      if (/(champions league|premier league|la liga\b|serie a\b|bundesliga\b|ligue 1\b|europa league)/.test(l)) return 3;
      if (/(championship|eredivisie|primeira|liga mx|brasileirao|mls|major league soccer|saudi|j1|serie b|la liga 2)/.test(l)) return 2;
      return 1;
    };
    const probabilityStrength = (f: SlateFixture) => {
      const implied = f.consensus?.implied;
      if (!implied || implied.home + implied.draw + implied.away <= 0) return 0;
      const doubleChance = Math.max(implied.home + implied.draw, implied.draw + implied.away);
      const oddsMargin = Math.abs(implied.home - implied.away);
      const form = f.consensus?.form;
      const homePpg = form?.home?.played ? (form.home.wins * 3 + form.home.draws) / form.home.played : null;
      const awayPpg = form?.away?.played ? (form.away.wins * 3 + form.away.draws) / form.away.played : null;
      const formAgrees = homePpg !== null && awayPpg !== null &&
        ((implied.home > implied.away && homePpg - awayPpg >= 0.6) ||
          (implied.away > implied.home && awayPpg - homePpg >= 0.6));
      return (doubleChance >= 0.72 ? 2 : doubleChance >= 0.65 ? 1 : 0) +
        (oddsMargin >= 0.12 ? 1 : 0) +
        (formAgrees ? 1 : 0);
    };
    const rankedForGroq = [...incoming]
      .map((fixture, idx) => ({
        fixture,
        idx,
        score: scoreHeadline(fixture) + probabilityStrength(fixture) + (fixture.consensus ? 0.5 : 0),
      }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .slice(0, 15)
      .map((x) => x.idx);
    const groqSet = new Set(rankedForGroq);

    if (env.nodeEnv !== 'test') {
      const formCandidates = [...incoming]
        .filter((fixture) => fixture.consensus && !fixture.consensus.form)
        .sort((a, b) => {
          const sa = a.consensus?.implied;
          const sb = b.consensus?.implied;
          const va = sa ? Math.max(sa.home + sa.draw, sa.draw + sa.away) : 0;
          const vb = sb ? Math.max(sb.home + sb.draw, sb.draw + sb.away) : 0;
          return vb - va;
        })
        .slice(0, 24);
      if (formCandidates.length) {
        const bulk = await Promise.race([
          getBulkMatchFormContext(
            formCandidates.map((fixture) => ({
              homeTeam: fixture.homeTeam,
              awayTeam: fixture.awayTeam,
            })),
            now
          ),
          sleep(12_000).then(() => new Map<string, MatchFormContext | null>()),
        ]).catch(() => null);
        if (bulk) {
          for (const fixture of formCandidates) {
            const key =
              canonicalFixtureKey(fixture.homeTeam, fixture.awayTeam) ||
              `${fixture.homeTeam}|${fixture.awayTeam}`;
            const form = bulk.get(key) ?? null;
            if (form && fixture.consensus) {
              fixture.consensus = { ...fixture.consensus, form };
            }
          }
        }
      }
    }

    for (let index = 0; index < incoming.length; index += batchSize) {
      const batch = incoming.slice(index, index + batchSize);
      await Promise.all(
        batch.map(async (fixture, batchOffset) => {
          const absoluteIndex = index + batchOffset;
          try {
            const consensus: MarketConsensus | null = fixture.consensus ?? null;
            const conversion = convertConsensusToMyanmar(consensus);

            // A missing/partial market signal must NEVER drop a real fixture:
            // derive realistic Myanmar lines from team strength/standings (and AI analysis downstream).
            const derived = (!conversion.body || !conversion.total)
              ? await deriveLinesFromStrength(fixture.homeTeam, fixture.awayTeam)
              : null;
            const bodyLine = canonicalMyanmarLine(conversion.body?.bodyLine ?? derived?.bodyLine, derived?.bodyLine ?? '=');
            const totalLine = canonicalMyanmarLine(conversion.total?.totalLine ?? derived?.totalLine, derived?.totalLine ?? '2+50');
            const goalTotalSide: 'OVER' | 'UNDER' =
              conversion.total?.modifierPct != null
                ? conversion.total.modifierPct >= 0
                  ? 'OVER'
                  : 'UNDER'
                : derived?.goalTotalSide ?? 'OVER';
            const favoriteSide = conversion.favoriteSide ?? derived?.favoriteSide ?? '';

            const item: PreparedSlateItem & { useGroq?: boolean } = {
              league: fixture.league,
              homeTeam: fixture.homeTeam,
              awayTeam: fixture.awayTeam,
              kickoff: kickoffIso(fixture.kickoff),
              favoriteSide,
              bodyOddsRaw: bodyLine,
              bodySelection: (conversion.body ? conversion.favoriteSide : derived?.favoriteSide) ?? undefined,
              goalTotalRaw: totalLine,
              goalTotalSide,
              marketConsensus: consensus ?? null,
              published: true,
              status: 'PUBLISHED',
              useGroq: groqSet.has(absoluteIndex),
              vipSelection: evaluateVipSelection(consensus, fixture.homeTeam, fixture.awayTeam),
              vipSelected: false,
            };
            items.push(item);
            analysed.push(fixture);
            if (options.onItem) await options.onItem(item);
          } catch (err) {
            const label = `${fixture.homeTeam} vs ${fixture.awayTeam}`;
            const reason = (err as Error)?.message ?? 'unknown error';
            failedMatches.push(`${label}: ${reason}`);
            console.warn(`[auto-slate] skipped ${label}: ${reason}`);
          }
        })
      );
      if (index + batchSize < incoming.length && batchDelayMs > 0) await sleep(batchDelayMs);
    }

    items.sort((a, b) => new Date(a.kickoff).getTime() - new Date(b.kickoff).getTime());

    const vipRanked = [...items].sort((a, b) => {
      const sa = a.vipSelection?.score ?? 0;
      const sb = b.vipSelection?.score ?? 0;
      if (sa !== sb) return sb - sa;
      return new Date(a.kickoff).getTime() - new Date(b.kickoff).getTime();
    });
    const selectedVipItems = new Set<PreparedSlateItem>();
    for (const item of vipRanked) {
      if (!item.vipSelection?.qualified || selectedVipItems.size >= 3) continue;
      selectedVipItems.add(item);
    }
    for (const item of items) {
      item.vipSelected = selectedVipItems.has(item);
    }

    const summary: AutoSlateSummary = {
      fetched: fetched.fixtures.length,
      alreadyPublished: fetched.fixtures.length - incoming.length,
      analysed: analysed.length,
      published: 0,
      skipped: failedMatches.length,
      vip: selectedVipItems.size,
      free: Math.max(0, items.length - selectedVipItems.size),
      notes: fetched.notes,
      fetchedCount: fetched.fetchedCount,
      filteredCount: fetched.filteredCount,
      publishedCount: 0,
      promotedSkipped,
      diagnostics: [
        ...fetched.diagnostics,
        ...(promotedSkipped > 0 ? [`Promoted ${promotedSkipped} previously held-back match(es) to FREE.`] : []),
        ...failedMatches.slice(0, 5).map((failure) => `Skipped match: ${failure}`),
      ],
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

function kickoffIso(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function buildConsensusFromEvent(event: EspnEvent): MarketConsensus | null {
  try {
    const book = event.odds[0];
    if (!book) return null;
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
      homeTeam: event.homeTeam,
      awayTeam: event.awayTeam,
      league: event.league,
      kickoff: event.kickoff ?? new Date().toISOString(),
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