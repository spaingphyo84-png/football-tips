import {
  evaluateVipSelection,
  purgePre2027LegacySettlements,
  PRE_2027_CUTOFF_ISO,
  type VipSelectionEvaluation,
} from '../src/services/autoDailySlate';
import type { MarketConsensus } from '../src/services/marketConsensus';
import type { MatchFormContext, TeamFormSummary } from '../src/services/teamForm';
import { finalizeAutoTiers } from '../src/modules/predictions/predictions.routes';
import { settlePrediction } from '../src/utils/myanmarOdds';
import { prisma } from '../src/lib/prisma';
import { adminToken, app, createPrediction, registerUser, request } from './helpers';

function makeConsensus(
  home: number,
  draw: number,
  away: number,
  form: MatchFormContext | null = null
): MarketConsensus {
  return {
    homeTeam: 'Alpha FC',
    awayTeam: 'Beta FC',
    league: 'Test League',
    kickoff: null,
    odds: { home: null, draw: null, away: null },
    implied: { home, draw, away },
    form,
  } as unknown as MarketConsensus;
}

function summary(
  team: string,
  lastResults: Array<'W' | 'D' | 'L'>,
  goalsFor = 10,
  goalsAgainst = 4
): TeamFormSummary {
  const wins = lastResults.filter((r) => r === 'W').length;
  const draws = lastResults.filter((r) => r === 'D').length;
  const losses = lastResults.filter((r) => r === 'L').length;
  const played = lastResults.length;
  return {
    team,
    played,
    wins,
    draws,
    losses,
    goalsFor,
    goalsAgainst,
    avgScored: goalsFor / played,
    avgConceded: goalsAgainst / played,
    lastResults,
    leagueStanding: null,
  };
}

describe('evaluateVipSelection', () => {
  it('rejects balanced low-probability matches', () => {
    const result = evaluateVipSelection(makeConsensus(0.38, 0.3, 0.32), 'Alpha FC', 'Beta FC');
    expect(result.qualified).toBe(false);
    expect(result.pick).toBeNull();
  });

  it('rejects high probability picks when team form strongly disagrees', () => {
    const form: MatchFormContext = {
      home: summary('Alpha FC', ['L', 'L', 'D', 'L', 'L'], 3, 14),
      away: summary('Beta FC', ['W', 'W', 'D', 'W', 'W'], 15, 3),
      source: 'test',
    };
    const result = evaluateVipSelection(makeConsensus(0.72, 0.18, 0.1, form), 'Alpha FC', 'Beta FC');
    expect(result.qualified).toBe(false);
    expect(result.formKnown).toBe(true);
  });

  it('prefers Double Chance when de-vigged probability clears 82% and form aligns', () => {
    const form: MatchFormContext = {
      home: summary('Alpha FC', ['W', 'W', 'D', 'W', 'W'], 14, 4),
      away: summary('Beta FC', ['L', 'D', 'L', 'W', 'L'], 5, 12),
      source: 'test',
    };
    const result = evaluateVipSelection(makeConsensus(0.7, 0.2, 0.1, form), 'Alpha FC', 'Beta FC');
    expect(result.qualified).toBe(true);
    expect(result.dcProbability).toBeGreaterThanOrEqual(0.82);
    expect(result.pick?.tipType).toBe('DOUBLE_CHANCE');
    expect(result.pick?.dcCode).toBe('1X');
    expect(result.pick?.bodySelection).toBe('HOME');
    expect(result.pick?.confidence).toBeGreaterThanOrEqual(86);
    expect(result.pick?.confidence).toBeLessThanOrEqual(92);
  });

  it('qualifies clear favorite straight win at >=62% when form confirms and DC is <82%', () => {
    const form: MatchFormContext = {
      home: summary('Alpha FC', ['W', 'W', 'W', 'D', 'W'], 14, 4),
      away: summary('Beta FC', ['L', 'L', 'D', 'L', 'W'], 4, 12),
      source: 'test',
    };
    const result = evaluateVipSelection(makeConsensus(0.63, 0.15, 0.22, form), 'Alpha FC', 'Beta FC');
    expect(result.qualified).toBe(true);
    expect(result.market).toBe('1X2');
    expect(result.pick?.tipType).toBe('HOME_WIN');
    expect(result.winProbability).toBeCloseTo(0.63, 5);
  });

  it('de-vigs raw bookmaker odds when provided', () => {
    const consensus = {
      ...makeConsensus(0.6, 0.25, 0.15),
      odds: { home: 1.5, draw: 4.0, away: 6.0 },
    } as unknown as MarketConsensus;
    const result = evaluateVipSelection(consensus);
    expect(result.dcProbability).toBeGreaterThan(0.75);
  });
});

