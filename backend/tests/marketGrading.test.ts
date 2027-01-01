import { prisma } from '../src/lib/prisma';
import {
  computeMarketWinRates,
  deriveFairOneXTwoOdds,
  extractConsensusOneXTwo,
  gradeBtts,
  gradeDoubleChance,
  gradeHtFt,
  impliedProbabilitiesFromOdds,
  normalizeBttsCode,
  normalizeDoubleChanceCode,
  normalizeHtFtCode,
  resolveInternationalOdds,
} from '../src/utils/marketGrading';
import {
  adminToken,
  app,
  createPrediction,
  registerUser,
  request,
  uniqueEmail,
} from './helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('marketGrading unit rules', () => {
  it('grades Double Chance 1X / X2 / 12 strictly from final goals', () => {
    expect(gradeDoubleChance('1X', 2, 0)).toBe(true);
    expect(gradeDoubleChance('1X', 1, 1)).toBe(true);
    expect(gradeDoubleChance('1X', 0, 1)).toBe(false);

    expect(gradeDoubleChance('X2', 0, 2)).toBe(true);
    expect(gradeDoubleChance('X2', 1, 1)).toBe(true);
    expect(gradeDoubleChance('X2', 2, 0)).toBe(false);

    expect(gradeDoubleChance('12', 3, 1)).toBe(true);
    expect(gradeDoubleChance('12', 1, 3)).toBe(true);
    expect(gradeDoubleChance('12', 0, 0)).toBe(false);

    expect(gradeDoubleChance('1X (Home or Draw)', 0, 2)).toBe(false);
    expect(gradeDoubleChance('1X', null, 1)).toBeNull();
    expect(gradeDoubleChance(null, 1, 0)).toBeNull();
  });

  it('grades BTTS Yes / No from both teams scoring', () => {
    expect(gradeBtts('Yes (GG)', 2, 1)).toBe(true);
    expect(gradeBtts('Yes', 2, 0)).toBe(false);
    expect(gradeBtts('No (NG)', 3, 0)).toBe(true);
    expect(gradeBtts('No', 0, 0)).toBe(true);
    expect(gradeBtts('No', 2, 1)).toBe(false);
    expect(gradeBtts('maybe', 1, 1)).toBeNull();
    expect(gradeBtts('Yes', 1, null)).toBeNull();
  });

  it('grades HT/FT only when half-time and full-time scores exist', () => {
    expect(gradeHtFt('X/1', 0, 0, 2, 1)).toBe(true);
    expect(gradeHtFt('X/1', 1, 0, 2, 1)).toBe(false);
    expect(gradeHtFt('2/2', 0, 1, 0, 2)).toBe(true);
    expect(gradeHtFt('1/1', null, null, 2, 1)).toBeNull();
  });

  it('normalizes full and short market strings to canonical codes', () => {
    expect(normalizeDoubleChanceCode('1X (Home or Draw)')).toBe('1X');
    expect(normalizeDoubleChanceCode('x2')).toBe('X2');
    expect(normalizeDoubleChanceCode('12 (Home or Away)')).toBe('12');
    expect(normalizeBttsCode('Yes (GG)')).toBe('Yes');
    expect(normalizeBttsCode('NG')).toBe('No');
    expect(normalizeHtFtCode('X/1')).toBe('X/1');
  });

  it('computes de-vigged implied probabilities summing to 1', () => {
    const probs = impliedProbabilitiesFromOdds(2, 3.5, 4.2);
    expect(probs.home + probs.draw + probs.away).toBeCloseTo(1, 5);
    expect(probs.home).toBeGreaterThan(probs.away);

    const derived = deriveFairOneXTwoOdds({
      bodyOddsRaw: '1-75',
      bodySelection: 'HOME',
      goalTotalRaw: '2+90',
      predictedScore: '2 - 1',
      tipType: 'ASIAN_HANDICAP',
    });
    expect(derived.odds.home).toBeGreaterThan(1);
    expect(derived.odds.draw).toBeGreaterThan(1);
    expect(derived.odds.away).toBeGreaterThan(1);
    expect(derived.probabilities.home).toBeGreaterThan(derived.probabilities.away);

    const stored = resolveInternationalOdds({
      intlHomeOdds: 1.8,
      intlDrawOdds: 3.6,
      intlAwayOdds: 4.8,
      intlOddsSource: 'bookmaker',
    });
    expect(stored.source).toBe('bookmaker');
    expect(stored.odds).toEqual({ home: 1.8, draw: 3.6, away: 4.8 });
  });

  it('extracts 1X2 from market consensus odds or implied probabilities', () => {
    expect(extractConsensusOneXTwo({ odds: { home: 1.95, draw: 3.4, away: 3.8 } })).toEqual({
      home: 1.95,
      draw: 3.4,
      away: 3.8,
    });
    const fromImplied = extractConsensusOneXTwo({ implied: { home: 0.5, draw: 0.25, away: 0.25 } });
    expect(fromImplied).not.toBeNull();
    expect(fromImplied!.home).toBeCloseTo(2, 1);
  });

  it('computes per-market win rates with Myanmar void exclusion', () => {
    const rows = [
      { resultStatus: 'WIN', isVip: true, isFree: false, doubleChanceHit: true, bttsHit: true, tipType: 'ASIAN_HANDICAP', bodyOddsRaw: '1-80' },
      { resultStatus: 'LOSS', isVip: false, isFree: true, doubleChanceHit: false, bttsHit: true, tipType: 'HOME_WIN', bodyOddsRaw: null },
      { resultStatus: 'HALF_WIN', isVip: true, isFree: false, doubleChanceHit: true, bttsHit: null, tipType: 'OVER', bodyOddsRaw: null, goalTotalRaw: '2+90' },
      { resultStatus: 'VOID', isVip: true, isFree: false, doubleChanceHit: null, bttsHit: false, tipType: 'UNDER', bodyOddsRaw: null, goalTotalRaw: '3' },
    ];
    const rates = computeMarketWinRates(rows);
    // Myanmar all: wins 2 (1 WIN + 1 HALF_WIN), losses 1, push 0, VOID excluded -> 2/3
    expect(rates.all).toBeCloseTo(2 / 3, 6);
    expect(rates.vip).toBe(1); // VIP settled non-void: 2 wins, 0 losses, 1 void excluded
    expect(rates.doubleChance).toBeCloseTo(2 / 3, 6); // true 2 / boolean 3
    expect(rates.btts).toBeCloseTo(2 / 3, 6); // true 2 / boolean 3
    expect(rates.myanmarOdds).toBe(1); // rows with Myanmar odds markets: WIN, HALF_WIN (VOID excluded)
  });
});

