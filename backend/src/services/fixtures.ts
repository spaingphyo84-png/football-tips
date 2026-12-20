import { env } from '../config/env';
import { fetchJsonWithRetry } from '../utils/http';

export interface Fixture {
  externalId?: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
}

export interface FixturesResult {
  fixtures: Fixture[];
  provider: string;
  usedFallback: boolean;
  notes?: string;
}

function requiredApiKey(): string {
  const key = env.football.apiKey.trim();
  if (!key) throw new Error('FOOTBALL_DATA_API_KEY is not configured.');
  return key;
}

function normalizeMatches(data: any, now: Date): Fixture[] {
  const matches = Array.isArray(data?.matches) ? data.matches : [];
  return matches
    .filter((match: any) => {
      const kickoff = match?.utcDate ? new Date(match.utcDate) : null;
      return (
        match?.homeTeam?.name &&
        match?.awayTeam?.name &&
        kickoff &&
        !Number.isNaN(kickoff.getTime()) &&
        kickoff.getTime() > now.getTime() &&
        (match.status === 'SCHEDULED' || match.status === 'TIMED')
      );
    })
    .map((match: any) => ({
      externalId: String(match.id),
      league: String(match?.competition?.name ?? 'Football'),
      homeTeam: String(match.homeTeam.name),
      awayTeam: String(match.awayTeam.name),
      kickoff: new Date(match.utcDate).toISOString(),
    }))
    .sort((a: Fixture, b: Fixture) => a.kickoff.localeCompare(b.kickoff));
}

/**
 * Fetch real upcoming fixtures from football-data.org v4 for today and tomorrow.
 * No mock/sample fallback.
 */
export async function fetchTodayFixtures(now: Date = new Date()): Promise<FixturesResult> {
  const apiKey = requiredApiKey();
  const today = new Date(now);
  const tomorrow = new Date(now);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const dateFrom = today.toISOString().slice(0, 10);
  const dateTo = tomorrow.toISOString().slice(0, 10);
  const url = `${env.football.apiBase}/matches?dateFrom=${dateFrom}&dateTo=${dateTo}`;

  const result = await fetchJsonWithRetry(url, { headers: { 'X-Auth-Token': apiKey } });
  if (!result.ok || result.data == null) {
    const detail = (result.error ?? result.text) || 'unknown error';
    throw new Error(`football-data.org request failed (${result.status ?? 'network'}): ${detail}`);
  }

  const fixtures = normalizeMatches(result.data, now);
  return {
    fixtures,
    provider: 'football-data.org',
    usedFallback: false,
    notes: fixtures.length
      ? `Live fixtures for ${dateFrom} to ${dateTo}.`
      : `No upcoming fixtures found for ${dateFrom} to ${dateTo}.`,
  };
}

/**
 * Fetch football-data.org's current/upcoming fixtures with NO date filter.
 * The API returns today's and next upcoming matches automatically, so this is
 * immune to local/server clock drift.
 */
export async function fetchCurrentFixtures(): Promise<FixturesResult> {
  const apiKey = requiredApiKey();
  const url = `${env.football.apiBase}/matches`;
  const result = await fetchJsonWithRetry(url, { headers: { 'X-Auth-Token': apiKey } });
  if (!result.ok || result.data == null) {
    const detail = (result.error ?? result.text) || 'unknown error';
    throw new Error(`football-data.org request failed (${result.status ?? 'network'}): ${detail}`);
  }

  // `now` is intentionally not used for filtering; keep only scheduled/timed
  // matches and let the caller apply a clock-independent 36h window.
  const fixtures = normalizeMatches(result.data, new Date(0));
  return {
    fixtures,
    provider: 'football-data.org',
    usedFallback: false,
    notes: fixtures.length
      ? `Current football-data.org slate (no date filter).`
      : `No upcoming fixtures returned by football-data.org.`,
  };
}
