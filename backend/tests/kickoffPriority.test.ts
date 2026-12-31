import { finalizeAutoTiers } from '../src/modules/predictions/predictions.routes';
import { runAutoSlate } from '../src/services/autoDailySlate';
import { prisma } from '../src/lib/prisma';
import { adminToken, app, createPrediction, request } from './helpers';

const originalFetch = global.fetch;

function emptyApiResponse() {
  return {
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({}),
  } as unknown as Response;
}

function espnEvents(kickoffs: Date[], stamp: number) {
  return kickoffs.map((kickoff, index) => {
    const suffix = `${String.fromCharCode(65 + Math.floor(index / 26))}${String.fromCharCode(65 + (index % 26))}`;
    return {
      date: kickoff.toISOString(),
      status: { type: { state: 'pre', completed: false } },
      competitions: [
        {
          league: { name: 'Premier League' },
          status: { type: { state: 'pre', completed: false } },
          competitors: [
            { homeAway: 'home', team: { displayName: `Priority${suffix} Home${stamp}` } },
            { homeAway: 'away', team: { displayName: `Priority${suffix} Away${stamp}` } },
          ],
          odds: [],
        },
      ],
    };
  });
}

describe('kickoff priority and post-match visibility', () => {
  beforeEach(async () => {
    await prisma.prediction.deleteMany({});
    await prisma.match.deleteMany({});
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('sorts fetched fixtures by earliest kickoff so 0-24h matches survive the 40-fixture cap', async () => {
    const now = new Date();
    const stamp = Date.now();
    const later = Array.from({ length: 20 }, (_, i) => new Date(now.getTime() + (11 + i * 0.15) * 3600_000));
    const tonight = Array.from({ length: 25 }, (_, i) => new Date(now.getTime() + (1 + i * 0.36) * 3600_000));
    const events = espnEvents([...later, ...tonight], stamp);
    const payload = { day: { date: '2026-12-31' }, events };

    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (String(url).includes('site.api.espn.com')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(payload),
        } as unknown as Response);
      }
      return Promise.resolve(emptyApiResponse());
    });

    const { items } = await runAutoSlate(now, { batchSize: 50, batchDelayMs: 0 });
    expect(items).toHaveLength(40);

    const times = items.map((item) => new Date(item.kickoff).getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const cutoff = now.getTime() + 10 * 3600_000;
    expect(times.filter((time) => time <= cutoff)).toHaveLength(25);
  });

  it('selects VIP picks from 0-24h fixtures first, falling back to 24-48h only when needed', async () => {
    const admin = await adminToken();
    const now = new Date();
    const stamp = Date.now();
    const kickoffs = [2, 4, 6, 30, 32, 34].map((hours) => new Date(now.getTime() + hours * 3600_000));
    const created = await Promise.all(
      kickoffs.map((kickoff, index) =>
        createPrediction(admin, {
          league: `Priority VIP ${stamp}`,
          homeTeam: `VIP Home ${stamp} ${index}`,
          awayTeam: `VIP Away ${stamp} ${index}`,
          kickoff: kickoff.toISOString(),
          confidence: 90 - index,
          isFree: true,
        })
      )
    );

    await finalizeAutoTiers({
      createdIds: created.map((item) => item.id),
      vipEligibleById: new Map(created.map((item) => [item.id, true])),
    });

    const feed = await request(app).get('/api/predictions');
    const rows = feed.body.predictions.filter((p: any) => p.match.league === `Priority VIP ${stamp}`);
    const vipKickoffs = rows
      .filter((p: any) => !p.isFree)
      .map((p: any) => new Date(p.match.kickoff).getTime());
    expect(vipKickoffs).toHaveLength(3);
    expect(vipKickoffs.every((time: number) => time <= now.getTime() + 24 * 3600_000)).toBe(true);

    await prisma.prediction.deleteMany({ where: { match: { league: `Priority VIP ${stamp}` } } });
    const onlyLater = await Promise.all(
      kickoffs.slice(3).map((kickoff, index) =>
        createPrediction(admin, {
          league: `Later VIP ${stamp}`,
          homeTeam: `Later Home ${stamp} ${index}`,
          awayTeam: `Later Away ${stamp} ${index}`,
          kickoff: kickoff.toISOString(),
          confidence: 90 - index,
          isFree: true,
        })
      )
    );
    await finalizeAutoTiers({
      createdIds: onlyLater.map((item) => item.id),
      vipEligibleById: new Map(onlyLater.map((item) => [item.id, true])),
    });
    const laterFeed = await request(app).get('/api/predictions');
    const laterRows = laterFeed.body.predictions.filter((p: any) => p.match.league === `Later VIP ${stamp}`);
    expect(laterRows.filter((p: any) => !p.isFree)).toHaveLength(2);
  });

  it('orders the feed by soonest kickoff and keeps finished matches visible for 3 hours', async () => {
    const admin = await adminToken();
    const stamp = Date.now();
    const soon = await createPrediction(admin, {
      league: `Order Feed ${stamp}`,
      homeTeam: `Soon Home ${stamp}`,
      awayTeam: `Soon Away ${stamp}`,
      kickoff: new Date(Date.now() + 2 * 3600_000).toISOString(),
      isFree: true,
    });
    const later = await createPrediction(admin, {
      league: `Order Feed ${stamp}`,
      homeTeam: `Later Home ${stamp}`,
      awayTeam: `Later Away ${stamp}`,
      kickoff: new Date(Date.now() + 20 * 3600_000).toISOString(),
      isFree: true,
    });
    const recentFinished = await createPrediction(admin, {
      league: `Order Feed ${stamp}`,
      homeTeam: `Recent Home ${stamp}`,
      awayTeam: `Recent Away ${stamp}`,
      kickoff: new Date(Date.now() - 90 * 60_000).toISOString(),
      isFree: true,
    });
    const oldFinished = await createPrediction(admin, {
      league: `Order Feed ${stamp}`,
      homeTeam: `Old Home ${stamp}`,
      awayTeam: `Old Away ${stamp}`,
      kickoff: new Date(Date.now() - 4 * 3600_000).toISOString(),
      isFree: true,
    });

    await request(app)
      .patch(`/api/matches/${recentFinished.matchId}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 2, awayScore: 1 });
    await request(app)
      .patch(`/api/matches/${oldFinished.matchId}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 0, awayScore: 3 });

    const feed = await request(app).get('/api/predictions');
    const rows = feed.body.predictions.filter((p: any) => p.match.league === `Order Feed ${stamp}`);
    const ids = rows.map((p: any) => p.id);
    const kickoffs = rows.map((p: any) => new Date(p.match.kickoff).getTime());
    expect(kickoffs).toEqual([...kickoffs].sort((a, b) => a - b));
    expect(ids).toContain(soon.id);
    expect(ids).toContain(later.id);
    expect(ids.indexOf(soon.id)).toBeLessThan(ids.indexOf(later.id));
    expect(ids).toContain(recentFinished.id);
    expect(ids).not.toContain(oldFinished.id);

    const finishedRow = rows.find((p: any) => p.id === recentFinished.id);
    expect(finishedRow.match.status).toBe('FINISHED');
    expect(finishedRow.match.finalScore).toBe('2 - 1');
    expect(finishedRow.resultStatus).not.toBe('PENDING');
  });
});
