import { prisma } from '../lib/prisma';
import { env } from '../config/env';
import { fetchJsonWithRetry } from '../utils/http';
import { parseEspnScoreboard, yangonEspnDate, type EspnEvent } from './marketConsensus';
import { teamNameSimilarity } from '../utils/teamMatch';

const OVERALL_BUDGET_MS = 3800;
const REQUEST_TIMEOUT_MS = 3200;
const MAX_DATES_PER_REQUEST = 10;
const CACHE_TTL_MS = 15 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 30 * 60 * 1000;

interface EnrichablePrediction {
  id: string;
  intlHomeOdds?: number | null;
  intlDrawOdds?: number | null;
  intlAwayOdds?: number | null;
  intlOddsSource?: string | null;
  htHomeScore?: number | null;
  htAwayScore?: number | null;
  match?: {
    homeTeam: string;
    awayTeam: string;
    kickoff: Date | string;
  } | null;
}

interface RawMatchEvent {
  parsed: EspnEvent;
  htHome: number | null;
  htAway: number | null;
}

const dateCache = new Map<string, { at: number; events: RawMatchEvent[] | null }>();
const negativeMatchCache = new Map<string, number>();

function scoreNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  if (value && typeof value === 'object') {
    const node = value as { value?: unknown; displayValue?: unknown };
    return scoreNumber(node.value) ?? scoreNumber(node.displayValue);
  }
  return null;
}

function halfTimeGoals(competitor: any): number | null {
  const linescores = Array.isArray(competitor?.linescores) ? competitor.linescores : [];
  if (!linescores.length) return null;
  const firstHalf =
    linescores.find((entry: any) => Number(entry?.period) === 1) ??
    (linescores.length >= 2 ? linescores[0] : null);
  if (!firstHalf) return null;
  return scoreNumber(firstHalf);
}

function extractRawEvents(data: any): RawMatchEvent[] {
  const parsed = parseEspnScoreboard(data);
  const rawEvents = Array.isArray(data?.events) ? data.events : [];
  const byKey = new Map<string, { htHome: number | null; htAway: number | null }>();

  for (const event of rawEvents) {
    const competition = Array.isArray(event?.competitions) ? event.competitions[0] : event?.competition;
    const competitors = Array.isArray(competition?.competitors)
      ? competition.competitors
      : Array.isArray(event?.competitors)
        ? event.competitors
        : [];
    const home = competitors.find((item: any) => item?.homeAway === 'home') ?? competitors[0];
    const away = competitors.find((item: any) => item?.homeAway === 'away') ?? competitors[1];
    if (!home || !away) continue;
    const teamName = (competitor: any) => {
      const team = competitor?.team ?? {};
      return String(team.displayName ?? team.name ?? team.shortDisplayName ?? team.abbreviation ?? '');
    };
    const homeName = teamName(home);
    const awayName = teamName(away);
    if (!homeName || !awayName) continue;
    const kickoffRaw =
      typeof event?.date === 'string'
        ? event.date
        : typeof competition?.date === 'string'
          ? competition.date
          : '';
    byKey.set(`${homeName}|${awayName}|${kickoffRaw}`, {
      htHome: halfTimeGoals(home),
      htAway: halfTimeGoals(away),
    });
  }

  return parsed.map((item) => {
    const key = `${item.homeTeam}|${item.awayTeam}|${item.kickoff ?? ''}`;
    const ht = byKey.get(key);
    return { parsed: item, htHome: ht?.htHome ?? null, htAway: ht?.htAway ?? null };
  });
}

async function fetchDateEvents(dateKey: string): Promise<RawMatchEvent[] | null> {
  const cached = dateCache.get(dateKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    if (cached.events !== null || Date.now() - cached.at < NEGATIVE_CACHE_TTL_MS) return cached.events;
  }

  const url = `${env.football.espnApiBase}?dates=${dateKey}&limit=1000`;
  const result = await fetchJsonWithRetry(
    url,
    { headers: { Accept: 'application/json' } },
    { timeoutMs: REQUEST_TIMEOUT_MS, maxRetries: 0 }
  );
  const events = result.ok && result.data != null ? extractRawEvents(result.data) : null;
  dateCache.set(dateKey, { at: Date.now(), events });
  return events;
}

function dateKeysForKickoff(kickoff: Date | string): string[] {
  const date = new Date(kickoff);
  if (Number.isNaN(date.getTime())) return [];
  const utcKey = date.toISOString().slice(0, 10).replace(/-/g, '');
  const mmtKey = yangonEspnDate(date, 0);
  return utcKey === mmtKey ? [utcKey] : [utcKey, mmtKey];
}

function bestBookmakerOdds(event: EspnEvent): { home: number; draw: number; away: number } | null {
  const candidates = event.odds
    .filter((row) => row.home != null && row.draw != null && row.away != null && row.home > 1 && row.draw > 1 && row.away > 1)
    .map((row) => ({ home: Number(row.home), draw: Number(row.draw), away: Number(row.away) }));
  if (!candidates.length) return null;
  const avg = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
  const round2 = (v: number) => Math.round(v * 100) / 100;
  return {
    home: round2(avg(candidates.map((c) => c.home))),
    draw: round2(avg(candidates.map((c) => c.draw))),
    away: round2(avg(candidates.map((c) => c.away))),
  };
}

