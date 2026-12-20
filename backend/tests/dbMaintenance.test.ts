import { prisma } from '../src/lib/prisma';
import {
  runDbMaintenance,
  getDbStorageStats,
  PREDICTION_RETENTION_DAYS,
} from '../src/services/dbMaintenance';

function iso(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
}

describe('dbMaintenance', () => {
  it('prunes settled predictions older than the retention window and keeps fresh ones', async () => {
    const stamp = Date.now();

    const oldMatch = await prisma.match.create({
      data: {
        league: `Prune Old ${stamp}`,
        homeTeam: `Old Home ${stamp}`,
        awayTeam: `Old Away ${stamp}`,
        kickoff: new Date(iso(PREDICTION_RETENTION_DAYS + 5)),
      },
    });
    const freshMatch = await prisma.match.create({
      data: {
        league: `Prune Fresh ${stamp}`,
        homeTeam: `Fresh Home ${stamp}`,
        awayTeam: `Fresh Away ${stamp}`,
        kickoff: new Date(iso(1)),
      },
    });

    // Old settled prediction -> should be deleted.
    await prisma.prediction.create({
      data: {
        matchId: oldMatch.id,
        tipType: 'HOME_WIN',
        tip: 'Old settled',
        confidence: 70,
        analysis: 'x',
        resultStatus: 'WIN',
        settledAt: new Date(iso(PREDICTION_RETENTION_DAYS + 5)),
      },
    });
    // Fresh pending prediction -> should survive.
    await prisma.prediction.create({
      data: {
        matchId: freshMatch.id,
        tipType: 'HOME_WIN',
        tip: 'Fresh pending',
        confidence: 70,
        analysis: 'x',
        resultStatus: 'PENDING',
      },
    });

    const summary = await runDbMaintenance();

    expect(summary.predictionsDeleted).toBeGreaterThanOrEqual(1);

    const oldCount = await prisma.prediction.count({ where: { matchId: oldMatch.id } });
    expect(oldCount).toBe(0);
    const freshCount = await prisma.prediction.count({ where: { matchId: freshMatch.id } });
    expect(freshCount).toBe(1);
  });

  it('reports storage stats with row counts', async () => {
    const stats = await getDbStorageStats();
    expect(stats).toMatchObject({
      db: 'prisma-sqlite',
      matches: expect.any(Number),
      predictions: expect.any(Number),
      payments: expect.any(Number),
      users: expect.any(Number),
    });
  });
});