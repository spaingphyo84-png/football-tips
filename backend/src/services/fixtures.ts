import { env } from '../config/env';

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

  const response = await fetch(url, {
    headers: { 'X-Auth-Token': apiKey },
    signal: AbortSignal.timeout(20000),
  });

  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // fall through to a clear error below
  }

  if (!response.ok) {
    const detail = (data && (data.message || data.error)) || text.slice(0, 200) || `HTTP ${response.status}`;
    throw new Error(`football-data.org request failed (${response.status}): ${detail}`);
  }

  const fixtures = normalizeMatches(data, now);
  return {
    fixtures,
    provider: 'football-data.org',
    usedFallback: false,
    notes: fixtures.length
      ? `Live fixtures for ${dateFrom} to ${dateTo}.`
      : `No upcoming fixtures found for ${dateFrom} to ${dateTo}.`,
  };
}
