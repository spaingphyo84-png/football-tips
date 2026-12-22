import { env } from '../config/env';
import { getMatchFormContext, type MatchFormContext, type TeamFormSummary } from './teamForm';
import { teamNameSimilarity } from '../utils/teamMatch';
import { fetchJsonWithRetry } from '../utils/http';
import { MMT_OFFSET_MINUTES } from '../utils/bettingDay';

export type ConsensusSide = 'HOME' | 'AWAY' | 'DRAW' | null;
export type LineSide = 'HOME' | 'AWAY' | null;
export type TotalSide = 'OVER' | 'UNDER' | null;

export interface MarketOdds {
  home: number | null;
  draw: number | null;
  away: number | null;
  over: number | null;
  under: number | null;
  totalLine: number | null;
  handicapLine: number | null;
  handicapSide: LineSide;
}

export interface ImpliedProbabilities {
  home: number;
  draw: number;
  away: number;
  over: number | null;
  under: number | null;
  totalLine: number | null;
  handicapLine: number | null;
  handicapSide: LineSide;
}

export interface MarketConsensus {
  homeTeam: string;
  awayTeam: string;
  league: string;
  kickoff: string | null;
  odds: MarketOdds;
  implied: ImpliedProbabilities;
  bookmakers: string[];
  form: MatchFormContext | null;
  webSnippet: string | null;
  sources: string[];
  notes: string | null;
}

interface BookmakerOdds {
  provider: string;
  home: number | null;
  draw: number | null;
  away: number | null;
  over: number | null;
  under: number | null;
  totalLine: number | null;
  handicapLine: number | null;
  handicapSide: LineSide;
}

export interface EspnEvent {
  homeTeam: string;
  awayTeam: string;
  league: string;
  kickoff: string | null;
  odds: BookmakerOdds[];
  /** ESPN status slug, e.g. "pre"/"in"/"post". */
  status?: string;
  /** True when ESPN marks the event as completed. */
  completed?: boolean;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; value: MarketConsensus | null }>();

export function clearMarketConsensusCache(): void {
  cache.clear();
}

export function americanToDecimalOdds(value: unknown): number | null {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(numeric)) return null;
  const raw: number = numeric;
  if (raw > 1 && raw < 20) return raw;
  if (raw > 0) return 1 + raw / 100;
  if (raw < 0) return 1 + 100 / Math.abs(raw);
  return null;
}

export function decimalToImpliedProbability(value: number | null): number {
  return value != null && Number.isFinite(value) && value > 1 ? 1 / value : 0;
}

export function deVigProbabilities(
  home: number | null,
  draw: number | null,
  away: number | null
): { home: number; draw: number; away: number } | null {
  const raw = {
    home: decimalToImpliedProbability(home),
    draw: decimalToImpliedProbability(draw),
    away: decimalToImpliedProbability(away),
  };
  const total = raw.home + raw.draw + raw.away;
  if (!Number.isFinite(total) || total <= 0) return null;
  return { home: raw.home / total, draw: raw.draw / total, away: raw.away / total };
}

function parseLine(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[^0-9.+-]/g, '');
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function pickCloseOrOpen(node: any): any {
  return node?.close ?? node?.open ?? null;
}

function parseBookmakerOdds(entry: any): BookmakerOdds | null {
  if (!entry || typeof entry !== 'object') return null;

  const moneyline = entry.moneyline ?? {};
  const home = americanToDecimalOdds(pickCloseOrOpen(moneyline.home)?.odds);
  const draw = americanToDecimalOdds(pickCloseOrOpen(moneyline.draw)?.odds ?? entry.drawOdds?.moneyLine);
  const away = americanToDecimalOdds(pickCloseOrOpen(moneyline.away)?.odds);

  const overNode = pickCloseOrOpen(entry.total?.over);
  const underNode = pickCloseOrOpen(entry.total?.under);
  const over = americanToDecimalOdds(overNode?.odds);
  const under = americanToDecimalOdds(underNode?.odds);
  const totalLine = parseLine(overNode?.line ?? underNode?.line) ?? parseLine(entry.overUnder);

  const homeSpread = pickCloseOrOpen(entry.pointSpread?.home ?? entry.spread?.home);
  const awaySpread = pickCloseOrOpen(entry.pointSpread?.away ?? entry.spread?.away);
  const homeLine = parseLine(homeSpread?.line ?? entry.spread);
  const awayLine = parseLine(awaySpread?.line);
  const favoriteLine =
    homeLine != null && homeLine < 0
      ? { line: Math.abs(homeLine), side: 'HOME' as const }
      : awayLine != null && awayLine < 0
        ? { line: Math.abs(awayLine), side: 'AWAY' as const }
        : null;

  if (home == null && draw == null && away == null && over == null && under == null) return null;

  return {
    provider: String(entry?.provider?.displayName ?? entry?.provider?.name ?? 'bookmaker'),
    home,
    draw,
    away,
    over,
    under,
    totalLine,
    handicapLine: favoriteLine?.line ?? null,
    handicapSide: favoriteLine?.side ?? null,
  };
}

