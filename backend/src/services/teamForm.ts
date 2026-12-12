import { env } from '../config/env';
import { fetchFinishedFixturesDetailed } from './autoSettlement';
import { teamNameSimilarity } from '../utils/teamMatch';

export interface TeamFormSummary {
  team: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
  avgScored: number;
  avgConceded: number;
  lastResults: string[]; // W/D/L newest first
}

export interface MatchFormContext {
  home?: TeamFormSummary;
  away?: TeamFormSummary;
  source: string;
}

function empty(team: string): TeamFormSummary {
  return { team, played: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0, avgScored: 0, avgConceded: 0, lastResults: [] };
}

function toSummary(team: string, rows: { gf: number; ga: number }[]): TeamFormSummary {
  const s = empty(team);
  for (const r of rows) {
    s.played += 1;
    s.goalsFor += r.gf;
    s.goalsAgainst += r.ga;
    if (r.gf > r.ga) { s.wins += 1; s.lastResults.push('W'); }
    else if (r.gf < r.ga) { s.losses += 1; s.lastResults.push('L'); }
    else { s.draws += 1; s.lastResults.push('D'); }
  }
  s.avgScored = s.played ? +(s.goalsFor / s.played).toFixed(2) : 0;
  s.avgConceded = s.played ? +(s.goalsAgainst / s.played).toFixed(2) : 0;
  return s;
}

function formatSummary(s?: TeamFormSummary): string | null {
  if (!s || s.played === 0) return null;
  return `${s.team}: last ${s.played} [${s.lastResults.join(',')}], GF ${s.goalsFor} (avg ${s.avgScored}), GA ${s.goalsAgainst} (avg ${s.avgConceded}), W${s.wins}-D${s.draws}-L${s.losses}`;
}

export function formatMatchFormContext(ctx: MatchFormContext | null | undefined): string | null {
  if (!ctx) return null;
  const lines = [formatSummary(ctx.home), formatSummary(ctx.away)].filter(Boolean);
  if (!lines.length) return null;
  return `Live recent form (${ctx.source}): ${lines.join(' | ')}`;
}

/**
 * Fetch recent finished fixtures from football-data.org + ESPN and compute
 * lightweight last-5 form for the given teams. Fails soft (returns null).
 */
export async function getMatchFormContext(
  homeTeam: string,
  awayTeam: string,
  now: Date = new Date()
): Promise<MatchFormContext | null> {
  try {
    const lookbackDays = Math.max(30, env.football.finishedLookbackDays);
    const { fixtures, providers } = await fetchFinishedFixturesDetailed(now, lookbackDays);
    if (!fixtures.length) return null;

    const homeRows: { date: number; gf: number; ga: number }[] = [];
    const awayRows: { date: number; gf: number; ga: number }[] = [];

    for (const f of fixtures) {
      const hs = teamNameSimilarity(homeTeam, f.homeTeam);
      const hs2 = teamNameSimilarity(homeTeam, f.awayTeam);
      const as = teamNameSimilarity(awayTeam, f.awayTeam);
      const as2 = teamNameSimilarity(awayTeam, f.homeTeam);
      const t = f.kickoff.getTime();

      if (hs >= 0.72) homeRows.push({ date: t, gf: f.homeScore, ga: f.awayScore });
      else if (hs2 >= 0.72) homeRows.push({ date: t, gf: f.awayScore, ga: f.homeScore });

      if (as >= 0.72) awayRows.push({ date: t, gf: f.awayScore, ga: f.homeScore });
      else if (as2 >= 0.72) awayRows.push({ date: t, gf: f.homeScore, ga: f.awayScore });
    }

    const pick5 = (rows: { date: number; gf: number; ga: number }[]) =>
      rows.sort((a, b) => b.date - a.date).slice(0, 5).map(({ gf, ga }) => ({ gf, ga }));

    const home = toSummary(homeTeam, pick5(homeRows));
    const away = toSummary(awayTeam, pick5(awayRows));
    if (home.played === 0 && away.played === 0) return null;

    return { home, away, source: providers.join(' + ') || 'football-data/ESPN' };
  } catch (err) {
    console.warn('[teamForm] failed:', (err as Error).message);
    return null;
  }
}