function findMatchingEvent(
  events: RawMatchEvent[],
  match: { homeTeam: string; awayTeam: string; kickoff: Date | string }
): RawMatchEvent | null {
  const kickoffMs = new Date(match.kickoff).getTime();
  let best: { item: RawMatchEvent; score: number } | null = null;

  for (const item of events) {
    const direct =
      (teamNameSimilarity(match.homeTeam, item.parsed.homeTeam) +
        teamNameSimilarity(match.awayTeam, item.parsed.awayTeam)) /
      2;
    if (direct < 0.62) continue;

    if (Number.isFinite(kickoffMs) && item.parsed.kickoff) {
      const eventMs = new Date(item.parsed.kickoff).getTime();
      if (Number.isFinite(eventMs) && Math.abs(eventMs - kickoffMs) > 36 * 60 * 60 * 1000) continue;
    }
    if (!best || direct > best.score) best = { item, score: direct };
  }
  return best?.item ?? null;
}

/**
 * Best-effort backfill of bookmaker 1X2 closing odds and half-time scores from
 * ESPN for settled history rows that do not have them yet. Strictly bounded in
 * time and disabled during tests / SQLite so local and CI runs never hit ESPN.
 */
export async function enrichHistoryMarketData(predictions: EnrichablePrediction[]): Promise<void> {
  if (env.nodeEnv === 'test' || String(process.env.DATABASE_URL ?? env.databaseUrl).startsWith('file:')) {
    return;
  }

  const pending = predictions.filter((prediction) => {
    if (!prediction.match) return false;
    const needsOdds =
      prediction.intlHomeOdds == null || prediction.intlDrawOdds == null || prediction.intlAwayOdds == null;
    const needsHt = prediction.htHomeScore == null || prediction.htAwayScore == null;
    if (!needsOdds && !needsHt) return false;
    const cachedAt = negativeMatchCache.get(prediction.id);
    return !(cachedAt && Date.now() - cachedAt < NEGATIVE_CACHE_TTL_MS);
  });
  if (!pending.length) return;

  const work = (async () => {
    const dateMap = new Map<string, string[]>();
    for (const prediction of pending) {
      const dateKeys = dateKeysForKickoff(prediction.match!.kickoff);
      for (const key of dateKeys) {
        const list = dateMap.get(key) ?? [];
        list.push(prediction.id);
        dateMap.set(key, list);
      }
    }

    const datesToFetch = [...dateMap.keys()].slice(0, MAX_DATES_PER_REQUEST);

    const fetchedByDate = new Map<string, RawMatchEvent[]>();
    let cursor = 0;
    const workers = Array.from({ length: Math.min(5, datesToFetch.length) }, async () => {
      while (cursor < datesToFetch.length) {
        const dateKey = datesToFetch[cursor];
        cursor += 1;
        const events = await fetchDateEvents(dateKey);
        if (events) fetchedByDate.set(dateKey, events);
      }
    });
    await Promise.all(workers);

    const allEvents: RawMatchEvent[] = [];
    const seen = new Set<string>();
    for (const events of fetchedByDate.values()) {
      for (const event of events) {
        const key = `${event.parsed.homeTeam}|${event.parsed.awayTeam}|${event.parsed.kickoff}`;
        if (seen.has(key)) continue;
        seen.add(key);
        allEvents.push(event);
      }
    }

    const updates: Promise<unknown>[] = [];
    for (const prediction of pending) {
      const match = prediction.match!;
      const found = findMatchingEvent(allEvents, match);
      if (!found) {
        negativeMatchCache.set(prediction.id, Date.now());
        continue;
      }

      const data: Record<string, unknown> = {};
      const needsOdds =
        prediction.intlHomeOdds == null || prediction.intlDrawOdds == null || prediction.intlAwayOdds == null;
      if (needsOdds) {
        const odds = bestBookmakerOdds(found.parsed);
        if (odds) {
          data.intlHomeOdds = odds.home;
          data.intlDrawOdds = odds.draw;
          data.intlAwayOdds = odds.away;
          data.intlOddsSource = 'bookmaker';
          prediction.intlHomeOdds = odds.home;
          prediction.intlDrawOdds = odds.draw;
          prediction.intlAwayOdds = odds.away;
          prediction.intlOddsSource = 'bookmaker';
        }
      }

      if ((prediction.htHomeScore == null || prediction.htAwayScore == null) && found.htHome != null && found.htAway != null) {
        data.htHomeScore = found.htHome;
        data.htAwayScore = found.htAway;
        prediction.htHomeScore = found.htHome;
        prediction.htAwayScore = found.htAway;
      }

      if (Object.keys(data).length > 0) {
        updates.push(
          prisma.prediction.update({ where: { id: prediction.id }, data }).catch(() => null)
        );
      } else {
        negativeMatchCache.set(prediction.id, Date.now());
      }
    }

    if (updates.length) await Promise.allSettled(updates);
  })();

  await Promise.race([
    work.catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, OVERALL_BUDGET_MS)),
  ]);
}
