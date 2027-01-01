import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import {
  buildDailyDigestKeyboard,
  buildDailyDigestMessage,
  broadcastDailySlateDigest,
  resetTelegramBroadcastStateForTests,
  TELEGRAM_APP_URL,
  type DailyDigestInput,
} from '../src/services/telegramBroadcast';
import {
  serializeDailyCombo,
  selectBestThreeFoldLegs,
  LEG_TARGET_MIN_ODDS,
  LEG_TARGET_MAX_ODDS,
  COMBO_TARGET_MIN_ODDS,
  COMBO_TARGET_MAX_ODDS,
} from '../src/services/dailyCombo';
import { adminToken, app, createPrediction, registerUser, request } from './helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('Daily 3-Fold Combo endpoints', () => {
  let admin: string;
  let league: string;
  const comboTeams: string[] = [];

  beforeAll(async () => {
    admin = await adminToken();
    league = `ComboTest ${Date.now()}`;
    const now = Date.now();

    for (let i = 0; i < 5; i += 1) {
      const homeTeam = `ComboHome ${i} ${now}`;
      const awayTeam = `ComboAway ${i} ${now}`;
      comboTeams.push(homeTeam, awayTeam);
      await createPrediction(admin, {
        league,
        homeTeam,
        awayTeam,
        kickoff: new Date(now + (2 + i * 2) * 3600 * 1000).toISOString(),
        tipType: 'HOME_WIN',
        tip: `${homeTeam} win`,
        confidence: 90 - i,
        isFree: i < 3,
        intlHomeOdds: 1.38,
        intlDrawOdds: 4.6,
        intlAwayOdds: 8.0,
      });
    }
  });

  afterAll(async () => {
    await prisma.prediction.deleteMany({ where: { match: { league } } });
    await prisma.match.deleteMany({ where: { league } });
  });

  it('locks Leg 3 server-side for guests on / and /daily-combo and unlocks for VIP', async () => {
    const guestRoot = await request(app).get('/api/predictions');
    expect(guestRoot.status).toBe(200);
    expect(guestRoot.body.combo).toBeTruthy();

    const guestComboRes = await request(app).get('/api/predictions/daily-combo');
    expect(guestComboRes.status).toBe(200);
    expect(guestComboRes.body.canViewFull).toBe(false);
    const guestCombo = guestComboRes.body.combo;
    expect(guestCombo).toBeTruthy();
    expect(guestCombo.available).toBe(true);
    expect(guestCombo.legs).toHaveLength(3);

    expect(guestCombo.legs[0].locked).toBe(false);
    expect(guestCombo.legs[0].homeTeam).toBeTruthy();
    expect(guestCombo.legs[1].locked).toBe(false);
    expect(guestCombo.legs[1].homeTeam).toBeTruthy();

    const leg3 = guestCombo.legs[2];
    expect(leg3.locked).toBe(true);
    expect(leg3.homeTeam).toBeNull();
    expect(leg3.awayTeam).toBeNull();
    expect(leg3.code).toBeNull();
    expect(leg3.tipType).toBeNull();
    expect(leg3.pickLabel).toBeNull();
    expect(leg3.market).toBeNull();
    expect(leg3.probability).toBeNull();
    expect(leg3.decimalOdds).toBeNull();
    expect(leg3.predictionId).toBeNull();
    expect(leg3.isFree).toBeNull();
    expect(leg3.league).toBeNull();

    expect(guestRoot.body.combo.legs[2].locked).toBe(true);
    expect(guestRoot.body.combo.legs[2].homeTeam).toBeNull();

    const { token: freeToken } = await registerUser();
    const freeRes = await request(app)
      .get('/api/predictions/daily-combo')
      .set('Authorization', `Bearer ${freeToken}`);
    expect(freeRes.status).toBe(200);
    expect(freeRes.body.canViewFull).toBe(false);
    expect(freeRes.body.combo.legs[2].locked).toBe(true);
    expect(freeRes.body.combo.legs[2].homeTeam).toBeNull();
    expect(freeRes.body.combo.legs[2].decimalOdds).toBeNull();

    const { token: expiredVipToken, user: expiredVipUser } = await registerUser();
    await prisma.user.update({
      where: { id: expiredVipUser.id },
      data: { role: 'VIP', vipExpiresAt: new Date(Date.now() - 3600 * 1000) },
    });
    const expiredVipRes = await request(app)
      .get('/api/predictions/daily-combo')
      .set('Authorization', `Bearer ${expiredVipToken}`);
    expect(expiredVipRes.status).toBe(200);
    expect(expiredVipRes.body.canViewFull).toBe(false);
    expect(expiredVipRes.body.combo.legs[2].locked).toBe(true);
    expect(expiredVipRes.body.combo.legs[2].homeTeam).toBeNull();

    const { token: vipToken, user: vipUser } = await registerUser();
    await prisma.user.update({
      where: { id: vipUser.id },
      data: { role: 'VIP', vipExpiresAt: new Date(Date.now() + DAY_MS) },
    });

    const vipRes = await request(app)
      .get('/api/predictions/daily-combo')
      .set('Authorization', `Bearer ${vipToken}`);
    expect(vipRes.status).toBe(200);
    expect(vipRes.body.canViewFull).toBe(true);
    const vipCombo = vipRes.body.combo;
    expect(vipCombo.legs[2].locked).toBe(false);
    expect(vipCombo.legs[2].homeTeam).toBeTruthy();
    expect(vipCombo.legs[2].decimalOdds).toBeGreaterThan(1);

    const adminRes = await request(app)
      .get('/api/predictions/daily-combo')
      .set('Authorization', `Bearer ${admin}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.canViewFull).toBe(true);
    expect(adminRes.body.combo.legs[2].locked).toBe(false);
    expect(adminRes.body.combo.legs[2].homeTeam).toBe(vipCombo.legs[2].homeTeam);
    expect(adminRes.body.combo.legs[2].code).toBe(vipCombo.legs[2].code);

    const expectedCombined =
      Math.round(
        vipCombo.legs.reduce((acc: number, leg: any) => acc * leg.decimalOdds, 1) * 100
      ) / 100;
    expect(guestCombo.combinedOdds).toBe(expectedCombined);
    expect(vipCombo.combinedOdds).toBe(expectedCombined);

    expect(vipCombo.combinedOdds).toBeGreaterThanOrEqual(COMBO_TARGET_MIN_ODDS);
    expect(vipCombo.combinedOdds).toBeLessThanOrEqual(COMBO_TARGET_MAX_ODDS);
    for (const leg of vipCombo.legs) {
      expect(leg.decimalOdds).toBeGreaterThanOrEqual(LEG_TARGET_MIN_ODDS);
      expect(leg.decimalOdds).toBeLessThanOrEqual(LEG_TARGET_MAX_ODDS);
    }

    expect(JSON.stringify(guestCombo.legs[2])).not.toContain(vipCombo.legs[2].homeTeam);
    expect(JSON.stringify(guestCombo.legs[2])).not.toContain(vipCombo.legs[2].awayTeam);
    expect(JSON.stringify(guestRoot.body.combo.legs[2])).not.toContain(vipCombo.legs[2].homeTeam);
    expect(JSON.stringify(freeRes.body.combo.legs[2])).not.toContain(vipCombo.legs[2].homeTeam);
  });

  it('never leaks Leg 3 teams even if leg 3 row is from free picks', () => {
    const serialized = serializeDailyCombo(
      {
        footballDay: '2027-01-01',
        available: true,
        combinedOdds: 3.25,
        combinedProbability: 0.45,
        legs: [
          {
            predictionId: 'a',
            isFree: true,
            league: 'L',
            homeTeam: 'H1',
            awayTeam: 'A1',
            kickoff: new Date().toISOString(),
            market: 'DOUBLE_CHANCE',
            code: '1X',
            tipType: 'DOUBLE_CHANCE',
            decimalOdds: 1.4,
            probability: 0.7,
            pickLabel: 'DC 1X',
          },
          {
            predictionId: 'b',
            isFree: false,
            league: 'L',
            homeTeam: 'H2',
            awayTeam: 'A2',
            kickoff: new Date().toISOString(),
            market: '1X2',
            code: '2',
            tipType: 'AWAY_WIN',
            decimalOdds: 1.5,
            probability: 0.66,
            pickLabel: 'A2 Win',
          },
          {
            predictionId: 'secret-vip-id',
            isFree: true,
            league: 'Secret League',
            homeTeam: 'SecretHomeXYZ',
            awayTeam: 'SecretAwayXYZ',
            kickoff: new Date().toISOString(),
            market: 'DOUBLE_CHANCE',
            code: 'X2',
            tipType: 'DOUBLE_CHANCE',
            decimalOdds: 1.55,
            probability: 0.64,
            pickLabel: 'DC X2',
          },
        ],
      },
      false
    );

    const raw = JSON.stringify(serialized);
    expect(raw).not.toContain('SecretHomeXYZ');
    expect(raw).not.toContain('SecretAwayXYZ');
    expect(raw).not.toContain('secret-vip-id');
    expect(raw).not.toContain('1.55');
    expect(raw).not.toContain('Secret League');
    expect(serialized.combinedOdds).toBe(3.25);
  });

  describe('selectBestThreeFoldLegs odds targeting', () => {
    function makeCandidate(
      matchId: string,
      odds: number,
      probability: number,
      extra: Partial<{
        predictionId: string;
        startedRank: number;
        market: 'DOUBLE_CHANCE' | '1X2';
        code: '1X' | 'X2' | '1' | '2';
      }> = {}
    ) {
      const market = extra.market ?? '1X2';
      const code = extra.code ?? '1';
      return {
        matchId,
        predictionId: extra.predictionId ?? `pred-${matchId}-${code}-${odds}`,
        isFree: false,
        league: 'Test League',
        homeTeam: `Home ${matchId}`,
        awayTeam: `Away ${matchId}`,
        kickoff: new Date(Date.now() + 3 * 3600 * 1000).toISOString(),
        market,
        code,
        tipType: market === 'DOUBLE_CHANCE' ? ('DOUBLE_CHANCE' as const) : ('HOME_WIN' as const),
        decimalOdds: odds,
        probability,
        pickLabel: code === '1' ? `Home ${matchId} Win` : `Pick ${code}`,
        startedRank: extra.startedRank ?? 0,
      };
    }

    it('prefers 1.28-1.65 legs with 2.10-3.80 combined odds over tiny 1.05 DC legs', () => {
      const candidates = [
        makeCandidate('m1', 1.05, 0.95, { market: 'DOUBLE_CHANCE', code: '1X' }),
        makeCandidate('m2', 1.06, 0.94, { market: 'DOUBLE_CHANCE', code: '1X' }),
        makeCandidate('m3', 1.08, 0.92, { market: 'DOUBLE_CHANCE', code: 'X2' }),
        makeCandidate('m4', 1.1, 0.9, { market: 'DOUBLE_CHANCE', code: '1X' }),
        makeCandidate('m1', 1.12, 0.86, { predictionId: 'm1-ml' }),
        makeCandidate('m2', 1.14, 0.84, { predictionId: 'm2-ml' }),
        makeCandidate('t1', 1.32, 0.74, { predictionId: 't1-ml' }),
        makeCandidate('t1', 1.18, 0.84, { market: 'DOUBLE_CHANCE', code: '1X' }),
        makeCandidate('t2', 1.45, 0.67, { predictionId: 't2-ml' }),
        makeCandidate('t3', 1.58, 0.62, { predictionId: 't3-ml' }),
      ];

      const legs = selectBestThreeFoldLegs(candidates);
      expect(legs).toHaveLength(3);
      for (const leg of legs) {
        expect(leg.decimalOdds).toBeGreaterThanOrEqual(LEG_TARGET_MIN_ODDS);
        expect(leg.decimalOdds).toBeLessThanOrEqual(LEG_TARGET_MAX_ODDS);
      }
      const combined = Math.round(legs.reduce((acc, l) => acc * l.decimalOdds, 1) * 100) / 100;
      expect(combined).toBeGreaterThanOrEqual(COMBO_TARGET_MIN_ODDS);
      expect(combined).toBeLessThanOrEqual(COMBO_TARGET_MAX_ODDS);
      expect(combined).toBeGreaterThan(2);
    });

    it('never picks two legs from the same match', () => {
      const candidates = [
        makeCandidate('m1', 1.35, 0.72, { predictionId: 'm1-a', code: '1' }),
        makeCandidate('m1', 1.38, 0.7, { predictionId: 'm1-b', code: '2' }),
        makeCandidate('m2', 1.42, 0.68, { predictionId: 'm2-pick' }),
        makeCandidate('m3', 1.48, 0.64, { predictionId: 'm3-pick' }),
      ];
      const legs = selectBestThreeFoldLegs(candidates);
      expect(legs).toHaveLength(3);
      const ids = legs.map((l) => l.predictionId);
      expect(new Set(ids).size).toBe(3);
      expect(ids).toContain('m2-pick');
      expect(ids).toContain('m3-pick');
      expect(ids.filter((id) => id === 'm1-a' || id === 'm1-b')).toHaveLength(1);
    });

    it('prefers unstarted matches when enough unstarted legs are available', () => {
      const candidates = [
        makeCandidate('s1', 1.35, 0.74, { predictionId: 'started-1', startedRank: 1 }),
        makeCandidate('s2', 1.38, 0.72, { predictionId: 'started-2', startedRank: 1 }),
        makeCandidate('s3', 1.4, 0.7, { predictionId: 'started-3', startedRank: 1 }),
        makeCandidate('u1', 1.36, 0.71, { predictionId: 'unstarted-1', startedRank: 0 }),
        makeCandidate('u2', 1.44, 0.66, { predictionId: 'unstarted-2', startedRank: 0 }),
        makeCandidate('u3', 1.52, 0.63, { predictionId: 'unstarted-3', startedRank: 0 }),
      ];
      const legs = selectBestThreeFoldLegs(candidates);
      const ids = legs.map((l) => l.predictionId);
      expect(ids.sort()).toEqual(['unstarted-1', 'unstarted-2', 'unstarted-3'].sort());
    });

    it('avoids duplicate matchIds when input contains duplicate rows for one match', () => {
      const candidates = [
        makeCandidate('m1', 1.35, 0.72, { predictionId: 'dup-1' }),
        makeCandidate('m1', 1.35, 0.72, { predictionId: 'dup-2' }),
        makeCandidate('m2', 1.45, 0.66),
        makeCandidate('m3', 1.5, 0.62),
      ];
      const legs = selectBestThreeFoldLegs(candidates);
      const m1Selected = legs.filter((l) => l.predictionId.startsWith('dup-'));
      expect(m1Selected).toHaveLength(1);
      expect(legs).toHaveLength(3);
    });
  });
});

describe('Telegram daily digest', () => {
  const originalFetch = global.fetch;
  const originalBotToken = env.telegram.botToken;
  const originalChannelId = env.telegram.channelId;
  const originalFreeChannelId = env.telegram.freeChannelId;

  afterEach(() => {
    global.fetch = originalFetch;
    env.telegram.botToken = originalBotToken;
    env.telegram.channelId = originalChannelId;
    env.telegram.freeChannelId = originalFreeChannelId;
    resetTelegramBroadcastStateForTests();
  });

  function sampleDigestInput(): DailyDigestInput {
    const nowIso = new Date().toISOString();
    return {
      dateLabel: '2027-01-01',
      freePicks: [
        {
          league: 'Premier League',
          homeTeam: 'FreeOne & Sons',
          awayTeam: 'Away <One>',
          tip: 'Home Win',
          tipType: 'HOME_WIN',
          confidence: 88,
          code: '1',
          kickoff: '2027-01-01T14:15:00.000Z',
        },
        {
          league: 'La Liga',
          homeTeam: 'FreeTwo FC',
          awayTeam: 'Away Two',
          tip: 'Double Chance: X2',
          tipType: 'DOUBLE_CHANCE',
          confidence: 90,
          code: 'X2',
          kickoff: '2027-01-01T16:30:00.000Z',
        },
      ],
      combo: serializeDailyCombo(
        {
          footballDay: '2027-01-01',
          available: true,
          combinedOdds: 2.42,
          combinedProbability: 0.42,
          legs: [
            {
              predictionId: 'l1',
              isFree: true,
              league: 'L1',
              homeTeam: 'ComboLegOneHome',
              awayTeam: 'ComboLegOneAway',
              kickoff: nowIso,
              market: 'DOUBLE_CHANCE',
              code: '1X',
              tipType: 'DOUBLE_CHANCE',
              decimalOdds: 1.3,
              probability: 0.8,
              pickLabel: 'DC 1X',
            },
            {
              predictionId: 'l2',
              isFree: true,
              league: 'L2',
              homeTeam: 'ComboLegTwoHome',
              awayTeam: 'ComboLegTwoAway',
              kickoff: nowIso,
              market: '1X2',
              code: '1',
              tipType: 'HOME_WIN',
              decimalOdds: 1.6,
              probability: 0.62,
              pickLabel: 'Home Win',
            },
            {
              predictionId: 'l3',
              isFree: true,
              league: 'L3',
              homeTeam: 'ComboLegThreeSecret',
              awayTeam: 'ComboLegThreeSecretAway',
              kickoff: nowIso,
              market: 'DOUBLE_CHANCE',
              code: '1X',
              tipType: 'DOUBLE_CHANCE',
              decimalOdds: 1.2,
              probability: 0.83,
              pickLabel: 'DC 1X',
            },
          ],
        },
        false
      ),
      comboMatchups: [
        { homeTeam: 'ComboLegOneHome', awayTeam: 'ComboLegOneAway' },
        { homeTeam: 'ComboLegTwoHome', awayTeam: 'ComboLegTwoAway' },
        { homeTeam: 'ComboLegThreeSecret', awayTeam: 'ComboLegThreeSecretAway' },
      ],
      overallWinRate: 0.75,
      overallWins: 75,
      overallDecisive: 100,
      vipWinRate: 0.8,
      vipWins: 40,
      vipDecisive: 50,
      appUrl: TELEGRAM_APP_URL,
    };
  }

  it('builds teaser digest with matchups, confidence, combined odds and link without exposing picks', () => {
    const input = sampleDigestInput();
    const message = buildDailyDigestMessage(input);
    expect(message).toContain('အပိုင် ၃ ပွဲတွဲ မောင်း');
    expect(message).toContain('75.0%');
    expect(message).toContain('80.0%');
    expect(message).toContain('FreeOne &amp; Sons vs Away &lt;One&gt;');
    expect(message).not.toContain('Away <One>');
    expect(message).toContain('Premier League');
    expect(message).toContain('ယုံကြည်မှု 88%');
    expect(message).toContain('20:45 MMT');
    expect(message).toContain('23:00 MMT');

    expect(message).not.toContain('Home Win');
    expect(message).not.toContain('Double Chance');
    expect(message).not.toContain('X2');
    expect(message).not.toContain('1.6');
    expect(message).not.toContain('@ ');

    expect(message).toContain('စုစုပေါင်း Odds:');
    expect(message).toContain('2.42');
    expect(message).toContain(
      'ComboLegOneHome vs ComboLegOneAway — Leg 1 & 2: Free on Website'
    );
    expect(message).toContain(
      'ComboLegTwoHome vs ComboLegTwoAway — Leg 1 & 2: Free on Website'
    );
    expect(message).toContain(
      'ComboLegThreeSecret vs ComboLegThreeSecretAway — Leg 3: VIP Banker 🔒'
    );
    expect(message).toContain('အခမဲ့ အပြည့်အစုံ ကြည့်ရှုရန်');
    expect(message).toContain(TELEGRAM_APP_URL);

    const keyboard = buildDailyDigestKeyboard();
    expect(keyboard.inline_keyboard[0][0].url).toBe('https://football-tips-five.vercel.app');
  });

  it('never prints handicap or double chance free pick answers', () => {
    const input = sampleDigestInput();
    input.freePicks = [
      {
        league: 'Serie A',
        homeTeam: 'Fiorentina',
        awayTeam: 'Lazio',
        tip: 'Lazio 0-50',
        tipType: 'HANDICAP',
        confidence: 78,
        kickoff: '2027-01-01T18:30:00.000Z',
      },
      {
        league: 'Premier League',
        homeTeam: 'Arsenal',
        awayTeam: 'Everton',
        tip: 'Double Chance 1X',
        tipType: 'DOUBLE_CHANCE',
        code: '1X',
        confidence: 82,
        kickoff: '2027-01-01T12:00:00.000Z',
      },
    ];

    const message = buildDailyDigestMessage(input);
    expect(message).toContain('Fiorentina vs Lazio');
    expect(message).toContain('Serie A');
    expect(message).toContain('ယုံကြည်မှု 78%');
    expect(message).toContain('01:00 MMT');
    expect(message).toContain('18:30 MMT');
    expect(message).toContain('82%');
    expect(message).not.toContain('Lazio 0-50');
    expect(message).not.toContain('0-50');
    expect(message).not.toContain('Double Chance');
    expect(message).not.toContain('1X');
    expect(message).not.toContain('HANDICAP');
  });

  it('hides Live Track Record lines whenever win rate is below 60%', () => {
    const bothLow = sampleDigestInput();
    bothLow.overallWinRate = 0;
    bothLow.overallWins = 0;
    bothLow.overallDecisive = 3;
    bothLow.vipWinRate = 0.333;
    bothLow.vipWins = 1;
    bothLow.vipDecisive = 3;
    const lowMessage = buildDailyDigestMessage(bothLow);
    expect(lowMessage).not.toContain('Live Track Record');
    expect(lowMessage).not.toContain('0.0%');
    expect(lowMessage).not.toContain('33.3%');
    expect(lowMessage).not.toContain('(0/3)');

    const overallHigh = sampleDigestInput();
    overallHigh.overallWinRate = 0.75;
    overallHigh.vipWinRate = 0.45;
    overallHigh.vipWins = 9;
    overallHigh.vipDecisive = 20;
    const overallHighMsg = buildDailyDigestMessage(overallHigh);
    expect(overallHighMsg).toContain('Live Track Record');
    expect(overallHighMsg).toContain('75.0%');
    expect(overallHighMsg).not.toContain('45.0%');

    const vipHigh = sampleDigestInput();
    vipHigh.overallWinRate = 0.333;
    vipHigh.vipWinRate = 0.82;
    const vipHighMsg = buildDailyDigestMessage(vipHigh);
    expect(vipHighMsg).toContain('Live Track Record');
    expect(vipHighMsg).toContain('82.0%');
    expect(vipHighMsg).not.toContain('33.3%');

    const exactly60 = sampleDigestInput();
    exactly60.overallWinRate = 0.6;
    exactly60.vipWinRate = 0.4;
    const exactMsg = buildDailyDigestMessage(exactly60);
    expect(exactMsg).toContain('60.0%');
    expect(exactMsg).not.toContain('40.0%');
  });

  it('never leaks combo picks from serialized legs when comboMatchups is omitted', () => {
    const input = sampleDigestInput();
    delete input.comboMatchups;
    const message = buildDailyDigestMessage(input);
    expect(message).toContain('ComboLegOneHome vs ComboLegOneAway — Leg 1 & 2: Free on Website');
    expect(message).toContain('ComboLegTwoHome vs ComboLegTwoAway — Leg 1 & 2: Free on Website');
    expect(message).toContain('Leg 3: VIP Banker 🔒');
    expect(message).not.toContain('ComboLegThreeSecret');
    expect(message).not.toContain('DC 1X');
  });

  it('sends to TELEGRAM_CHANNEL_ID via Bot API and dedupes per football day', async () => {
    env.telegram.botToken = 'test-digest-token';
    env.telegram.channelId = '@vip_digest_channel';
    env.telegram.freeChannelId = '@fallback_free_channel';
    resetTelegramBroadcastStateForTests();

    const calls: Array<{ url: string; body: any }> = [];
    global.fetch = jest.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
      return { ok: true, json: async () => ({ ok: true }) } as unknown as Response;
    }) as unknown as typeof fetch;

    const now = new Date();
    const first = await broadcastDailySlateDigest({ now, force: false });
    expect(first).toEqual({ sent: true, skipped: false, channelId: '@vip_digest_channel' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.telegram.org/bottest-digest-token/sendMessage');
    expect(calls[0].body.chat_id).toBe('@vip_digest_channel');
    expect(calls[0].body.parse_mode).toBe('HTML');
    expect(calls[0].body.reply_markup.inline_keyboard[0][0].url).toBe(TELEGRAM_APP_URL);

    const second = await broadcastDailySlateDigest({ now, force: false });
    expect(second.sent).toBe(false);
    expect(second.skipped).toBe(true);
    expect(second.reason).toBe('already_sent_today');
    expect(calls).toHaveLength(1);
  });

  it('skips cleanly when token is missing without throwing', async () => {
    env.telegram.botToken = '';
    env.telegram.channelId = '';
    env.telegram.freeChannelId = '';
    resetTelegramBroadcastStateForTests();
    const spy = jest.fn();
    global.fetch = spy as unknown as typeof fetch;

    const result = await broadcastDailySlateDigest({ force: true });
    expect(result.sent).toBe(false);
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('telegram_not_configured');
    expect(spy).not.toHaveBeenCalled();
  });

  it('POST /broadcast-telegram returns channelId on success and Telegram error details on failure', async () => {
    const admin = await adminToken();
    env.telegram.botToken = 'test-digest-token';
    env.telegram.channelId = '@SPP369promocode';
    env.telegram.freeChannelId = '';
    resetTelegramBroadcastStateForTests();

    const guestRes = await request(app).post('/api/predictions/broadcast-telegram').send({});
    expect([401, 403]).toContain(guestRes.status);

    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({
        ok: false,
        error_code: 403,
        description: 'Forbidden: bot is not a member of the channel chat',
      }),
    })) as unknown as typeof fetch;

    const failRes = await request(app)
      .post('/api/predictions/broadcast-telegram')
      .set('Authorization', `Bearer ${admin}`)
      .send({ force: true });
    expect(failRes.status).toBe(200);
    expect(failRes.body.sent).toBe(false);
    expect(failRes.body.channelId).toBe('@SPP369promocode');
    expect(failRes.body.error).toContain('Forbidden: bot is not a member of the channel chat');

    resetTelegramBroadcastStateForTests();
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true }),
    })) as unknown as typeof fetch;

    const okRes = await request(app)
      .post('/api/predictions/broadcast-telegram')
      .set('Authorization', `Bearer ${admin}`)
      .send({ force: true });
    expect(okRes.status).toBe(200);
    expect(okRes.body.sent).toBe(true);
    expect(okRes.body.channelId).toBe('@SPP369promocode');
  });
});
