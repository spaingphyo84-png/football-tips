import { bettingCycleStart } from '../src/utils/bettingDay';
import { adminToken, app, createPrediction, request } from './helpers';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

describe('12:00 PM MMT daily cycle & auto-archive', () => {
  it('archives previous-cycle matches but keeps settled rows in the track record', async () => {
    const admin = await adminToken();
    const stamp = Date.now();
    const cycleStart = bettingCycleStart();
    const oldKickoff = new Date(cycleStart.getTime() - 6 * 60 * 60 * 1000).toISOString();
    const currentKickoff = new Date(cycleStart.getTime() + 2 * 60 * 60 * 1000).toISOString();

    const oldPrediction = await createPrediction(admin, {
      league: `Archive Old ${stamp}`,
      homeTeam: `Old Home ${stamp}`,
      awayTeam: `Old Away ${stamp}`,
      kickoff: oldKickoff,
      isFree: true,
    });
    const currentPrediction = await createPrediction(admin, {
      league: `Archive Current ${stamp}`,
      homeTeam: `Current Home ${stamp}`,
      awayTeam: `Current Away ${stamp}`,
      kickoff: currentKickoff,
      isFree: true,
    });

    // Settle the old match first so it should remain in the public history.
    await request(app)
      .patch(`/api/matches/${oldPrediction.matchId}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 1, awayScore: 0 });

    const archive = await request(app)
      .post('/api/matches/archive')
      .set('Authorization', `Bearer ${admin}`);
    expect(archive.status).toBe(200);
    expect(archive.body.archived).toBeGreaterThanOrEqual(1);
    expect(archive.body.bettingDay).toContain('12:00 MMT');

    const publicFeed = await request(app).get('/api/predictions');
    const publicIds = publicFeed.body.predictions.map((p: any) => p.id);
    expect(publicIds).not.toContain(oldPrediction.id);
    expect(publicIds).toContain(currentPrediction.id);

    const adminFeed = await request(app)
      .get('/api/predictions?includeArchived=true')
      .set('Authorization', `Bearer ${admin}`);
    expect(adminFeed.body.predictions.map((p: any) => p.id)).toContain(oldPrediction.id);

    const history = await request(app).get('/api/predictions/history');
    expect(history.body.predictions.map((p: any) => p.id)).toContain(oldPrediction.id);
  });

  it('forbids non-admins from clearing old matches', async () => {
    const res = await request(app).post('/api/matches/archive');
    expect(res.status).toBe(401);
  });
});

describe('automatic result fetching from football-data.org', () => {
  it('matches a finished fixture, records finalScore and settles the prediction', async () => {
    const admin = await adminToken();
    const stamp = Date.now();
    const kickoff = new Date(Date.now() - 2 * 60 * 60 * 1000);

    const prediction = await createPrediction(admin, {
      league: `Auto Results ${stamp}`,
      homeTeam: `Auto Home ${stamp}`,
      awayTeam: `Auto Away ${stamp}`,
      kickoff: kickoff.toISOString(),
      tipType: 'ASIAN_HANDICAP',
      bodyOddsRaw: '1-50',
      bodySelection: 'HOME',
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      text: async () =>
        JSON.stringify({
          matches: [
            {
              id: `fixture-${stamp}`,
              utcDate: kickoff.toISOString(),
              status: 'FINISHED',
              competition: { name: 'Test League' },
              homeTeam: { name: `Auto Home FC ${stamp}` },
              awayTeam: { name: `Auto Away FC ${stamp}` },
              score: { fullTime: { home: 2, away: 1 } },
            },
          ],
        }),
    }) as unknown as typeof fetch;

    const res = await request(app)
      .post('/api/matches/auto-check')
      .set('Authorization', `Bearer ${admin}`);
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('football-data.org');
    expect(res.body.checked).toBe(1);
    expect(res.body.matched).toBeGreaterThanOrEqual(1);
    expect(res.body.matches[0].finalScore).toBe('2 - 1');

    const fetchMock = global.fetch as jest.Mock;
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('status=FINISHED');
    expect(init.headers['X-Auth-Token']).toBe('test-football-key');

    const after = await request(app)
      .get(`/api/predictions/${prediction.id}`)
      .set('Authorization', `Bearer ${admin}`);
    expect(after.body.prediction.match.status).toBe('FINISHED');
    expect(after.body.prediction.match.finalScore).toBe('2 - 1');
    // Margin equals the 1-goal line -> the -50 modifier loses half a stake.
    expect(after.body.prediction.resultStatus).toBe('HALF_LOSS');
    expect(after.body.prediction.profitUnits).toBe(-0.5);
  });

  it('forbids non-admins from triggering an auto-check', async () => {
    const res = await request(app).post('/api/matches/auto-check');
    expect(res.status).toBe(401);
  });
});
