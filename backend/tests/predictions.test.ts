import { footballDayEnd } from '../src/utils/bettingDay';
import { adminToken, app, createPrediction, futureKickoff, request } from './helpers';

async function createMatch(token: string, league: string) {
  const res = await request(app)
    .post('/api/matches')
    .set('Authorization', `Bearer ${token}`)
    .send({
      league,
      homeTeam: 'Home FC',
      awayTeam: 'Away FC',
      kickoff: futureKickoff(),
    });
  expect(res.status).toBe(201);
  return res.body.match;
}

describe('Predictions CRUD, settlement and stats', () => {
  let admin: string;

  beforeAll(async () => {
    admin = await adminToken();
  });

  it('creates, updates and deletes a prediction', async () => {
    const prediction = await createPrediction(admin, { tip: 'Original tip', confidence: 60 });

    const patch = await request(app)
      .patch(`/api/predictions/${prediction.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ tip: 'Updated tip', confidence: 85 });
    expect(patch.status).toBe(200);
    expect(patch.body.prediction.tip).toBe('Updated tip');
    // VIP predictions are shaped into the 86-92 band (see shapeConfidenceForTier).
    expect(patch.body.prediction.confidence).toBe(86);

    const del = await request(app)
      .delete(`/api/predictions/${prediction.id}`)
      .set('Authorization', `Bearer ${admin}`);
    expect(del.status).toBe(204);

    const get = await request(app).get(`/api/predictions/${prediction.id}`);
    expect(get.status).toBe(404);
  });

  it('normalizes Myanmar odds on create and rejects invalid notation', async () => {
    const created = await createPrediction(admin, {
      tipType: 'ASIAN_HANDICAP',
      bodyOddsRaw: '2+30',
      bodySelection: 'AWAY',
      goalTotalRaw: '3-75',
      goalTotalSide: 'UNDER',
    });
    expect(created.bodyGoalLine).toBe(2);
    expect(created.bodyModifierPct).toBe(0.3);
    expect(created.bodySelection).toBe('AWAY');
    expect(created.goalGoalLine).toBe(3);
    expect(created.goalModifierPct).toBe(-0.75);

    const bad = await request(app)
      .post('/api/predictions')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        league: 'L',
        homeTeam: 'A',
        awayTeam: 'B',
        kickoff: futureKickoff(),
        tipType: 'ASIAN_HANDICAP',
        tip: 'x',
        confidence: 50,
        analysis: 'x',
        bodyOddsRaw: '2x30',
        bodySelection: 'HOME',
      });
    expect(bad.status).toBe(400);
  });

  it('settles predictions on match result and aggregates ROI per league', async () => {
    const league = `Settlement League ${Date.now()}`;
    const match = await createMatch(admin, league);

    const handicap = await createPrediction(admin, {
      matchId: match.id,
      tipType: 'ASIAN_HANDICAP',
      bodyOddsRaw: '1-50',
      bodySelection: 'HOME',
    });
    const homeWin = await createPrediction(admin, {
      matchId: match.id,
      tipType: 'HOME_WIN',
    });

    // Home wins 2-1: handicap margin equals the line -> lose 50% stake.
    // Straight home win -> full win.
    const settle = await request(app)
      .patch(`/api/matches/${match.id}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 2, awayScore: 1 });
    expect(settle.status).toBe(200);
    expect(settle.body.match.status).toBe('FINISHED');

    const handicapAfter = await request(app)
      .get(`/api/predictions/${handicap.id}`)
      .set('Authorization', `Bearer ${admin}`);
    expect(handicapAfter.body.prediction.resultStatus).toBe('HALF_LOSS');
    expect(handicapAfter.body.prediction.profitUnits).toBe(-0.5);

    const homeWinAfter = await request(app)
      .get(`/api/predictions/${homeWin.id}`)
      .set('Authorization', `Bearer ${admin}`);
    expect(homeWinAfter.body.prediction.resultStatus).toBe('WIN');
    expect(homeWinAfter.body.prediction.profitUnits).toBe(1);

    const history = await request(app).get('/api/predictions/history');
    expect(history.status).toBe(200);
    const historyRow = history.body.predictions.find((p: any) => p.id === handicap.id);
    expect(historyRow).toBeTruthy();
    expect(historyRow.resultStatus).toBe('HALF_LOSS');
    expect(historyRow.profitUnits).toBe(-0.5);
    expect(historyRow.analysis).toBeUndefined();

    const stats = await request(app).get('/api/predictions/stats');
    expect(stats.status).toBe(200);
    const bucket = stats.body.byLeague[league];
    expect(bucket).toBeTruthy();
    expect(bucket.total).toBe(2);
    expect(bucket.wins).toBe(1);
    expect(bucket.losses).toBe(1);
    expect(bucket.profitUnits).toBe(0.5);
    expect(bucket.roi).toBe(0.25);
    expect(bucket.winRate).toBe(0.5);
  });

  it('voids a match and its predictions', async () => {
    const league = `Void League ${Date.now()}`;
    const match = await createMatch(admin, league);
    const prediction = await createPrediction(admin, { matchId: match.id, tipType: 'HOME_WIN' });

    const res = await request(app)
      .patch(`/api/matches/${match.id}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ status: 'VOID' });
    expect(res.status).toBe(200);

    const after = await request(app)
      .get(`/api/predictions/${prediction.id}`)
      .set('Authorization', `Bearer ${admin}`);
    expect(after.body.prediction.resultStatus).toBe('VOID');
    expect(after.body.prediction.profitUnits).toBe(0);
  });

  it('shows active fixtures outside the football day but hides stale and voided ones', async () => {
    const stamp = Date.now();
    const justAfterCycle = new Date(footballDayEnd(new Date()).getTime() + 60 * 60 * 1000);
    const stale = new Date(Date.now() + 48 * 60 * 60 * 1000);

    const active = await createPrediction(admin, {
      league: `Active Window ${stamp}`,
      homeTeam: `Active Home ${stamp}`,
      awayTeam: `Active Away ${stamp}`,
      kickoff: justAfterCycle.toISOString(),
      isFree: true,
    });
    const tooFar = await createPrediction(admin, {
      league: `Stale Window ${stamp}`,
      homeTeam: `Stale Home ${stamp}`,
      awayTeam: `Stale Away ${stamp}`,
      kickoff: stale.toISOString(),
      isFree: true,
    });
    const voided = await createPrediction(admin, {
      league: `Void Window ${stamp}`,
      homeTeam: `Void Home ${stamp}`,
      awayTeam: `Void Away ${stamp}`,
      kickoff: futureKickoff(),
      isFree: true,
    });
    await request(app)
      .patch(`/api/matches/${voided.matchId}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ status: 'VOID' });

    const feed = await request(app).get('/api/predictions');
    const ids = feed.body.predictions.map((prediction: any) => prediction.id);
    expect(ids).toContain(active.id);
    expect(ids).not.toContain(tooFar.id);
    expect(ids).not.toContain(voided.id);
  });
});