function espnTeamName(competitor: any): string {
  const team = competitor?.team ?? {};
  return String(team.displayName ?? team.name ?? team.shortDisplayName ?? team.abbreviation ?? '');
}

function espnDateRange(kickoff: string | null | undefined, now: Date): string {
  const center = kickoff ? new Date(kickoff) : now;
  const date = Number.isNaN(center.getTime()) ? now : center;
  const format = (value: Date) => value.toISOString().slice(0, 10).replace(/-/g, '');
  const day = (offset: number) => new Date(date.getTime() + offset * 24 * 60 * 60 * 1000);
  return `${format(day(-1))}-${format(day(1))}`;
}

/** Two-day wire-format date range covering two consecutive UTC dates. */
export function espnDateRangeFor(dates: [Date | string, Date | string]): string {
  const format = (value: Date | string) => {
    const d = value instanceof Date ? value : new Date(value);
    return d.toISOString().slice(0, 10).replace(/-/g, '');
  };
  return `${format(dates[0])}-${format(dates[1])}`;
}

export async function fetchUpcomingEspnEvents(
  now: Date = new Date(),
  dates?: [Date | string, Date | string]
): Promise<EspnEvent[]> {
  const range = dates ? espnDateRangeFor(dates) : espnDateRange(null, now);
  const url = `${env.football.espnApiBase}?dates=${range}&limit=1000&status=scheduled`;
  const result = await fetchJsonWithRetry(url, { headers: { Accept: 'application/json' } });
  if (!result.ok || result.data == null) {
    throw new Error(`ESPN upcoming scoreboard request failed (${result.status ?? 'network'})`);
  }
  return parseEspnScoreboard(result.data);
}

/** ESPN league slugs covered by the auto-daily slate. */
export const ESPN_LEAGUE_SLUGS = [
  // Top European & Cups
  'eng.1', 'esp.1', 'ita.1', 'ger.1', 'fra.1', 'uefa.champions', 'uefa.europa', 'uefa.europa.conf',
  // European 2nd tiers & cups
  'eng.2', 'eng.3', 'eng.4', 'eng.fa', 'eng.league_cup', 'esp.2', 'ita.2', 'ger.2', 'fra.2',
  // Other major European leagues
  'ned.1', 'por.1', 'bel.1', 'tur.1', 'sco.1', 'gre.1', 'aut.1', 'sui.1', 'den.1', 'nor.1', 'swe.1',
  // Americas & Asia
  'usa.1', 'mex.1', 'bra.1', 'arg.1', 'ksa.1', 'jpn.1', 'kor.1', 'aus.1',
];

/** Human-readable labels for the slugs above (ESPN omits league names in events). */
export const ESPN_LEAGUE_NAMES: Record<string, string> = {
  'eng.1': 'Premier League',
  'esp.1': 'La Liga',
  'ita.1': 'Serie A',
  'ger.1': 'Bundesliga',
  'fra.1': 'Ligue 1',
  'uefa.champions': 'UEFA Champions League',
  'uefa.europa': 'UEFA Europa League',
  'uefa.europa.conf': 'UEFA Europa Conference League',
  'eng.2': 'EFL Championship',
  'eng.3': 'EFL League One',
  'eng.4': 'EFL League Two',
  'eng.fa': 'FA Cup',
  'eng.league_cup': 'EFL Cup',
  'esp.2': 'La Liga 2',
  'ita.2': 'Serie B',
  'ger.2': 'Bundesliga 2',
  'fra.2': 'Ligue 2',
  'ned.1': 'Eredivisie',
  'por.1': 'Primeira Liga',
  'bel.1': 'Belgian Pro League',
  'tur.1': 'Turkish Super Lig',
  'sco.1': 'Scottish Premiership',
  'gre.1': 'Greek Super League',
  'aut.1': 'Austrian Bundesliga',
  'sui.1': 'Swiss Super League',
  'den.1': 'Danish Superliga',
  'nor.1': 'Eliteserien',
  'swe.1': 'Allsvenskan',
  'usa.1': 'Major League Soccer',
  'mex.1': 'Liga MX',
  'bra.1': 'Brasileirao Serie A',
  'arg.1': 'Argentine Primera Division',
  'ksa.1': 'Saudi Pro League',
  'jpn.1': 'J1 League',
  'kor.1': 'K League 1',
  'aus.1': 'A-League',
  all: 'ESPN Soccer',
};

