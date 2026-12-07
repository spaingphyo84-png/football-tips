import { adminToken, app, request } from './helpers';

describe('AI prediction draft generator', () => {
  it('returns a deterministic mock draft with normalized Myanmar odds', async () => {
    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/ai-draft')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        league: 'Myanmar National League',
        homeTeam: 'Shan United',
        awayTeam: 'Yangon United',
        bodyOddsRaw: '1-50',
        bodySelection: 'HOME',
        goalTotalRaw: '2+30',
        goalTotalSide: 'OVER',
        homeStats: 'Won 3 of last 5 at home',
        awayStats: 'Conceded in each of last 4 away games',
      });

    expect(res.status).toBe(200);
    expect(res.body.draft.provider).toBe('mock');
    expect(res.body.draft.normalized.body).toEqual({ goalLine: 1, modifierPct: -0.5 });
    expect(res.body.draft.normalized.goalTotal).toEqual({ goalLine: 2, modifierPct: 0.3 });
    expect(typeof res.body.draft.tip).toBe('string');
    expect(res.body.draft.confidence).toBeGreaterThanOrEqual(0);
    expect(res.body.draft.confidence).toBeLessThanOrEqual(100);
  });

  it('rejects invalid Myanmar odds with 400', async () => {
    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/ai-draft')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        league: 'Myanmar National League',
        homeTeam: 'A',
        awayTeam: 'B',
        bodyOddsRaw: '1.5',
      });

    expect(res.status).toBe(400);
  });

  it('forbids non-admins from generating drafts', async () => {
    const res = await request(app).post('/api/predictions/ai-draft').send({
      league: 'L',
      homeTeam: 'A',
      awayTeam: 'B',
    });
    expect(res.status).toBe(401);
  });
});
