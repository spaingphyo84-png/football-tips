import { adminToken, app, createPrediction, request } from './helpers';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  } as unknown as Response;
}

describe('automatic result sync and settlement', () => {
  it('matches fuzzy team names and settles Myanmar handicap from football-data.org', async () => {
    const admin = await adminToken();
    const stamp = Date.now();
    const league = `Auto Sync League ${stamp}`;
    const homeTeam = `Auto Sync Home ${stamp}`;
    const awayTeam = `Auto Sync Away ${stamp}`;
    const kickoff = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();

    const prediction = await createPrediction(admin, {
      league,
      homeTeam,
      awayTeam,
      kickoff,
      tipType: 'ASIAN_HANDICAP',
      bodyOddsRaw: '1 -50',
      bodySelection: 'HOME',
      isFree: true,
    });

    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes('api.football-data.org')) {
        return jsonResponse({
          matches: [
            {
              id: `fd-${stamp}`,
              utcDate: kickoff,
              status: 'FINISHED',
              competition: { name: league },
              homeTeam: { name: `${homeTeam} FC` },
              awayTeam: { name: `${awayTeam} SC` },
              score: { fullTime: { home: 2, away: 1 } },
            },
          ],
        });
      }
      if (target.includes('site.api.espn.com')) return jsonResponse({ events: [] });
      throw new Error(`unexpected fetch: ${target}`);
    }) as unknown as typeof fetch;

    const res = await request(app)
      .post('/api/matches/auto-sync')
      .set('Authorization', `Bearer ${admin}`);
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('football-data.org');
    expect(res.body.usedFallback).toBe(false);
    expect(res.body.matches.some((match: any) => match.matchId === prediction.matchId)).toBe(true);

    const after = await request(app)
      .get(`/api/predictions/${prediction.id}`)
      .set('Authorization', `Bearer ${admin}`);
    expect(after.body.prediction.resultStatus).toBe('HALF_LOSS');
    expect(after.body.prediction.profitUnits).toBe(-0.5);
    expect(after.body.prediction.settledAt).toBeTruthy();

    const matches = await request(app)
      .get('/api/matches')
      .set('Authorization', `Bearer ${admin}`);
    const settledMatch = matches.body.matches.find((match: any) => match.id === prediction.matchId);
    expect(settledMatch.status).toBe('FINISHED');
    expect(settledMatch.finalScore).toBe('2 - 1');

    const history = await request(app).get('/api/predictions/history');
    const historyRow = history.body.predictions.find((item: any) => item.id === prediction.id);
    expect(historyRow).toBeTruthy();
    expect(historyRow.resultStatus).toBe('HALF_LOSS');
    expect(historyRow.settledAt).toBeTruthy();
  });

  it('falls back to the free ESPN scoreboard for minor leagues', async () => {
    const admin = await adminToken();
    const stamp = Date.now();
    const league = `ESPN League ${stamp}`;
    const homeTeam = `Espn Home ${stamp}`;
    const awayTeam = `Espn Away ${stamp}`;
    const kickoff = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();

    const prediction = await createPrediction(admin, {
      league,
      homeTeam,
      awayTeam,
      kickoff,
      tipType: 'HOME_WIN',
      isFree: true,
    });

    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes('api.football-data.org')) {
        return jsonResponse({ message: 'provider down' }, 503);
      }
      if (target.includes('site.api.espn.com')) {
        return jsonResponse({
          events: [
            {
              id: `espn-${stamp}`,
              date: kickoff,
              status: { type: { completed: true, state: 'post', name: 'STATUS_FULL_TIME' } },
              competitions: [
                {
                  league: { name: league },
                  competitors: [
                    {
                      homeAway: 'home',
                      score: '3',
                      team: { displayName: `${homeTeam} FC` },
                    },
                    {
                      homeAway: 'away',
                      score: '1',
                      team: { displayName: `${awayTeam} SC` },
                    },
                  ],
                  status: { type: { completed: true, state: 'post', name: 'STATUS_FULL_TIME' } },
                },
              ],
            },
          ],
        });
      }
      throw new Error(`unexpected fetch: ${target}`);
    }) as unknown as typeof fetch;

    const res = await request(app)
      .post('/api/matches/auto-sync')
      .set('Authorization', `Bearer ${admin}`);
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('ESPN');
    expect(res.body.usedFallback).toBe(true);

    const after = await request(app)
      .get(`/api/predictions/${prediction.id}`)
      .set('Authorization', `Bearer ${admin}`);
    expect(after.body.prediction.resultStatus).toBe('WIN');
    expect(after.body.prediction.profitUnits).toBe(1);
    expect(after.body.prediction.settledAt).toBeTruthy();
  });

  it('does not settle predictions until 115 minutes after kickoff', async () => {
    const admin = await adminToken();
    const stamp = Date.now();
    const kickoff = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    const prediction = await createPrediction(admin, {
      league: `Too Early League ${stamp}`,
      homeTeam: `Too Early Home ${stamp}`,
      awayTeam: `Too Early Away ${stamp}`,
      kickoff,
      tipType: 'HOME_WIN',
      isFree: true,
    });

    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes('site.api.espn.com')) return jsonResponse({ events: [] });
      return jsonResponse({ matches: [] });
    }) as unknown as typeof fetch;

    const res = await request(app)
      .post('/api/matches/auto-sync')
      .set('Authorization', `Bearer ${admin}`);
    expect(res.status).toBe(200);

    const after = await request(app)
      .get(`/api/predictions/${prediction.id}`)
      .set('Authorization', `Bearer ${admin}`);
    expect(after.body.prediction.resultStatus).toBe('PENDING');
    expect(after.body.prediction.settledAt).toBeNull();
  });
});
