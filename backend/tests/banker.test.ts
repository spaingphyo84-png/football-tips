import { planConfidenceTiers, planFrozenBankerFields } from '../src/services/banker';

describe('publish-time Banker freeze', () => {
  it('banks every non-skipped VIP pick at or above 88 and assigns stable order', () => {
    const frozen = planFrozenBankerFields(
      [
        { id: 'b', confidence: 92, isFree: false },
        { id: 'a', confidence: 88, isFree: false },
        { id: 'free', confidence: 95, isFree: true },
        { id: 'skipped', confidence: 90, isFree: false, isSkipped: true },
      ],
      5
    );

    expect(frozen).toEqual([
      { id: 'free', displayOrder: 5, isBanker: false, isSuperBanker: false },
      { id: 'b', displayOrder: 6, isBanker: true, isSuperBanker: false },
      { id: 'a', displayOrder: 7, isBanker: true, isSuperBanker: false },
    ]);
  });

  it('keeps VIP ultra-selective (top 2-3) and preserves banker-confidence for top VIP picks', () => {
    const assignments = planConfidenceTiers([
      { id: '1', confidence: 96, publishedAt: new Date() },
      { id: '2', confidence: 95, publishedAt: new Date() },
      { id: '3', confidence: 94, publishedAt: new Date() },
      { id: '4', confidence: 93, publishedAt: new Date() },
      { id: '5', confidence: 92, publishedAt: new Date() },
      { id: '6', confidence: 90, publishedAt: new Date() },
      { id: '7', confidence: 80, publishedAt: new Date() },
      { id: '8', confidence: 70, publishedAt: new Date() },
      { id: '9', confidence: 68, publishedAt: new Date() },
    ]);

    const vip = assignments.filter((assignment) => !assignment.isFree);
    const free = assignments.filter((assignment) => assignment.isFree);

    expect(vip).toHaveLength(3);
    expect(free).toHaveLength(6);
    expect(vip.every((assignment) => assignment.confidence >= 86)).toBe(true);
    expect(vip.every((assignment) => assignment.confidence <= 92)).toBe(true);
    expect(free.every((assignment) => assignment.confidence <= 74)).toBe(true);
    expect(free.every((assignment) => assignment.confidence >= 65)).toBe(true);
  });

  it('only promotes vipEligible picks into VIP slots', () => {
    const assignments = planConfidenceTiers([
      { id: 'a', confidence: 95, publishedAt: new Date(), vipEligible: false },
      { id: 'b', confidence: 93, publishedAt: new Date(), vipEligible: true },
      { id: 'c', confidence: 92, publishedAt: new Date(), vipEligible: true },
      { id: 'd', confidence: 70, publishedAt: new Date(), vipEligible: true },
      { id: 'e', confidence: 69, publishedAt: new Date(), vipEligible: true },
    ]);

    const vip = assignments.filter((assignment) => !assignment.isFree);
    expect(vip.map((item) => item.id)).toEqual(['b', 'c', 'd']);
    expect(assignments.find((item) => item.id === 'a')?.isFree).toBe(true);
  });
});
