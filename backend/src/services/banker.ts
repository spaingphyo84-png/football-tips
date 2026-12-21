const FREE_CONFIDENCE_MIN = 65;
const FREE_CONFIDENCE_MAX = 74;
const VIP_CONFIDENCE_MIN = 85;
const VIP_CONFIDENCE_MAX = 92;

/**
 * Any VIP pick at or above this confidence is a Banker Pick. Banker badges are
 * frozen when the match is published and are never recalculated afterwards.
 */
export const BANKER_CONFIDENCE_MIN = 88;

export interface TierCandidate {
  id: string;
  confidence: number;
  publishedAt: Date;
  resultStatus?: string;
  vipEligible?: boolean;
}

export interface TierAssignment {
  id: string;
  confidence: number;
  isFree: boolean;
}

export interface PublishTierState {
  id: string;
  confidence: number;
  isFree: boolean;
  isSkipped?: boolean;
}

export interface FrozenBankerFields {
  id: string;
  displayOrder: number;
  isBanker: boolean;
  isSuperBanker: boolean;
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
 * - VIP is ultra-selective: only the top 2-3 consensus-aligned picks (86-92).
 * - All remaining picks are FREE and always capped below 75 (65-74).
 * - This keeps VIP exclusive and high-accuracy.
 */
export function planConfidenceTiers(candidates: TierCandidate[]): TierAssignment[] {
  // Stable sort keeps the original batch order for equal confidences while
  // still guaranteeing the highest confidence always ranks first.
  const ranked = [...candidates].sort((a, b) => b.confidence - a.confidence);
  if (!ranked.length) return [];

  const eligible = ranked.filter((candidate) => candidate.vipEligible !== false);
  const desiredVip = eligible.length >= 4 ? 3 : 2;
  // VIP is ultra-selective: top 2-3 high-conviction picks (max 3).
  const vipCount = eligible.length <= 1 ? eligible.length : Math.min(desiredVip, eligible.length);
  // Always keep at least 1 free pick when there is more than 1 match.
  const safeVipCount = ranked.length > 1 ? Math.min(vipCount, ranked.length - 1) : vipCount;
  const vip = eligible.slice(0, safeVipCount);
  const vipIds = new Set(vip.map((candidate) => candidate.id));
  const free = ranked.filter((candidate) => !vipIds.has(candidate.id));

  const assignments: TierAssignment[] = [];
  vip.forEach((candidate, index) => {
    const spread = spreadConfidence(
      index,
      vip.length,
      VIP_CONFIDENCE_MIN,
      VIP_CONFIDENCE_MAX
    );
    assignments.push({
      id: candidate.id,
      // Never demote an already-Banker-confidence VIP below 88 just because it
      // shares a batch with even stronger picks. The badge is based on the
      // final stored value, so this keeps every eligible pick banked.
      confidence:
        candidate.confidence >= BANKER_CONFIDENCE_MIN
          ? Math.max(BANKER_CONFIDENCE_MIN, spread)
          : spread,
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

/**
 * Build the immutable publish-time banker fields for a batch of new picks.
 *
 * Every VIP pick with confidence >= 88 gets `isBanker: true`. `displayOrder`
 * follows confidence DESC only on the first publish, then never changes, so a
 * settled/lost pick can never swap positions or hand its badge to another pick.
 */
export function planFrozenBankerFields(
  published: PublishTierState[],
  startOrder: number
): FrozenBankerFields[] {
  const eligible = published.filter((prediction) => !prediction.isSkipped);
  const ranked = [...eligible].sort(
    (a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id)
  );

  return ranked.map((prediction, index) => ({
    id: prediction.id,
    displayOrder: startOrder + index,
    isBanker:
      !prediction.isFree && prediction.confidence >= BANKER_CONFIDENCE_MIN,
    isSuperBanker: false,
  }));
}

/**
 * Persist banker badges and display order for newly published picks only.
 *
 * This runs at publish time (inside the publish transaction when possible) and
 * must never be called from page reads, settlement jobs, or the archive job.
 * Existing picks are left untouched so their order and badge stay immutable.
 */
export async function freezePublishFields(
  client: any,
  published: PublishTierState[]
): Promise<FrozenBankerFields[]> {
  const eligible = published.filter((prediction) => !prediction.isSkipped);
  if (!eligible.length) return [];

  const aggregate = await client.prediction.aggregate({
    _max: { displayOrder: true },
  });
  const startOrder = (aggregate?._max?.displayOrder ?? 0) + 1;
  const frozen = planFrozenBankerFields(eligible, startOrder);

  for (const fields of frozen) {
    await client.prediction.update({
      where: { id: fields.id },
      data: fields,
    });
  }

  return frozen;
}

/**
 * @deprecated Banker badges are frozen at publish time. This no-op is kept so
 * older imports keep compiling; it must never reassign a badge or display order.
 */
export async function refreshBankerFlag(_predictionIds?: string[]): Promise<null> {
  return null;
}