/** Derive a usable league name from ESPN's season slug / league id. */
function leagueFromEspnEvent(event: any): string {
  const season = typeof event?.season?.slug === 'string' ? event.season.slug.toLowerCase() : '';
  const patterns: Array<[RegExp, string]> = [
    [/english-premier-league|premier-league/, 'Premier League'],
    [/laliga|la-liga/, 'La Liga'],
    [/italian-serie-a|serie-a/, 'Serie A'],
    [/italian-supercoppa|supercoppa/, 'Supercoppa Italiana'],
    [/german-bundesliga|bundesliga/, 'Bundesliga'],
    [/german-2-bundesliga/, 'Bundesliga 2'],
    [/french-ligue-1|ligue-1/, 'Ligue 1'],
    [/portuguese-primeira-liga|primeira-liga/, 'Primeira Liga'],
    [/dutch-eredivisie|eredivisie/, 'Eredivisie'],
    [/champions-league/, 'UEFA Champions League'],
    [/europa-league/, 'UEFA Europa League'],
    [/copa-del-rey/, 'Copa del Rey'],
    [/coppa-italia/, 'Coppa Italia'],
    [/coupe-de-france/, 'Coupe de France'],
    [/dfb-pokal/, 'DFB Pokal'],
    [/fa-cup/, 'FA Cup'],
    [/a-league/, 'A-League'],
    [/turkish-super-lig/, 'Turkish Super Lig'],
    [/scottish-championship/, 'Scottish Championship'],
    [/indian-super-league/, 'Indian Super League'],
    [/club-friendly/, 'Club Friendly'],
    [/south-african-premiership/, 'South African Premiership'],
    [/womens-super-league|vrouwen-eredivisie/, 'Women’s League'],
  ];
  const matched = patterns.find(([pattern]) => pattern.test(season));
  if (matched) return matched[1];

  const leagueId = String(event?.uid ?? '').match(/l:(\d+)/)?.[1] ?? '';
  const knownIds: Record<string, string> = {
    '700': 'Premier League',
    '715': 'Primeira Liga',
    '720': 'Bundesliga',
    '725': 'Eredivisie',
    '730': 'Serie A',
    '740': 'La Liga',
    '18481': 'FA Cup',
    '18992': 'A-League',
    '20381': 'Copa del Rey',
    '23541': 'Liga MX',
    '3906': 'A-League',
    '3915': 'EFL League One',
    '3927': 'Bundesliga 2',
    '3937': 'South African Premiership',
    '3940': 'Scottish Championship',
    '3946': 'Turkish Super Lig',
    '3952': 'Coupe de France',
    '3955': 'Greek Super League',
    '4005': 'Primera Division',
    '8103': 'Supercoppa Italiana',
    '8316': 'Indian Super League',
  };
  return knownIds[leagueId] ?? 'ESPN Soccer';
}

export interface EspnScoreboardSnapshot {
  /** All parsed events from the current ESPN scoreboards, across every endpoint. */
  events: EspnEvent[];
  /**
   * A clock-independent reference time derived from the ESPN payload itself
   * (its own event/day timestamps), used to measure the "next 48 hours" window.
   */
  anchor: Date | null;
  /** Endpoints that returned parseable data, for diagnostics. */
  sources: string[];
  /** Human-readable endpoint failures, for diagnostics. */
  errors: string[];
  /** Asia/Yangon YYYYMMDD date keys queried for today and tomorrow. */
  dateKeys: string[];
}

