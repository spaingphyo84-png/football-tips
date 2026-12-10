import { prisma } from '../lib/prisma';

/**
 * Flag the single highest-confidence pending pick of the current 12:00 PM MMT
 * cycle as the "Banker of the Day". Skipped (risky) picks are never bankers.
 *
 * Returns the prediction id that now holds the banker flag (if any).
 */
export async function refreshBankerFlag(): Promise<string | null> {
  const top = await prisma.prediction.findFirst({
    where: {
      isSkipped: false,
      resultStatus: 'PENDING',
      match: { archivedAt: null },
    },
    orderBy: [{ confidence: 'desc' }, { publishedAt: 'desc' }],
    select: { id: true },
  });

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