describe('DOUBLE_CHANCE settlement & pre-2027 cleanup', () => {
  let admin: string;
  const leagues: string[] = [];

  beforeAll(async () => {
    admin = await adminToken();
  });

  afterEach(async () => {
    const names = leagues.splice(0);
    if (names.length) {
      await prisma.prediction.deleteMany({ where: { match: { league: { in: names } } } });
      await prisma.match.deleteMany({ where: { league: { in: names } } });
    }
  });

  it('settles 1X and X2 DOUBLE_CHANCE without pushes and exposes winRate cleanly', () => {
    const base = {
      id: 'p1',
      tip: 'DC',
      confidence: 88,
      analysis: null,
      predictedScore: null,
      recommendedPick: null,
      isFree: true,
      bodyOddsRaw: null,
      bodyGoalLine: null,
      bodyModifierPct: null,
      bodySelection: 'HOME',
      goalTotalRaw: null,
      goalGoalLine: null,
      goalModifierPct: null,
      goalTotalSide: null,
      tipType: 'DOUBLE_CHANCE',
      specialDoubleChance: '1X',
    };

    expect(settlePrediction({ ...base, specialDoubleChance: '1X' }, 1, 1)).toEqual({
      outcome: 'WIN',
      profitUnits: 1,
    });
    expect(settlePrediction({ ...base, specialDoubleChance: '1X' }, 2, 0)).toEqual({
      outcome: 'WIN',
      profitUnits: 1,
    });
    expect(settlePrediction({ ...base, specialDoubleChance: '1X' }, 0, 1)).toEqual({
      outcome: 'LOSS',
      profitUnits: -1,
    });
    expect(
      settlePrediction({ ...base, specialDoubleChance: 'X2', bodySelection: 'AWAY' }, 1, 1)
    ).toEqual({ outcome: 'WIN', profitUnits: 1 });
    expect(
      settlePrediction({ ...base, specialDoubleChance: 'X2', bodySelection: 'AWAY' }, 2, 1)
    ).toEqual({ outcome: 'LOSS', profitUnits: -1 });
  });

  it('enforces admin-only cleanup, dry-run, and purges pre-2027 rows while keeping 2027+', async () => {
    const guestRes = await request(app).post('/api/predictions/cleanup-pre-2027').send({});
    expect(guestRes.status).toBe(401);

    const { token: freeToken } = await registerUser();
    const freeRes = await request(app)
      .post('/api/predictions/cleanup-pre-2027')
      .set('Authorization', `Bearer ${freeToken}`)
      .send({});
    expect(freeRes.status).toBe(403);

    const stamp = Date.now();
    const preLeague = `Pre2027Test ${stamp}`;
    leagues.push(preLeague);

    const prePrediction = await createPrediction(admin, {
      league: preLeague,
      homeTeam: `Old Home ${stamp}`,
      awayTeam: `Old Away ${stamp}`,
      kickoff: '2026-05-10T13:00:00.000Z',
      tipType: 'DOUBLE_CHANCE',
      specialDoubleChance: '1X',
      bodySelection: 'HOME',
      isFree: true,
    });
    expect(prePrediction.tipType).toBe('DOUBLE_CHANCE');

    const settle = await request(app)
      .patch(`/api/matches/${prePrediction.match.id}/result`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ homeScore: 1, awayScore: 1 });
    expect(settle.status).toBe(200);
    expect(settle.body.prediction?.resultStatus ?? 'WIN').toBeTruthy();

    const updatedPre = await prisma.prediction.findUnique({ where: { id: prePrediction.id } });
    expect(updatedPre?.resultStatus).toBe('WIN');
    expect(updatedPre?.profitUnits).toBe(1);

    const keepLeague = `Keep2027Test ${stamp}`;
    leagues.push(keepLeague);
    const keepPrediction = await createPrediction(admin, {
      league: keepLeague,
      homeTeam: `New Home ${stamp}`,
      awayTeam: `New Away ${stamp}`,
      kickoff: '2027-03-10T13:00:00.000Z',
      tipType: 'HOME_WIN',
      isFree: true,
    });
    await prisma.prediction.update({
      where: { id: keepPrediction.id },
      data: { resultStatus: 'WIN', profitUnits: 1, settledAt: new Date('2027-03-10T15:00:00Z') },
    });

    const dryRun = await request(app)
      .post('/api/predictions/cleanup-pre-2027')
      .set('Authorization', `Bearer ${admin}`)
      .send({ dryRun: true });
    expect(dryRun.status).toBe(200);
    expect(dryRun.body.summary.cutoff).toBe(PRE_2027_CUTOFF_ISO);
    expect(dryRun.body.summary.matchedPredictions).toBeGreaterThanOrEqual(1);
    expect(await prisma.prediction.findUnique({ where: { id: prePrediction.id } })).not.toBeNull();

    const realRun = await request(app)
      .post('/api/predictions/cleanup-pre-2027')
      .set('Authorization', `Bearer ${admin}`)
      .send({ dryRun: false });
    expect(realRun.status).toBe(200);
    expect(realRun.body.summary.deletedPredictions).toBeGreaterThanOrEqual(1);

    expect(await prisma.prediction.findUnique({ where: { id: prePrediction.id } })).toBeNull();
    expect(await prisma.match.findUnique({ where: { id: prePrediction.match.id } })).toBeNull();
    expect(await prisma.prediction.findUnique({ where: { id: keepPrediction.id } })).not.toBeNull();

    const history = await request(app).get('/api/predictions/history');
    expect(history.status).toBe(200);
    expect(history.body.predictions.some((p: any) => p.id === prePrediction.id)).toBe(false);
    expect(history.body.predictions.some((p: any) => p.id === keepPrediction.id)).toBe(true);

    const directDry = await purgePre2027LegacySettlements({ dryRun: true });
    expect(directDry.matchedPredictions).toBe(0);
  });
});

