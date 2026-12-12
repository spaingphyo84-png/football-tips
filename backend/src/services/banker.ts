import { prisma } from '../lib/prisma';

/**
 * Flag the single highest-confidence pending pick of the current 12:00 PM MMT
 * cycle as the "Banker of the Day". Skipped (risky) picks are never bankers.
 *
 * Also marks top 1-2 VIP picks (confidence >= 80) in the current cycle as
 * Super Bankers. Super Banker is a VIP-only premium tag.
 */
export async function refreshBankerFlag(predictionIds?: string[]): Promise<string | null> {
  const baseWhere = {
    isSkipped: false,
    resultStatus: 'PENDING',
    match: { archivedAt: null },
  } as const;

  const scopedIds = predictionIds?.filter(Boolean) ?? [];
  let top = scopedIds.length
    ? await prisma.prediction.findFirst({
        where: { ...baseWhere, id: { in: scopedIds } },
        orderBy: [{ confidence: 'desc' }, { publishedAt: 'desc' }],
        select: { id: true },
      })
    : null;

  if (!top) {
    top = await prisma.prediction.findFirst({
      where: baseWhere,
      orderBy: [{ confidence: 'desc' }, { publishedAt: 'desc' }],
      select: { id: true },
    });
  }

  await prisma.prediction.updateMany({ where: { isBanker: true }, data: { isBanker: false } });
  if (top) {
    await prisma.prediction.update({ where: { id: top.id }, data: { isBanker: true } });
  }

  // Super banker: top 1-2 VIP pending picks with confidence >= 80 in active cycle.
  await prisma.prediction.updateMany({ where: { isSuperBanker: true }, data: { isSuperBanker: false } });
  const vipTop = await prisma.prediction.findMany({
    where: { ...baseWhere, isFree: false, confidence: { gte: 80 } },
    orderBy: [{ confidence: 'desc' }, { publishedAt: 'desc' }],
    take: 2,
    select: { id: true },
  });
  if (vipTop.length > 0) {
    await prisma.prediction.updateMany({
      where: { id: { in: vipTop.map((p) => p.id) } },
      data: { isSuperBanker: true },
    });
  }

  return top?.id ?? null;
}
