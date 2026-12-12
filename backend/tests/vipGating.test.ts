import { prisma } from '../src/lib/prisma';
import {
  adminToken,
  app,
  createPrediction,
  registerUser,
  request,
  uniqueEmail,
} from './helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('VIP access gating', () => {
  let admin: string;
  let freePrediction: any;
  let paidPrediction: any;

  beforeAll(async () => {
    admin = await adminToken();
    freePrediction = await createPrediction(admin, {
      isFree: true,
      tip: 'Free pick',
      analysis: 'Free analysis',
      predictedScore: '2 - 1',
      recommendedPick: 'Free recommendation',
      tipType: 'HOME_WIN',
    });
    paidPrediction = await createPrediction(admin, {
      isFree: false,
      tip: 'Premium pick',
      analysis: 'Premium analysis',
      predictedScore: '1 - 0',
      recommendedPick: 'Premium recommendation',
      tipType: 'ASIAN_HANDICAP',
      bodyOddsRaw: '1-50',
      bodySelection: 'HOME',
    });
  });

  it('shows guests every prediction but strips VIP picks', async () => {
    const res = await request(app).get('/api/predictions');
    expect(res.status).toBe(200);
    expect(res.body.canViewFull).toBe(false);

    const free = res.body.predictions.find((p: any) => p.id === freePrediction.id);
    expect(free).toBeTruthy();
    expect(free.isFree).toBe(true);
    expect(free.isVip).toBe(false);
    expect(free.locked).toBe(false);
    expect(free.tip).toBe('Free pick');
    expect(free.analysis).toBe('Free analysis');
    expect(free.predictedScore).toBe('2 - 1');

    const paid = res.body.predictions.find((p: any) => p.id === paidPrediction.id);
    expect(paid).toBeTruthy();
    expect(paid.isFree).toBe(false);
    expect(paid.isVip).toBe(true);
    expect(paid.locked).toBe(true);
    expect(paid.tip).toBeNull();
    expect(paid.analysis).toBeNull();
    expect(typeof paid.confidence).toBe('number');
    expect(paid.predictedScore).toBeNull();
    expect(paid.recommendedPick).toBeNull();
    expect(paid.bodyOddsRaw).toBeNull();
    expect(paid.goalTotalRaw).toBeNull();
    expect(paid.match.homeTeam).toBeTruthy();
  });

  it('shows Free users the same locked VIP cards', async () => {
    const { token } = await registerUser();
    const res = await request(app)
      .get('/api/predictions')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.canViewFull).toBe(false);
    const paid = res.body.predictions.find((p: any) => p.id === paidPrediction.id);
    expect(paid.locked).toBe(true);
    expect(paid.tip).toBeNull();
    expect(paid.analysis).toBeNull();
  });

  it('keeps the VIP teaser endpoint locked for guests', async () => {
    const res = await request(app).get('/api/predictions/teasers');
    expect(res.status).toBe(200);
    expect(res.body.canViewFull).toBe(false);
    const teaser = res.body.teasers.find((t: any) => t.id === paidPrediction.id);
    expect(teaser).toBeTruthy();
    expect(teaser.locked).toBe(true);
    expect(teaser.tip).toBeNull();
    expect(teaser.analysis).toBeNull();
    expect(teaser.predictedScore).toBeNull();
    expect(teaser.recommendedPick).toBeNull();
    expect(teaser.bodyOddsRaw).toBeNull();
    expect(typeof teaser.confidence).toBe('number');
    expect(teaser.match.homeTeam).toBeTruthy();
  });

  it('forbids Free users from reading a paid prediction by id', async () => {
    const { token } = await registerUser();
    const res = await request(app)
      .get(`/api/predictions/${paidPrediction.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('allows Free users to read a free prediction in full', async () => {
    const { token } = await registerUser();
    const res = await request(app)
      .get(`/api/predictions/${freePrediction.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.prediction.analysis).toBe('Free analysis');
    expect(res.body.prediction.locked).toBe(false);
    expect(res.body.prediction.predictedScore).toBe('2 - 1');
  });

  it('gives admins full access to all predictions and analysis', async () => {
    const res = await request(app)
      .get('/api/predictions')
      .set('Authorization', `Bearer ${admin}`);
    expect(res.status).toBe(200);
    expect(res.body.canViewFull).toBe(true);
    const found = res.body.predictions.find((p: any) => p.id === paidPrediction.id);
    expect(found).toBeTruthy();
    expect(found.analysis).toBe('Premium analysis');
    expect(found.tip).toBe('Premium pick');
    expect(found.predictedScore).toBe('1 - 0');
    expect(found.locked).toBe(false);
  });

  it('gives active VIP users full access', async () => {
    const { token, user } = await registerUser(uniqueEmail('vip'));
    await prisma.user.update({
      where: { id: user.id },
      data: { role: 'VIP', vipExpiresAt: new Date(Date.now() + DAY_MS) },
    });

    const res = await request(app)
      .get('/api/predictions')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.canViewFull).toBe(true);
    const paid = res.body.predictions.find((p: any) => p.id === paidPrediction.id);
    expect(paid).toBeTruthy();
    expect(paid.tip).toBe('Premium pick');
    expect(paid.locked).toBe(false);
  });

  it('treats an expired VIP subscription as limited access', async () => {
    const { token, user } = await registerUser(uniqueEmail('expired'));
    await prisma.user.update({
      where: { id: user.id },
      data: { role: 'VIP', vipExpiresAt: new Date(Date.now() - DAY_MS) },
    });

    const res = await request(app)
      .get('/api/predictions')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.canViewFull).toBe(false);
    const paid = res.body.predictions.find((p: any) => p.id === paidPrediction.id);
    expect(paid.locked).toBe(true);
    expect(paid.tip).toBeNull();
  });
  it('never exposes settled VIP pick details in public history', async () => {
    const settledPaid = await createPrediction(admin, {
      league: `History Secret ${Date.now()}`,
      isFree: false,
      tipType: 'HOME_WIN',
      tip: 'Secret history tip',
      analysis: 'Secret history analysis',
      predictedScore: '3 - 0',
      recommendedPick: 'Secret history recommendation',
    });

    const settled = await request(app)
      .patch(`/api/matches/${settledPaid.matchId}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 3, awayScore: 0 });
    expect(settled.status).toBe(200);

    const guest = await request(app).get('/api/predictions/history');
    expect(guest.status).toBe(200);
    expect(guest.body.canViewFull).toBe(false);
    const guestRow = guest.body.predictions.find((p: any) => p.id === settledPaid.id);
    expect(guestRow).toBeTruthy();
    expect(guestRow.locked).toBe(true);
    expect(guestRow.tip).toBeNull();
    expect(typeof guestRow.confidence).toBe('number');
    expect(guestRow.predictedScore).toBeNull();
    expect(guestRow.recommendedPick).toBeNull();
    expect(guestRow.bodyOddsRaw).toBeNull();
    expect(guestRow.resultStatus).toBe('WIN');

    const { token: freeToken } = await registerUser(uniqueEmail('historyfree'));
    const free = await request(app)
      .get('/api/predictions/history')
      .set('Authorization', `Bearer ${freeToken}`);
    const freeRow = free.body.predictions.find((p: any) => p.id === settledPaid.id);
    expect(freeRow.tip).toBeNull();
    expect(freeRow.predictedScore).toBeNull();
    expect(freeRow.recommendedPick).toBeNull();

    const { token: vipToken, user: vipUser } = await registerUser(uniqueEmail('historyvip'));
    await prisma.user.update({
      where: { id: vipUser.id },
      data: { role: 'VIP', vipExpiresAt: new Date(Date.now() + DAY_MS) },
    });
    const vip = await request(app)
      .get('/api/predictions/history')
      .set('Authorization', `Bearer ${vipToken}`);
    const vipRow = vip.body.predictions.find((p: any) => p.id === settledPaid.id);
    expect(vipRow.locked).toBe(false);
    expect(vipRow.tip).toBe('Secret history tip');
    expect(vipRow.analysis).toBeUndefined();
    expect(vipRow.predictedScore).toBe('3 - 0');
    expect(vipRow.recommendedPick).toBe('Secret history recommendation');
  });
});
