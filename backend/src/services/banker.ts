import { prisma } from '../lib/prisma';

const FREE_CONFIDENCE_MIN = 65;
const FREE_CONFIDENCE_MAX = 74;
const VIP_CONFIDENCE_MIN = 80;
const VIP_CONFIDENCE_MAX = 92;

export interface TierCandidate {
  id: string;
  confidence: number;
  publishedAt: Date;
  resultStatus?: string;
}

export interface TierAssignment {
  id: string;
  confidence: number;
  isFree: boolean;
}

function spreadConfidence(index: number, total: number, min: number, max: number): number {
  if (total <= 1) return max;
  const t = index / (total - 1);
  return Math.max(min, Math.min(max, Math.round(max - t * (max - min))));
}

/**
 * Strict confidence tiering for the current Football Day cycle.
 *
 * - Every pick is ranked by confidence DESC before anything else.
 * - All high-confidence picks (80-92) are VIP-only.
 * - Free picks are always capped below 75 (65-74).
 * - When no pick reaches 80, the strongest picks are promoted to VIP so the
 *   premium feed (and a daily Banker) still exists.
 */
export function planConfidenceTiers(candidates: TierCandidate[]): TierAssignment[] {
  // Stable sort keeps the original batch order for equal confidences while
  // still guaranteeing the highest confidence always ranks first.
  const ranked = [...candidates].sort((a, b) => b.confidence - a.confidence);
  if (!ranked.length) return [];

  const high = ranked.filter((candidate) => candidate.confidence >= VIP_CONFIDENCE_MIN);
  let vip: TierCandidate[];
  let free: TierCandidate[];

  if (high.length > 0) {
    vip = high;
    free = ranked.filter((candidate) => candidate.confidence < VIP_CONFIDENCE_MIN);
    // Tiny all-high batches still keep one public sample. It is capped to the
    // FREE range so no 75%+ pick is ever visible outside VIP.
    if (free.length === 0 && ranked.length === 2) {
      const demoted = vip.pop();
      if (demoted) free = [demoted];
    }
  } else {
    const vipCount = ranked.length === 1 ? 1 : Math.min(2, ranked.length - 1);
    vip = ranked.slice(0, vipCount);
    free = ranked.slice(vipCount);
  }

  const assignments: TierAssignment[] = [];
  vip.forEach((candidate, index) => {
    assignments.push({
      id: candidate.id,
      confidence: spreadConfidence(index, vip.length, VIP_CONFIDENCE_MIN, VIP_CONFIDENCE_MAX),
      isFree: false,
    });
  });
  free.forEach((candidate, index) => {
    assignments.push({
      id: candidate.id,
      confidence: spreadConfidence(index, free.length, FREE_CONFIDENCE_MIN, FREE_CONFIDENCE_MAX),
      isFree: true,
    });
  });

  return assignments;
}

async function loadActiveCandidates(): Promise<TierCandidate[]> {
  return prisma.prediction.findMany({
    where: { isSkipped: false, match: { archivedAt: null } },
    select: { id: true, confidence: true, publishedAt: true, resultStatus: true },
    // Latest first so equal-confidence picks favour the newest batch.
    orderBy: { publishedAt: 'desc' },
  });
}

/**
 * Enforce the confidence tier ranges and flag the single highest-confidence VIP
 * pick as both Banker of the Day and Super Banker. Returns the banker id.
 */
export async function refreshBankerFlag(_predictionIds?: string[]): Promise<string | null> {
  const candidates = await loadActiveCandidates();
  const assignments = planConfidenceTiers(candidates);
  const pendingIds = new Set(
    candidates
      .filter((candidate) => candidate.resultStatus === 'PENDING')
      .map((candidate) => candidate.id)
  );
  // Banker of the Day must be the top VIP pick that has not been settled yet.
  const bankerId =
    assignments.find((assignment) => !assignment.isFree && pendingIds.has(assignment.id))?.id ??
    null;

  await prisma.$transaction(async (tx) => {
    for (const assignment of assignments) {
      await tx.prediction.update({
        where: { id: assignment.id },
        data: { confidence: assignment.confidence, isFree: assignment.isFree },
      });
    }

    await tx.prediction.updateMany({
      where: { isBanker: true },
      data: { isBanker: false },
    });
    await tx.prediction.updateMany({
      where: { isSuperBanker: true },
      data: { isSuperBanker: false },
    });

    if (bankerId) {
      await tx.prediction.update({
        where: { id: bankerId },
        data: { isBanker: true, isSuperBanker: true },
      });
    }
  });

  return bankerId;
}
