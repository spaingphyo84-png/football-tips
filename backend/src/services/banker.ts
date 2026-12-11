import { prisma } from '../lib/prisma';

/**
 * Flag the single highest-confidence pending pick of the current 12:00 PM MMT
 * cycle as the "Banker of the Day". Skipped (risky) picks are never bankers.
 *
 * When `predictionIds` is supplied (e.g. a freshly published batch), the banker
 * is chosen from that batch so a new upload always has a banker even if older
 * picks remain in the cycle. Falls back to the whole cycle when the batch has no
 * eligible pick.
 *
 * Returns the prediction id that now holds the banker flag (if any).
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

  await prisma.prediction.updateMany({
    where: { isBanker: true },
    data: { isBanker: false },
  });

  if (!top) return null;

  await prisma.prediction.update({
    where: { id: top.id },
    data: { isBanker: true },
  });

  return top.id;
}
