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
import { serializeDailyCombo } from '../src/services/dailyCombo';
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
    expect(leg3.decimalOdds).toBeNull();
    expect(leg3.predictionId).toBeNull();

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

    const expectedCombined =
      Math.round(
        vipCombo.legs.reduce((acc: number, leg: any) => acc * leg.decimalOdds, 1) * 100
      ) / 100;
    expect(guestCombo.combinedOdds).toBe(expectedCombined);
    expect(vipCombo.combinedOdds).toBe(expectedCombined);

    expect(JSON.stringify(guestCombo.legs[2])).not.toContain(vipCombo.legs[2].homeTeam);
    expect(JSON.stringify(guestRoot.body.combo.legs[2])).not.toContain(vipCombo.legs[2].homeTeam);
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
    expect(serialized.combinedOdds).toBe(3.25);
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
        },
        {
          league: 'La Liga',
          homeTeam: 'FreeTwo FC',
          awayTeam: 'Away Two',
          tip: 'Double Chance: X2',
          tipType: 'DOUBLE_CHANCE',
          confidence: 90,
          code: 'X2',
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
      overallWinRate: 0.75,
      overallWins: 75,
      overallDecisive: 100,
      vipWinRate: 0.8,
      vipWins: 40,
      vipDecisive: 50,
      appUrl: TELEGRAM_APP_URL,
    };
  }

  it('builds escaped Burmese digest with free picks, locked leg 3 teaser, win rates and link', () => {
    const input = sampleDigestInput();
    const message = buildDailyDigestMessage(input);
    expect(message).toContain('အပိုင် ၃ ပွဲတွဲ မောင်း');
    expect(message).toContain('75.0%');
    expect(message).toContain('80.0%');
    expect(message).toContain('FreeOne &amp; Sons');
    expect(message).not.toContain('Away <One>');
    expect(message).toContain('ComboLegOneHome');
    expect(message).toContain('ComboLegTwoHome');
    expect(message).not.toContain('ComboLegThreeSecret');
    expect(message).toContain('VIP');
    expect(message).toContain(TELEGRAM_APP_URL);

    const keyboard = buildDailyDigestKeyboard();
    expect(keyboard.inline_keyboard[0][0].url).toBe('https://football-tips-five.vercel.app');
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
    expect(first).toEqual({ sent: true, skipped: false });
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
});
