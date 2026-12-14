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

  it('does not demote an already-banked VIP confidence below 88 during tier shaping', () => {
    const assignments = planConfidenceTiers([
      { id: '1', confidence: 96, publishedAt: new Date() },
      { id: '2', confidence: 95, publishedAt: new Date() },
      { id: '3', confidence: 94, publishedAt: new Date() },
    ]);

    expect(assignments.filter((assignment) => !assignment.isFree)).toHaveLength(3);
    expect(assignments.every((assignment) => assignment.confidence >= 88)).toBe(true);
  });
});