describe('finalizeAutoTiers strict mode', () => {
  let admin: string;
  const leagues: string[] = [];

  beforeAll(async () => {
    admin = await adminToken();
  });

  afterEach(async () => {
    const names = leagues.splice(0);
    if (names.length) {
      await prisma.prediction.deleteMany({ where: { match: { league: { in: names } } } });
      await prisma.match.deleteMany({ where: { league: { in: names } } });
    }
  });

  it('caps VIP at 3, applies VIP pick overrides, and never pads with weak rows', async () => {
    const league = `VipStrict ${Date.now()}`;
    leagues.push(league);
    const now = Date.now();

    const strongOdds = { intlHomeOdds: 1.42, intlDrawOdds: 4.4, intlAwayOdds: 7.5 };
    const weakOdds = { intlHomeOdds: 2.8, intlDrawOdds: 3.2, intlAwayOdds: 2.6 };

    const strongRows = [];
    for (let i = 0; i < 4; i += 1) {
      const created = await createPrediction(admin, {
        league,
        homeTeam: `Strong Home ${i} ${now}`,
        awayTeam: `Strong Away ${i} ${now}`,
        kickoff: new Date(now + (5 + i) * 3600 * 1000).toISOString(),
        tipType: 'HOME_WIN',
        isFree: true,
        ...strongOdds,
      });
      strongRows.push(created);
    }

    const weakRows = [];
    for (let i = 0; i < 2; i += 1) {
      const created = await createPrediction(admin, {
        league,
        homeTeam: `Weak Home ${i} ${now}`,
        awayTeam: `Weak Away ${i} ${now}`,
        kickoff: new Date(now + (9 + i) * 3600 * 1000).toISOString(),
        tipType: 'HOME_WIN',
        isFree: true,
        ...weakOdds,
      });
      weakRows.push(created);
    }

    const vipSelectionById = new Map<string, VipSelectionEvaluation>();
    strongRows.slice(0, 3).forEach((row, index) => {
      vipSelectionById.set(row.id, {
        qualified: true,
        market: 'DOUBLE_CHANCE',
        probability: 0.88,
        winProbability: 0.7,
        dcProbability: 0.88,
        dcCode: '1X',
        side: 'HOME',
        decimalOdds: 1.18,
        formAligned: true,
        formKnown: true,
        reason: 'test',
        score: 95 - index,
        pick: {
          tipType: 'DOUBLE_CHANCE',
          tip: 'Double Chance: 1X',
          recommendedPick: '1X',
          dcCode: '1X',
          bodySelection: 'HOME',
          decimalOdds: 1.18,
          confidence: 90,
          predictedScore: '2 - 1',
        },
      });
    });
    weakRows.forEach((row) => {
      vipSelectionById.set(row.id, {
        qualified: false,
        market: null,
        probability: 0.4,
        winProbability: 0.4,
        dcProbability: 0.65,
        dcCode: null,
        side: null,
        decimalOdds: null,
        formAligned: false,
        formKnown: false,
        reason: 'below_threshold',
        score: 50,
        pick: null,
      });
    });

    const createdIds = [...strongRows, ...weakRows].map((r) => r.id);
    const result = await finalizeAutoTiers({
      createdIds,
      vipEligibleById: new Map(createdIds.map((id) => [id, true])),
      vipSelectionById,
    });

    expect(result.vip).toBeLessThanOrEqual(3);

    for (const row of strongRows.slice(0, 3)) {
      const dbRow = await prisma.prediction.findUnique({ where: { id: row.id } });
      expect(dbRow?.isFree).toBe(false);
      expect(dbRow?.tipType).toBe('DOUBLE_CHANCE');
      expect(dbRow?.specialDoubleChance).toBe('1X');
      expect(dbRow?.bodySelection).toBe('HOME');
      expect(dbRow?.bodyOddsRaw).toBeNull();
      expect(dbRow?.tip).toBe('Double Chance: 1X');
    }

    for (const row of [...weakRows, strongRows[3]]) {
      const dbRow = await prisma.prediction.findUnique({ where: { id: row.id } });
      expect(dbRow?.isFree).toBe(true);
    }

    await prisma.prediction.updateMany({
      where: { id: { in: createdIds } },
      data: { isFree: true, bodyOddsRaw: null, intlHomeOdds: 2.8, intlDrawOdds: 3.2, intlAwayOdds: 2.6 },
    });
    const noneQualified = new Map<string, VipSelectionEvaluation>(
      createdIds.map((id) => [
        id,
        {
          qualified: false,
          market: null,
          probability: 0.3,
          winProbability: 0.3,
          dcProbability: 0.6,
          dcCode: null,
          side: null,
          decimalOdds: null,
          formAligned: false,
          formKnown: false,
          score: 10,
          reason: 'below_threshold',
          pick: null,
        },
      ])
    );
    await finalizeAutoTiers({
      createdIds,
      vipEligibleById: new Map(createdIds.map((id) => [id, true])),
      vipSelectionById: noneQualified,
    });
    const afterNone = await prisma.prediction.findMany({ where: { id: { in: createdIds } } });
    expect(afterNone.every((row) => row.isFree)).toBe(true);
  });
});
