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
      tipType: 'HOME_WIN',
    });
    paidPrediction = await createPrediction(admin, {
      isFree: false,
      tip: 'Premium pick',
      analysis: 'Premium analysis',
      tipType: 'ASIAN_HANDICAP',
      bodyOddsRaw: '1-50',
      bodySelection: 'HOME',
    });
  });

  it('shows guests only free predictions with locked analysis', async () => {
    const res = await request(app).get('/api/predictions');
    expect(res.status).toBe(200);
    expect(res.body.canViewFull).toBe(false);
    expect(res.body.predictions.length).toBeGreaterThan(0);
    for (const prediction of res.body.predictions) {
      expect(prediction.isFree).toBe(true);
      expect(prediction.analysis).toBeNull();
      expect(prediction.locked).toBe(true);
    }
    expect(res.body.predictions.map((p: any) => p.id)).not.toContain(paidPrediction.id);
  });

  it('shows Free users only free predictions (analysis locked)', async () => {
    const { token } = await registerUser();
    const res = await request(app)
      .get('/api/predictions')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.canViewFull).toBe(false);
    for (const prediction of res.body.predictions) {
      expect(prediction.isFree).toBe(true);
      expect(prediction.analysis).toBeNull();
    }
  });

  it('exposes locked VIP teasers without revealing tip or analysis to guests', async () => {
    const res = await request(app).get('/api/predictions/teasers');
    expect(res.status).toBe(200);
    expect(res.body.canViewFull).toBe(false);
    const teaser = res.body.teasers.find((t: any) => t.id === paidPrediction.id);
    expect(teaser).toBeTruthy();
    expect(teaser.locked).toBe(true);
    expect(teaser.tip).toBeNull();
    expect(teaser.analysis).toBeNull();
    expect(teaser.match.homeTeam).toBeTruthy();
  });

  it('forbids Free users from reading a paid prediction by id', async () => {
    const { token } = await registerUser();
    const res = await request(app)
      .get(`/api/predictions/${paidPrediction.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('allows Free users to read a free prediction but hides analysis', async () => {
    const { token } = await registerUser();
    const res = await request(app)
      .get(`/api/predictions/${freePrediction.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.prediction.analysis).toBeNull();
    expect(res.body.prediction.locked).toBe(true);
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
    expect(res.body.predictions.map((p: any) => p.id)).toContain(paidPrediction.id);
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
    expect(res.body.predictions.map((p: any) => p.id)).not.toContain(paidPrediction.id);
  });
});