describe('/api/predictions/history international & special markets', () => {
  let admin: string;
  let league: string;
  let vipToken: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    admin = await adminToken();
    league = `MarketGrade-${Date.now()}`;
    const { token, user } = await registerUser(uniqueEmail('mghistoryvip'));
    vipToken = token;
    await prisma.user.update({
      where: { id: user.id },
      data: { role: 'VIP', vipExpiresAt: new Date(Date.now() + DAY_MS) },
    });

    const a = await createPrediction(admin, {
      league,
      isFree: true,
      tipType: 'OVER',
      tip: 'Over 2 goals',
      goalTotalRaw: '2+90',
      goalTotalSide: 'OVER',
      specialDoubleChance: '1X',
      specialBtts: 'Yes (GG)',
      specialHtFt: 'X/1',
      bestSpecialMarketType: 'DOUBLE_CHANCE',
      intlHomeOdds: 1.8,
      intlDrawOdds: 3.5,
      intlAwayOdds: 4.5,
    });
    ids.a = a.id;

    const b = await createPrediction(admin, {
      league,
      isFree: false,
      tipType: 'ASIAN_HANDICAP',
      tip: 'Away handicap secret',
      bodyOddsRaw: '1-80',
      bodySelection: 'AWAY',
      predictedScore: '0 - 2',
      doubleChance: '12',
      btts: 'No',
      htFt: '2/2',
      intlHomeOdds: 5.2,
      intlDrawOdds: 3.4,
      intlAwayOdds: 1.75,
    });
    ids.b = b.id;

    const c = await createPrediction(admin, {
      league,
      isFree: true,
      tipType: 'HOME_WIN',
      tip: 'Home win',
      specialDoubleChance: 'X2',
      specialBtts: 'No (NG)',
      specialHtFt: '1/1',
    });
    ids.c = c.id;

    const d = await createPrediction(admin, {
      league,
      isFree: true,
      tipType: 'UNDER',
      tip: 'Under 3 goals',
      goalTotalRaw: '3-90',
      goalTotalSide: 'UNDER',
    });
    ids.d = d.id;

    const e = await createPrediction(admin, {
      league,
      isFree: false,
      tipType: 'HOME_WIN',
      tip: 'Premium 1X2 VIP',
      specialDoubleChance: '1X',
      specialBtts: 'Yes',
    });
    ids.e = e.id;

    // Set scores directly on matches, result statuses via settlement route,
    // and half-time scores directly (HT is backfilled from ESPN in production).
    await request(app)
      .patch(`/api/matches/${a.matchId}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 2, awayScore: 0 });
    await request(app)
      .patch(`/api/matches/${b.matchId}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 0, awayScore: 2 });
    await request(app)
      .patch(`/api/matches/${c.matchId}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 2, awayScore: 1 });
    await request(app)
      .patch(`/api/matches/${d.matchId}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 1, awayScore: 0 });
    await request(app)
      .patch(`/api/matches/${e.matchId}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 0, awayScore: 0 });

    await prisma.prediction.update({
      where: { id: ids.a },
      data: { htHomeScore: 0, htAwayScore: 0, resultStatus: 'WIN' },
    });
    await prisma.prediction.update({
      where: { id: ids.b },
      data: { htHomeScore: 0, htAwayScore: 1, resultStatus: 'WIN' },
    });
    // Leave C half-time scores null so HT/FT hit stays null.
    await prisma.prediction.update({
      where: { id: ids.c },
      data: { resultStatus: 'LOSS' },
    });
    await prisma.prediction.update({
      where: { id: ids.d },
      data: { resultStatus: 'WIN' },
    });
    await prisma.prediction.update({
      where: { id: ids.e },
      data: { resultStatus: 'LOSS' },
    });
  });

  afterAll(async () => {
    await prisma.prediction.deleteMany({ where: { match: { league } } });
    await prisma.match.deleteMany({ where: { league } });
  });

  it('exposes graded special markets, international odds, and win rates on settled rows', async () => {
    const res = await request(app).get('/api/predictions/history');
    expect(res.status).toBe(200);
    expect(res.body.marketWinRates).toBeDefined();

    const rows = res.body.predictions.filter((row: any) => row.match.league === league);
    expect(rows).toHaveLength(5);

    const a = rows.find((r: any) => r.id === ids.a);
    expect(a.doubleChance).toBe('1X');
    expect(a.btts).toBe('Yes');
    expect(a.htFt).toBe('X/1');
    expect(a.doubleChanceHit).toBe(true); // 2-0 home win
    expect(a.bttsHit).toBe(false); // 2-0 -> away did not score
    expect(a.htFtHit).toBe(true); // HT 0-0 draw, FT 2-0 home win -> X/1
    expect(a.bestSpecialMarket).toBe('DOUBLE_CHANCE');
    expect(a.internationalOdds).toEqual({ home: 1.8, draw: 3.5, away: 4.5 });
    expect(a.odds1x2).toEqual({ home: 1.8, draw: 3.5, away: 4.5 });
    const sumA = a.impliedProbabilities.home + a.impliedProbabilities.draw + a.impliedProbabilities.away;
    expect(sumA).toBeCloseTo(1, 4);
    expect(a.actualHomeGoals).toBe(2);
    expect(a.actualAwayGoals).toBe(0);
    expect(a.halfTimeHomeGoals).toBe(0);
    expect(a.myanmarHit).toBe(true);
    expect(a.analysis).toBeUndefined();

    const c = rows.find((r: any) => r.id === ids.c);
    expect(c.doubleChance).toBe('X2');
    expect(c.doubleChanceHit).toBe(false); // 2-1 home win -> X2 loses
    expect(c.btts).toBe('No');
    expect(c.bttsHit).toBe(false); // 2-1 -> both scored
    expect(c.htFtHit).toBeNull(); // no HT score -> no ✅/❌ on HT/FT
    expect(c.internationalOddsSource).toBe('derived');
    expect(c.internationalOdds.home).toBeGreaterThan(1);
    const sumC = c.impliedProbabilities.home + c.impliedProbabilities.draw + c.impliedProbabilities.away;
    expect(sumC).toBeCloseTo(1, 4);

    // marketWinRates matches formula on full predictions payload
    const allRows = res.body.predictions;
    const expectedDc =
      allRows.filter((r: any) => r.doubleChanceHit === true).length /
      allRows.filter((r: any) => r.doubleChanceHit === true || r.doubleChanceHit === false).length;
    expect(res.body.marketWinRates.doubleChance).toBeCloseTo(expectedDc, 6);
  });

  it('keeps VIP Myanmar odds gated for guests while exposing DC/BTTS/HT-FT verification', async () => {
    const guest = await request(app).get('/api/predictions/history');
    const guestB = guest.body.predictions.find((r: any) => r.id === ids.b);
    expect(guestB.locked).toBe(true);
    expect(guestB.tip).toBeNull();
    expect(guestB.bodyOddsRaw).toBeNull();
    expect(guestB.bodySelection).toBeNull();
    expect(guestB.predictedScore).toBeNull();
    expect(guestB.analysis).toBeUndefined();

    expect(guestB.doubleChance).toBe('12');
    expect(guestB.doubleChanceHit).toBe(true); // 0-2 away win -> 12 hits
    expect(guestB.btts).toBe('No');
    expect(guestB.bttsHit).toBe(true); // 0-2 -> No BTTS hits
    expect(guestB.htFt).toBe('2/2');
    expect(guestB.htFtHit).toBe(true);
    expect(guestB.internationalOdds).toEqual({ home: 5.2, draw: 3.4, away: 1.75 });

    const vip = await request(app)
      .get('/api/predictions/history')
      .set('Authorization', `Bearer ${vipToken}`);
    const vipB = vip.body.predictions.find((r: any) => r.id === ids.b);
    expect(vipB.locked).toBe(false);
    expect(vipB.tip).toBe('Away handicap secret');
    expect(vipB.bodyOddsRaw).toBe('1-80');
    expect(vipB.analysis).toBeUndefined();
  });

  it('serves /track-record alias and persists PATCH market updates', async () => {
    const alias = await request(app).get('/api/predictions/track-record');
    expect(alias.status).toBe(200);
    expect(alias.body.marketWinRates).toBeDefined();

    const patched = await request(app)
      .patch(`/api/predictions/${ids.c}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({
        doubleChance: '12',
        btts: 'Yes',
        intlHomeOdds: 2.25,
        intlDrawOdds: 3.1,
        intlAwayOdds: 3.4,
      });
    expect(patched.status).toBe(200);

    const after = await request(app).get('/api/predictions/history');
    const c = after.body.predictions.find((r: any) => r.id === ids.c);
    expect(c.doubleChance).toBe('12');
    expect(c.doubleChanceHit).toBe(true); // 2-1 -> 12 wins
    expect(c.btts).toBe('Yes');
    expect(c.bttsHit).toBe(true); // 2-1 -> BTTS Yes wins
    expect(c.internationalOdds).toEqual({ home: 2.25, draw: 3.1, away: 3.4 });
  });
});
