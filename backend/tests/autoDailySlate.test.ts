import {
  spreadToMyanmarBody,
  totalToMyanmarGoal,
  convertConsensusToMyanmar,
  isMajorLeague,
  runAutoSlate,
  isTodaysSlateEmpty,
  getSlateSyncStatus,
  isHighEdgeFixture,
  canonicalMyanmarLine,
  resetLegacyOcrStats,
  countActiveFootballDayMatches,
  isTodaysSlateUnderTarget,
  SLATE_MIN_ACTIVE_MATCHES,
} from '../src/services/autoDailySlate';
import { yangonEspnDate, buildEspnScoreboardEndpoints } from '../src/services/marketConsensus';
import { parseMyanmarOdds } from '../src/utils/myanmarOdds';
import { prisma } from '../src/lib/prisma';
import type { MarketConsensus } from '../src/services/marketConsensus';
import { adminToken, app, createPrediction, request } from './helpers';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

function emptyApiResponse() {
  return {
    ok: true,
    text: async () => '',
    json: async () => ({}),
  } as unknown as Response;
}

function groqResponse(payload: unknown) {
  return {
    ok: true,
    text: async () =>
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(payload) } }],
      }),
  } as unknown as Response;
}

async function waitForAutoSyncIdle(): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (!getSlateSyncStatus().running) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('autoDailySlate', () => {
  describe('isMajorLeague', () => {
    it('recognizes top-tier leagues', () => {
      expect(isMajorLeague('Premier League')).toBe(true);
      expect(isMajorLeague('La Liga')).toBe(true);
      expect(isMajorLeague('Serie A')).toBe(true);
      expect(isMajorLeague('Bundesliga')).toBe(true);
      expect(isMajorLeague('Ligue 1')).toBe(true);
      expect(isMajorLeague('UEFA Champions League')).toBe(true);
      expect(isMajorLeague('Europa League')).toBe(true);
      expect(isMajorLeague('Championship')).toBe(true);
    });

    it('rejects minor leagues', () => {
      expect(isMajorLeague('Myanmar National League')).toBe(false);
      expect(isMajorLeague('Liga MX U20')).toBe(false);
    });
  });

  describe('spreadToMyanmarBody', () => {
    it('maps a level line to "="', () => {
      expect(spreadToMyanmarBody(0, 'HOME')).toEqual({
        bodyLine: '=',
        goalLine: 0,
        modifierPct: 0,
      });
    });

    it('maps a half-ball favorite line to integer line + modifier', () => {
      expect(spreadToMyanmarBody(1.5, 'HOME', false)).toEqual({
        bodyLine: '1-50',
        goalLine: 1,
        modifierPct: -50,
      });
    });

    it('maps underdog back to a plus line', () => {
      expect(spreadToMyanmarBody(0.5, 'HOME', true)).toEqual({
        bodyLine: '0+50',
        goalLine: 0,
        modifierPct: 50,
      });
    });

    it('returns null without a valid favorite side', () => {
      expect(spreadToMyanmarBody(1, null, false)).toBeNull();
    });
  });

  describe('totalToMyanmarGoal', () => {
    it('maps an Over 2.5 total to "2+50"', () => {
      expect(totalToMyanmarGoal(2.5, 'OVER')).toEqual({
        totalLine: '2+50',
        goalLine: 2,
        modifierPct: 50,
      });
    });

    it('maps an Under 3 total to "3-0"', () => {
      expect(totalToMyanmarGoal(3, 'UNDER')).toEqual({
        totalLine: '3-0',
        goalLine: 3,
        modifierPct: 0,
      });
    });

    it('returns null for an unknown side', () => {
      expect(totalToMyanmarGoal(2.5, null)).toBeNull();
    });
  });

  describe('canonicalMyanmarLine', () => {
    it('normalizes invalid level notation to "="', () => {
      expect(canonicalMyanmarLine('0=', '=')).toBe('=');
      expect(parseMyanmarOdds(canonicalMyanmarLine('0=', '='))).not.toBeNull();
    });

    it('keeps valid lines and rescues invalid fallbacks', () => {
      expect(canonicalMyanmarLine('1+30', '=')).toBe('1+30');
      expect(canonicalMyanmarLine(undefined, '0=')).toBe('=');
      expect(canonicalMyanmarLine(undefined, '2+50')).toBe('2+50');
    });
  });

  describe('convertConsensusToMyanmar', () => {
    const consensus: MarketConsensus = {
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      league: 'Premier League',
      kickoff: '2026-12-20T20:00:00Z',
      odds: {
        home: 1.6,
        draw: 3.8,
        away: 6.0,
        over: 1.8,
        under: 2.0,
        totalLine: 2.5,
        handicapLine: 1,
        handicapSide: 'HOME',
      },
      implied: {
        home: 0.62,
        draw: 0.26,
        away: 0.17,
        over: 0.55,
        under: 0.45,
        totalLine: 2.5,
        handicapLine: 1,
        handicapSide: 'HOME',
      },
      bookmakers: ['ESPN'],
      form: null,
      webSnippet: null,
      sources: ['ESPN'],
      notes: null,
    };

    it('derives a body line for the favorite and an over/under goal line', () => {
      const conv = convertConsensusToMyanmar(consensus);
      expect(conv.favoriteSide).toBe('HOME');
      expect(conv.body?.bodyLine).toBe('1-0');
      expect(conv.total?.totalLine).toBe('2+50');
    });

    it('returns empty when consensus is missing', () => {
      const conv = convertConsensusToMyanmar(null);
      expect(conv).toEqual({ favoriteSide: null, body: null, total: null });
    });
  });

  describe('runAutoSlate (no external network in test env)', () => {
    it('returns a summary without throwing when fixtures are empty', async () => {
      global.fetch = jest.fn().mockResolvedValue(emptyApiResponse());
      const output = await runAutoSlate(new Date('2026-12-20T10:00:00Z'));
      expect(output).toHaveProperty('summary');
      expect(output).toHaveProperty('items');
      expect(Array.isArray(output.items)).toBe(true);
      expect(output.summary).toMatchObject({
        fetched: expect.any(Number),
        alreadyPublished: expect.any(Number),
        analysed: 0,
      });
    });

    it('keeps real ESPN fixtures when the server clock is years out of sync', async () => {
      const payload = {
        day: { date: '2099-06-15' },
        events: [
          {
            date: '2099-06-15T19:00:00Z',
            status: { type: { state: 'pre', completed: false } },
            competitions: [
              {
                league: { name: 'Premier League' },
                status: { type: { state: 'pre', completed: false } },
                competitors: [
                  { homeAway: 'home', team: { displayName: 'Arsenal' } },
                  { homeAway: 'away', team: { displayName: 'Chelsea' } },
                ],
                odds: [],
              },
            ],
          },
        ],
      };
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
      } as unknown as Response);

      const output = await runAutoSlate(new Date('2001-01-01T00:00:00Z'));
      expect(output.summary.fetchedCount).toBeGreaterThan(0);
      expect(output.items).toEqual(
        expect.arrayContaining([expect.objectContaining({ homeTeam: 'Arsenal', awayTeam: 'Chelsea' })])
      );
      expect(output.items[0].published).toBe(true);
      expect(output.items[0].status).toBe('PUBLISHED');
      for (const item of output.items) {
        expect(typeof item.bodyOddsRaw).toBe('string');
        expect(typeof item.goalTotalRaw).toBe('string');
        expect(parseMyanmarOdds(item.bodyOddsRaw ?? '')).not.toBeNull();
        expect(parseMyanmarOdds(item.goalTotalRaw ?? '')).not.toBeNull();
      }
    });
  });

  describe('POST /api/predictions/auto-sync', () => {
    it('forbids unauthenticated requests', async () => {
      const res = await request(app).post('/api/predictions/auto-sync');
      expect(res.status).toBe(401);
    });

    it('starts in the background and returns immediately for an admin', async () => {
      global.fetch = jest.fn().mockResolvedValue(emptyApiResponse());
      const admin = await adminToken();
      const res = await request(app)
        .post('/api/predictions/auto-sync')
        .set('Authorization', `Bearer ${admin}`);
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({
        started: true,
        running: true,
        message: 'Auto-sync started in background. Refreshing slate...',
      });

      await waitForAutoSyncIdle();
      const status = getSlateSyncStatus();
      expect(status.running).toBe(false);
      expect(status.lastResult).toMatchObject({
        fetched: expect.any(Number),
        analysed: 0,
      });
    });
  });

  describe('mutex + slate status', () => {
    it('exposes an in-flight and last-run status snapshot', async () => {
      global.fetch = jest.fn().mockResolvedValue(emptyApiResponse());
      await runAutoSlate(new Date('2026-12-20T10:00:00Z'));
      const status = getSlateSyncStatus();
      expect(status.inFlight).toBe(false);
      expect(status.lastRunAt).not.toBeNull();
      expect(status.summary).not.toBeNull();
    });

    it('prevents concurrent runs via the in-flight lock', async () => {
      global.fetch = jest.fn().mockResolvedValue(emptyApiResponse());
      const firstPromise = runAutoSlate(new Date('2026-12-20T10:00:00Z'));
      // A second call that starts while the first is still awaiting resolves to
      // a "locked" result rather than starting a parallel chain.
      const second = await runAutoSlate(new Date('2026-12-20T10:00:00Z'));
      await firstPromise;
      expect(second.summary.locked).toBe(true);
      expect(getSlateSyncStatus().inFlight).toBe(false);
    });

    it('isTodaysSlateEmpty reflects whether any matches exist today', async () => {
      const empty = await isTodaysSlateEmpty(new Date('2026-12-20T10:00:00Z'));
      expect(typeof empty).toBe('boolean');
    });
  });

  describe('GET /api/admin/system-health', () => {
    it('forbids unauthenticated requests', async () => {
      const res = await request(app).get('/api/admin/system-health');
      expect(res.status).toBe(401);
    });

    it('returns DB stats, auto-sync and last-cleanup for an admin', async () => {
      const admin = await adminToken();
      const res = await request(app)
        .get('/api/admin/system-health')
        .set('Authorization', `Bearer ${admin}`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
      expect(res.body.db).toMatchObject({
        matches: expect.any(Number),
        predictions: expect.any(Number),
        payments: expect.any(Number),
        users: expect.any(Number),
      });
      expect(res.body.autoSync).toMatchObject({
        inFlight: expect.any(Boolean),
        lastRunAt: expect.anything(),
      });
      expect(res.body.dbMaintenance).toHaveProperty('lastRunAt');
    });
  });

  describe('win-rate quality gate (isHighEdgeFixture)', () => {
    function consensusFor(home: number, draw: number, away: number, handicapLine = 0): MarketConsensus {
      return {
        homeTeam: 'A',
        awayTeam: 'B',
        league: 'Premier League',
        kickoff: '2026-12-20T20:00:00Z',
        odds: { home, draw, away, over: null, under: null, totalLine: null, handicapLine: null, handicapSide: null },
        implied: { home, draw, away, over: null, under: null, totalLine: null, handicapLine, handicapSide: null },
        bookmakers: ['ESPN'],
        form: null,
        webSnippet: null,
        sources: ['ESPN'],
        notes: null,
      };
    }

    it('accepts a strong clear favourite with a wide edge over the draw', () => {
      expect(isHighEdgeFixture(consensusFor(0.62, 0.24, 0.14))).toBe(true);
    });

    it('rejects a coin-flip where no side clearly leads', () => {
      expect(isHighEdgeFixture(consensusFor(0.36, 0.32, 0.32))).toBe(false);
    });

    it('accepts a decisive large handicap even without a 1X2 blowout', () => {
      expect(isHighEdgeFixture(consensusFor(0.42, 0.28, 0.30, 1.25))).toBe(true);
    });

    it('rejects a null/empty consensus', () => {
      expect(isHighEdgeFixture(null)).toBe(false);
    });
  });

  describe('POST /api/predictions/auto-sync (cron token auth)', () => {
    it('does not allow an arbitrary bearer token', async () => {
      global.fetch = jest.fn().mockResolvedValue(emptyApiResponse());
      const res = await request(app)
        .post('/api/predictions/auto-sync')
        .set('Authorization', 'Bearer wrong-token');
      expect(res.status).toBe(401);
    });

    it('forbids unauthenticated requests', async () => {
      const res = await request(app).post('/api/predictions/auto-sync');
      expect(res.status).toBe(401);
    });
  });

  describe('POST /api/predictions/reset-legacy-ocr', () => {
    it('forbids unauthenticated requests', async () => {
      const res = await request(app).post('/api/predictions/reset-legacy-ocr');
      expect(res.status).toBe(401);
    });

    it('deletes pre-cycle settled data and preserves today\'s pending/live data', async () => {
      const admin = await adminToken();
      const stamp = Date.now();

      // Old (pre-today) match with a prediction -> should be removed.
      const oldMatch = await prisma.match.create({
        data: {
          league: `Legacy ${stamp}`,
          homeTeam: `Legacy Home ${stamp}`,
          awayTeam: `Legacy Away ${stamp}`,
          kickoff: new Date('2026-12-10T20:00:00Z'),
        },
      });
      await prisma.prediction.create({
        data: {
          matchId: oldMatch.id,
          tipType: 'HOME_WIN',
          tip: 'Legacy',
          confidence: 70,
          analysis: 'x',
          resultStatus: 'LOSS',
        },
      });

      // Today's live match -> must survive.
      const todayMatch = await prisma.match.create({
        data: {
          league: `Live ${stamp}`,
          homeTeam: `Live Home ${stamp}`,
          awayTeam: `Live Away ${stamp}`,
          kickoff: new Date(),
        },
      });

      const res = await request(app)
        .post('/api/predictions/reset-legacy-ocr')
        .set('Authorization', `Bearer ${admin}`);
      expect(res.status).toBe(200);
      expect(res.body.summary.resetMatches).toBeGreaterThanOrEqual(1);

      const oldCount = await prisma.prediction.count({ where: { matchId: oldMatch.id } });
      expect(oldCount).toBe(0);
      const todayCount = await prisma.prediction.count({ where: { matchId: todayMatch.id } });
      expect(todayCount).toBe(0); // no prediction was created on the live match
    });

    it('is exposed via a direct service call and is idempotent', async () => {
      const first = await resetLegacyOcrStats();
      const second = await resetLegacyOcrStats();
      expect(first).toHaveProperty('resetPredictions');
      expect(second.resetPredictions).toBeGreaterThanOrEqual(0);
    });
  });

  describe('global league + Yangon date coverage', () => {
    it('formats Asia/Yangon calendar dates as ESPN YYYYMMDD keys', () => {
      expect(yangonEspnDate(new Date('2026-12-22T05:29:00Z'))).toBe('20261222');
      expect(yangonEspnDate(new Date('2026-12-22T05:30:00Z'))).toBe('20261222');
      expect(yangonEspnDate(new Date('2026-12-22T17:30:00Z'))).toBe('20261223');
      expect(yangonEspnDate(new Date('2026-12-22T10:00:00Z'), 1)).toBe('20261223');
    });

    it('queries every league across no-date and today/tomorrow Yangon dates', () => {
      const now = new Date('2026-12-22T10:00:00Z');
      const endpoints = buildEspnScoreboardEndpoints(now);
      expect(endpoints.length).toBeGreaterThanOrEqual(100);
      expect(endpoints.filter((endpoint) => endpoint.dateKey === null).length).toBeGreaterThanOrEqual(37);
      expect(endpoints.filter((endpoint) => endpoint.dateKey === '20261222').length).toBeGreaterThanOrEqual(37);
      expect(endpoints.filter((endpoint) => endpoint.dateKey === '20261223').length).toBeGreaterThanOrEqual(37);
      expect(endpoints.some((endpoint) => endpoint.url.includes('eng.1/scoreboard?dates=20261222'))).toBe(true);
      expect(endpoints.some((endpoint) => endpoint.url.includes('soccer/all/scoreboard?dates=20261223'))).toBe(true);
    });
  });

  describe('active Football Day slate count', () => {
    it('reports fewer than 8 active picks when the day has a small slate', async () => {
      const admin = await adminToken();
      const stamp = Date.now();
      await createPrediction(admin, {
        league: `Small Slate ${stamp}`,
        homeTeam: `Small Home ${stamp}`,
        awayTeam: `Small Away ${stamp}`,
        kickoff: new Date().toISOString(),
        isFree: true,
      });
      const count = await countActiveFootballDayMatches();
      expect(count).toBeGreaterThanOrEqual(1);
      expect(typeof (await isTodaysSlateUnderTarget())).toBe('boolean');
      expect(SLATE_MIN_ACTIVE_MATCHES).toBe(8);
    });
  });

  describe('GET /api/predictions/cron-sync', () => {
    it('starts in the background publicly and throttles repeat pings with a mutex lock', async () => {
      global.fetch = jest.fn().mockResolvedValue(emptyApiResponse());
      const first = await request(app).get('/api/predictions/cron-sync');
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ ok: true, started: true, locked: false });

      const second = await request(app).get('/api/predictions/cron-sync');
      expect(second.status).toBe(200);
      expect(second.body).toMatchObject({ ok: true, started: false, locked: true });

      await waitForAutoSyncIdle();
      expect(getSlateSyncStatus().running).toBe(false);
    });
  });

  describe('auto-slate VIP cap and guaranteed FREE picks', () => {
    it('caps VIP at 3 and keeps remaining active matches FREE', async () => {
      const admin = await adminToken();
      const stamp = Date.now();
      const kickoff = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
      const events = Array.from({ length: 6 }, (_, index) => ({
        date: kickoff,
        status: { type: { state: 'pre', completed: false } },
        competitions: [
          {
            league: { name: 'Premier League' },
            status: { type: { state: 'pre', completed: false } },
            competitors: [
              { homeAway: 'home', team: { displayName: `Auto Home ${index} ${stamp}` } },
              { homeAway: 'away', team: { displayName: `Auto Away ${index} ${stamp}` } },
            ],
            odds: [],
          },
        ],
      }));

      global.fetch = jest.fn().mockImplementation((url: string) => {
        if (String(url).includes('api.groq.com')) {
          return Promise.resolve(
            groqResponse({
              tipType: 'HOME_WIN',
              tip: 'Home win',
              confidence: 90,
              analysis: 'Grounded analysis.',
              predictedScore: '2 - 0',
              recommendedPick: 'Back home',
            })
          );
        }
        if (String(url).includes('site.api.espn.com')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ events }),
          } as unknown as Response);
        }
        return Promise.resolve(emptyApiResponse());
      });

      const res = await request(app).post('/api/predictions/auto-sync').set('Authorization', `Bearer ${admin}`);
      expect(res.status).toBe(202);
      await waitForAutoSyncIdle();

      const feed = await request(app).get('/api/predictions');
      const slate = feed.body.predictions.filter((p: any) => p.match.league === 'Premier League');
      expect(slate.length).toBeGreaterThanOrEqual(6);
      expect(slate.filter((p: any) => !p.isFree).length).toBeLessThanOrEqual(3);
      expect(slate.filter((p: any) => p.isFree).length).toBeGreaterThanOrEqual(3);
    });
  });

  describe('canonical fixture deduplication against existing DB rows', () => {
    it('does not publish a canonical duplicate with different provider team names', async () => {
      const admin = await adminToken();
      const kickoff = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
      await createPrediction(admin, {
        league: 'Primeira Liga',
        homeTeam: 'Sporting Clube de Portugal',
        awayTeam: 'GD Estoril Praia',
        kickoff,
        isFree: true,
      });

      const events = [{
        date: kickoff,
        status: { type: { state: 'pre', completed: false } },
        competitions: [{
          league: { name: 'Primeira Liga' },
          status: { type: { state: 'pre', completed: false } },
          competitors: [
            { homeAway: 'home', team: { displayName: 'Sporting CP' } },
            { homeAway: 'away', team: { displayName: 'Estoril' } },
          ],
          odds: [],
        }],
      }];
      global.fetch = jest.fn().mockImplementation((url: string) =>
        String(url).includes('site.api.espn.com')
          ? Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ events }) } as unknown as Response)
          : Promise.resolve(emptyApiResponse())
      );

      const result = await runAutoSlate(new Date());
      expect(result.summary.alreadyPublished).toBeGreaterThanOrEqual(1);
      const dupes = await prisma.prediction.count({
        where: { match: { homeTeam: { contains: 'Sporting' }, awayTeam: { contains: 'Estoril' } } },
      });
      expect(dupes).toBe(1);
    });
  });
});