/** Asia/Yangon (UTC+6:30) calendar date formatted as ESPN's YYYYMMDD key. */
export function yangonEspnDate(date: Date = new Date(), dayOffset = 0): string {
  const shifted = new Date(
    date.getTime() + dayOffset * 24 * 60 * 60 * 1000 + MMT_OFFSET_MINUTES * 60 * 1000
  );
  return shifted.toISOString().slice(0, 10).replace(/-/g, '');
}

export interface EspnScoreboardEndpoint {
  slug: string;
  url: string;
  leagueName?: string;
  dateKey: string | null;
}

/**
 * Every ESPN scoreboard endpoint used by the auto-daily slate:
 * all 30+ global leagues + `soccer/all/scoreboard`, each queried for the default
 * no-date matchday AND for today's and tomorrow's Asia/Yangon YYYYMMDD dates.
 */
export function buildEspnScoreboardEndpoints(now: Date = new Date()): EspnScoreboardEndpoint[] {
  const base = env.football.espnApiBase.replace(/[?#].*$/, '').replace(/\/scoreboard$/i, '');
  const soccerBase = base.endsWith('/soccer') ? base : base.replace(/\/all$/i, '');
  const allScoreboard = env.football.espnApiBase.split('?')[0].replace(/\/$/, '');
  const today = yangonEspnDate(now, 0);
  const tomorrow = yangonEspnDate(now, 1);
  const dateKeys: Array<string | null> = [null, today, tomorrow];
  const endpoints = [
    ...ESPN_LEAGUE_SLUGS.map((slug) => ({
      slug,
      url: `${soccerBase}/${slug}/scoreboard`,
      leagueName: ESPN_LEAGUE_NAMES[slug] ?? slug,
    })),
    { slug: 'all', url: allScoreboard, leagueName: undefined },
  ];

  return endpoints.flatMap((endpoint) =>
    dateKeys.map((dateKey) => ({
      ...endpoint,
      dateKey,
      url: dateKey ? `${endpoint.url}?dates=${dateKey}&limit=1000` : endpoint.url,
    }))
  );
}

async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const item = items[index];
      index += 1;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

function anchorFromEspnPayload(_data: any, events: EspnEvent[]): Date | null {
  // Only EVENT timestamps are authoritative. ESPN's `day.date` can be stale
  // (e.g. Champions League returning a December 9 day while matches are on
  // December 20) and previously poisoned the 36-hour window.
  const upcoming = events.filter(
    (event) => (event.status ?? '').toLowerCase() !== 'post' && event.completed !== true
  );
  const candidates: number[] = [];
  for (const event of upcoming) {
    if (!event.kickoff) continue;
    const time = new Date(event.kickoff).getTime();
    if (!Number.isNaN(time)) candidates.push(time);
  }
  return candidates.length ? new Date(Math.min(...candidates)) : null;
}

/**
 * Fetch ESPN scoreboards for every covered league (plus the global `all`
 * scoreboard) across the default no-date matchday AND today/tomorrow in
 * Asia/Yangon (`YYYYMMDD`). Prefers dated endpoints for the time anchor so a
 * stale "pre" fixture on a no-date endpoint cannot poison the upcoming window;
 * the no-date endpoints still provide clock-drift immunity if dated calls fail.
 */
export async function fetchEspnCurrentScoreboards(now: Date = new Date()): Promise<EspnScoreboardSnapshot> {
  const endpoints = buildEspnScoreboardEndpoints(now);
  const dateKeys = [yangonEspnDate(now, 0), yangonEspnDate(now, 1)];
  const byKey = new Map<string, EspnEvent>();
  const datedAnchors: number[] = [];
  const noDateAnchors: number[] = [];
  const sources: string[] = [];
  const errors: string[] = [];

  await mapWithConcurrency(endpoints, 12, async (endpoint) => {
    const label = endpoint.dateKey ? `${endpoint.slug}@${endpoint.dateKey}` : endpoint.slug;
    const result = await fetchJsonWithRetry(endpoint.url, {
      headers: { Accept: 'application/json' },
    });
    if (!result.ok || result.data == null) {
      errors.push(`${label}: HTTP ${result.status ?? 'network'}`);
      return;
    }
    const parsed = parseEspnScoreboard(result.data, endpoint.leagueName);
    const anchor = anchorFromEspnPayload(result.data, parsed);
    if (anchor) {
      if (endpoint.dateKey) datedAnchors.push(anchor.getTime());
      else noDateAnchors.push(anchor.getTime());
    }
    for (const event of parsed) {
      const key = `${event.homeTeam}|${event.awayTeam}|${event.kickoff ?? ''}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, event);
        continue;
      }
      const quality = (value: EspnEvent) =>
        (value.league && value.league !== 'ESPN Soccer' ? 2 : 0) +
        (value.odds.length > 0 ? 2 : 0) +
        ((value.status ?? '').toLowerCase() === 'pre' ? 1 : 0);
      if (quality(event) > quality(existing)) byKey.set(key, event);
    }
    sources.push(label);
  });

  const anchors = datedAnchors.length ? datedAnchors : noDateAnchors;
  return {
    events: [...byKey.values()],
    anchor: anchors.length ? new Date(Math.min(...anchors)) : null,
    sources,
    errors,
    dateKeys,
  };
}

function resolveEspnLeague(event: any, competition: any): string {
  const explicit = String(competition?.league?.name ?? event?.league?.name ?? '').trim();
  if (explicit && explicit.toLowerCase() !== 'espn soccer') return explicit;
  const derived = leagueFromEspnEvent(event);
  if (derived !== 'ESPN Soccer') return derived;
  return String(competition?.notes?.[0]?.headline ?? '').trim() || 'ESPN Soccer';
}

export function parseEspnScoreboard(data: any, leagueOverride?: string): EspnEvent[] {
  const events = Array.isArray(data?.events) ? data.events : [];
  const result: EspnEvent[] = [];

  for (const event of events) {
    const competition = Array.isArray(event?.competitions)
      ? event.competitions[0]
      : event?.competition;
    const competitors = Array.isArray(competition?.competitors)
      ? competition.competitors
      : Array.isArray(event?.competitors)
        ? event.competitors
        : [];
    const home = competitors.find((item: any) => item?.homeAway === 'home') ?? competitors[0];
    const away = competitors.find((item: any) => item?.homeAway === 'away') ?? competitors[1];
    if (!home || !away) continue;

    const homeTeam = espnTeamName(home);
    const awayTeam = espnTeamName(away);
    if (!homeTeam || !awayTeam) continue;

    const odds = (Array.isArray(competition?.odds) ? competition.odds : [])
      .map(parseBookmakerOdds)
      .filter((item: BookmakerOdds | null): item is BookmakerOdds => item !== null);

    result.push({
      homeTeam,
      awayTeam,
      league: leagueOverride ?? resolveEspnLeague(event, competition),
      kickoff: typeof event?.date === 'string' ? event.date : typeof competition?.date === 'string' ? competition.date : null,
      odds,
      status: String(competition?.status?.type?.state ?? event?.status?.type?.state ?? competition?.status?.type?.name ?? event?.status?.type?.name ?? ''),
      completed: Boolean(competition?.status?.type?.completed ?? event?.status?.type?.completed ?? false),
    });
  }

  return result;
}

function matchEspnEvent(
  events: EspnEvent[],
  homeTeam: string,
  awayTeam: string,
  kickoff: string | null
): EspnEvent | null {
  let best: { event: EspnEvent; score: number } | null = null;
  const kickoffMs = kickoff ? new Date(kickoff).getTime() : NaN;

  for (const event of events) {
    const direct =
      (teamNameSimilarity(homeTeam, event.homeTeam) + teamNameSimilarity(awayTeam, event.awayTeam)) / 2;
    const swapped =
      (teamNameSimilarity(homeTeam, event.awayTeam) + teamNameSimilarity(awayTeam, event.homeTeam)) / 2;
    const score = Math.max(direct, swapped);
    if (score < 0.62) continue;

    if (Number.isFinite(kickoffMs) && event.kickoff) {
      const eventMs = new Date(event.kickoff).getTime();
      if (Number.isFinite(eventMs) && Math.abs(eventMs - kickoffMs) > 48 * 60 * 60 * 1000) continue;
    }

    if (!best || score > best.score) best = { event, score };
  }

  return best?.event ?? null;
}

async function fetchEspnEvents(kickoff: string | null, now: Date): Promise<EspnEvent[]> {
  const dates = espnDateRange(kickoff, now);
  const url = `${env.football.espnApiBase}?dates=${dates}&limit=1000`;
  const result = await fetchJsonWithRetry(url, { headers: { Accept: 'application/json' } });
  if (!result.ok || result.data == null) {
    throw new Error(`ESPN scoreboard request failed (${result.status ?? 'network'})`);
  }
  return parseEspnScoreboard(result.data);
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function fetchWebConsensusSnippet(homeTeam: string, awayTeam: string): Promise<string | null> {
  const query = `${homeTeam} ${awayTeam} football prediction betting odds consensus`;
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetch(url, {
    headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 (compatible; FootballTipsBot/1.0)' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return null;

  const html = await response.text();
  const snippets = [...html.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)]
    .map((match) => stripHtml(match[1] ?? ''))
    .filter(Boolean)
    .slice(0, 3);
  if (!snippets.length) {
    snippets.push(
      ...[...html.matchAll(/class="result__a"[^>]*>([\s\S]*?)<\/a>/gi)]
        .map((match) => stripHtml(match[1] ?? ''))
        .filter(Boolean)
        .slice(0, 2)
    );
  }
  return snippets.join(' ').slice(0, 500) || null;
}

function average(values: number[]): number | null {
  const valid = values.filter((value) => Number.isFinite(value));
  if (!valid.length) return null;
  return valid.reduce((sum, value) => sum + value, 0) / valid.length;
}

function buildConsensus(
  homeTeam: string,
  awayTeam: string,
  league: string,
  kickoff: string | null,
  bookmakers: BookmakerOdds[],
  form: MatchFormContext | null,
  webSnippet: string | null,
  notes: string[]
): MarketConsensus {
  const impliedRows = bookmakers
    .map((book) => deVigProbabilities(book.home, book.draw, book.away))
    .filter((row): row is { home: number; draw: number; away: number } => row !== null);

  const home = average(impliedRows.map((row) => row.home)) ?? 0;
  const draw = average(impliedRows.map((row) => row.draw)) ?? 0;
  const away = average(impliedRows.map((row) => row.away)) ?? 0;

  const overRows = bookmakers.map((book) => decimalToImpliedProbability(book.over)).filter((p) => p > 0);
  const underRows = bookmakers.map((book) => decimalToImpliedProbability(book.under)).filter((p) => p > 0);
  const totalDenominator = overRows.length + underRows.length;
  const over = totalDenominator > 0 ? overRows.reduce((a, b) => a + b, 0) / totalDenominator : null;
  const under = totalDenominator > 0 ? 1 - (over ?? 0) : null;

  const totalLine = average(bookmakers.map((book) => book.totalLine ?? NaN));
  const handicapLine = average(bookmakers.map((book) => book.handicapLine ?? NaN));
  const handicapSideCounts = bookmakers.reduce<Record<string, number>>((counts, book) => {
    if (book.handicapSide) counts[book.handicapSide] = (counts[book.handicapSide] ?? 0) + 1;
    return counts;
  }, {});
  const handicapSide: LineSide =
    (handicapSideCounts.HOME ?? 0) >= (handicapSideCounts.AWAY ?? 0) && (handicapSideCounts.HOME ?? 0) > 0
      ? 'HOME'
      : (handicapSideCounts.AWAY ?? 0) > 0
        ? 'AWAY'
        : null;

  const sources: string[] = [];
  if (bookmakers.length) sources.push(`ESPN scoreboard odds (${[...new Set(bookmakers.map((b) => b.provider))].join(', ')})`);
  if (form?.source) sources.push(...form.source.split(' + ').map((source) => source.trim()).filter(Boolean));
  if (webSnippet) sources.push('DuckDuckGo web consensus');

  return {
    homeTeam,
    awayTeam,
    league,
    kickoff,
    odds: {
      home: average(bookmakers.map((book) => book.home ?? NaN)),
      draw: average(bookmakers.map((book) => book.draw ?? NaN)),
      away: average(bookmakers.map((book) => book.away ?? NaN)),
      over: average(bookmakers.map((book) => book.over ?? NaN)),
      under: average(bookmakers.map((book) => book.under ?? NaN)),
      totalLine,
      handicapLine,
      handicapSide,
    },
    implied: {
      home,
      draw,
      away,
      over,
      under,
      totalLine,
      handicapLine,
      handicapSide,
    },
    bookmakers: [...new Set(bookmakers.map((book) => book.provider))],
    form,
    webSnippet,
    sources: [...new Set(sources)],
    notes: notes.length ? notes.join('; ').slice(0, 300) : null,
  };
}

export async function resolveMarketConsensus(options: {
  homeTeam: string;
  awayTeam: string;
  league?: string;
  kickoff?: string | null;
  form?: MatchFormContext | null;
  now?: Date;
}): Promise<MarketConsensus | null> {
  const now = options.now ?? new Date();
  const kickoff = options.kickoff ?? null;
  const cacheKey = [
    normalizeTeamKey(options.homeTeam),
    normalizeTeamKey(options.awayTeam),
    kickoff ? new Date(kickoff).toISOString().slice(0, 10) : 'unknown',
  ].join('|');
  const cached = cache.get(cacheKey);
  if (cached && now.getTime() - cached.at < CACHE_TTL_MS) return cached.value;

  const notes: string[] = [];
  const formPromise =
    options.form !== undefined
      ? Promise.resolve(options.form)
      : getMatchFormContext(options.homeTeam, options.awayTeam, now).catch(() => null);

  let events: EspnEvent[] = [];
  try {
    events = await fetchEspnEvents(kickoff, now);
  } catch (err) {
    notes.push(`ESPN scoreboard unavailable: ${(err as Error).message}`);
  }

  const event = matchEspnEvent(events, options.homeTeam, options.awayTeam, kickoff);
  if (event) notes.push(`Matched ESPN fixture ${event.homeTeam} vs ${event.awayTeam}${event.odds.length ? '' : ' (no odds listed)'}.`);
  else notes.push('Fixture not found on ESPN scoreboard for the requested date window.');

  const webSnippet = event ? null : await fetchWebConsensusSnippet(options.homeTeam, options.awayTeam).catch(() => null);
  if (webSnippet) notes.push('Used public web consensus snippets as supplementary context.');

  const form = await formPromise;
  const bookmakers = event?.odds ?? [];
  const hasSignal = bookmakers.length > 0 || Boolean(webSnippet) || Boolean(form?.home?.played || form?.away?.played);

  const value = hasSignal
    ? buildConsensus(
        options.homeTeam,
        options.awayTeam,
        options.league ?? event?.league ?? 'Football',
        event?.kickoff ?? kickoff,
        bookmakers,
        form,
        webSnippet,
        notes
      )
    : null;

  cache.set(cacheKey, { at: now.getTime(), value });
  return value;
}

function normalizeTeamKey(team: string): string {
  return team.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

export function formatConsensusForPrompt(consensus: MarketConsensus | null): string | null {
  if (!consensus) return null;
  const { implied } = consensus;
  const pct = (value: number | null) => (value == null ? 'n/a' : `${Math.round(value * 100)}%`);
  const lines = [
    `1X2 de-vig probabilities: HOME ${pct(implied.home)}, DRAW ${pct(implied.draw)}, AWAY ${pct(implied.away)}`,
    `Asian handicap implied: ${implied.handicapSide ?? 'level'} ${implied.handicapLine ?? 0}`,
    `Over/Under ${implied.totalLine ?? 'n/a'} implied: OVER ${pct(implied.over)}, UNDER ${pct(implied.under)}`,
    `Bookmakers: ${consensus.bookmakers.join(', ') || 'none'}`,
    `Sources: ${consensus.sources.join(' + ') || 'none'}`,
  ];

  const form = [
    formatTeamForm(consensus.form?.home),
    formatTeamForm(consensus.form?.away),
  ].filter(Boolean);
  if (form.length) lines.push(`International team form: ${form.join(' | ')}`);
  if (consensus.webSnippet) lines.push(`Web consensus snippets: ${consensus.webSnippet}`);

  return lines.join('\n');
}

function formatTeamForm(summary: TeamFormSummary | undefined): string | null {
  if (!summary?.played) return null;
  return `${summary.team}: last 5 [${summary.lastResults.join(',')}], GF ${summary.goalsFor} (avg ${summary.avgScored}), GA ${summary.goalsAgainst} (avg ${summary.avgConceded}), W${summary.wins}-D${summary.draws}-L${summary.losses}${summary.leagueStanding ? `, ${summary.leagueStanding}` : ''}`;
}
