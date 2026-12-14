import {
  cleanMyanmarOddsRaw,
  normalizeMyanmarOddsRaw,
  parseMyanmarOdds,
  settleBodyHandicap,
  settleGoalTotal,
  settlePrediction,
} from '../src/utils/myanmarOdds';

describe('Myanmar odds normalization', () => {
  it('parses level "=" as 0/0', () => {
    expect(parseMyanmarOdds('=')).toEqual({ goalLine: 0, modifierPct: 0 });
  });

  it('parses 555Mix spaced formats', () => {
    expect(parseMyanmarOdds('= -85')).toEqual({ goalLine: 0, modifierPct: -0.85 });
    expect(parseMyanmarOdds('= +30')).toEqual({ goalLine: 0, modifierPct: 0.3 });
    expect(parseMyanmarOdds('1 -80')).toEqual({ goalLine: 1, modifierPct: -0.8 });
    expect(parseMyanmarOdds('1 +95')).toEqual({ goalLine: 1, modifierPct: 0.95 });
    expect(parseMyanmarOdds('2 +95')).toEqual({ goalLine: 2, modifierPct: 0.95 });
    expect(parseMyanmarOdds('  2   +95  ')).toEqual({ goalLine: 2, modifierPct: 0.95 });
  });

  it('treats compact, spaced, "=" and bare-sign formats the same', () => {
    for (const value of ['=-85', '= -85', '0-85', '-85', ' -85 ']) {
      expect(parseMyanmarOdds(value)).toEqual({ goalLine: 0, modifierPct: -0.85 });
    }
    expect(parseMyanmarOdds('=+30')).toEqual(parseMyanmarOdds('= +30'));
    expect(parseMyanmarOdds('1-80')).toEqual(parseMyanmarOdds('1 -80'));
    expect(parseMyanmarOdds('2+95')).toEqual(parseMyanmarOdds('2 +95'));
  });

  it('parses minus notation (favorite gives line, loses stake at exact line)', () => {
    expect(parseMyanmarOdds('1-50')).toEqual({ goalLine: 1, modifierPct: -0.5 });
    expect(parseMyanmarOdds('1-90')).toEqual({ goalLine: 1, modifierPct: -0.9 });
    expect(parseMyanmarOdds('1-100')).toEqual({ goalLine: 1, modifierPct: -1 });
    expect(parseMyanmarOdds('0-50')).toEqual({ goalLine: 0, modifierPct: -0.5 });
  });

  it('parses plus notation (over wins stake at exact total)', () => {
    expect(parseMyanmarOdds('2+30')).toEqual({ goalLine: 2, modifierPct: 0.3 });
    expect(parseMyanmarOdds('3+75')).toEqual({ goalLine: 3, modifierPct: 0.75 });
  });

  it('rejects invalid notation', () => {
    expect(parseMyanmarOdds('1.5')).toBeNull();
    expect(parseMyanmarOdds('abc')).toBeNull();
    expect(parseMyanmarOdds('1-150')).toBeNull();
    expect(parseMyanmarOdds('')).toBeNull();
    expect(parseMyanmarOdds(null)).toBeNull();
    expect(parseMyanmarOdds(150)).toBeNull();
  });

  it('cleans and normalizes raw odds without whitespace', () => {
    expect(cleanMyanmarOddsRaw('= -85')).toBe('=-85');
    expect(cleanMyanmarOddsRaw(' 1 -80 ')).toBe('1-80');
    expect(cleanMyanmarOddsRaw('2  +95')).toBe('2+95');
    expect(normalizeMyanmarOddsRaw('1 -80')).toBe('1-80');
    expect(normalizeMyanmarOddsRaw('= -85')).toBe('=-85');
    expect(normalizeMyanmarOddsRaw('1.5')).toBeNull();
    expect(normalizeMyanmarOddsRaw('')).toBeNull();
  });
});

describe('Body handicap settlement', () => {
  it('wins outright when margin exceeds the line', () => {
    expect(settleBodyHandicap('HOME', 1, -0.5, 2, 0)).toEqual({
      outcome: 'WIN',
      profitUnits: 1,
    });
  });

  it('loses the full stake when margin is below the line', () => {
    expect(settleBodyHandicap('HOME', 1, -0.5, 1, 1)).toEqual({
      outcome: 'LOSS',
      profitUnits: -1,
    });
  });

  it('applies the negative modifier at the exact line as a half loss', () => {
    expect(settleBodyHandicap('HOME', 1, -0.5, 2, 1)).toEqual({
      outcome: 'HALF_LOSS',
      profitUnits: -0.5,
    });
  });

  it('only loses the remaining juice on a full negative line (3-90 exact)', () => {
    expect(settleBodyHandicap('HOME', 3, -0.9, 4, 1)).toEqual({
      outcome: 'HALF_LOSS',
      profitUnits: -0.1,
    });
  });

  it('pushes on a -100 exact line', () => {
    expect(settleBodyHandicap('HOME', 1, -1, 2, 1)).toEqual({
      outcome: 'PUSH',
      profitUnits: 0,
    });
  });

  it('applies a positive modifier at the exact line as a half win', () => {
    expect(settleBodyHandicap('AWAY', 1, 0.3, 1, 2)).toEqual({
      outcome: 'HALF_WIN',
      profitUnits: 0.3,
    });
  });

  it('pushes on a level line draw', () => {
    expect(settleBodyHandicap('HOME', 0, 0, 1, 1)).toEqual({
      outcome: 'VOID',
      profitUnits: 0,
    });
  });
});

describe('Goal total settlement', () => {
  it('over wins outright above the line', () => {
    expect(settleGoalTotal('OVER', 2, 0.3, 2, 1)).toEqual({
      outcome: 'WIN',
      profitUnits: 1,
    });
  });

  it('over wins partial stake at the exact total as a half win', () => {
    expect(settleGoalTotal('OVER', 2, 0.3, 1, 1)).toEqual({
      outcome: 'HALF_WIN',
      profitUnits: 0.3,
    });
  });

  it('over loses below the line', () => {
    expect(settleGoalTotal('OVER', 2, 0.3, 1, 0)).toEqual({
      outcome: 'LOSS',
      profitUnits: -1,
    });
  });

  it('under loses partial stake at the exact total with a plus modifier', () => {
    expect(settleGoalTotal('UNDER', 2, 0.3, 1, 1)).toEqual({
      outcome: 'HALF_LOSS',
      profitUnits: -0.3,
    });
  });

  it('under wins below the line', () => {
    expect(settleGoalTotal('UNDER', 2, 0.3, 1, 0)).toEqual({
      outcome: 'WIN',
      profitUnits: 1,
    });
  });

  it('settles 3-90 Over at exactly 3 goals as a -0.10 loss', () => {
    expect(settleGoalTotal('OVER', 3, -0.9, 2, 1)).toEqual({
      outcome: 'HALF_LOSS',
      profitUnits: -0.1,
    });
  });

  it('settles 3-90 Under at exactly 3 goals as a +0.90 win', () => {
    expect(settleGoalTotal('UNDER', 3, -0.9, 2, 1)).toEqual({
      outcome: 'HALF_WIN',
      profitUnits: 0.9,
    });
  });

  it('settles 3+90 Over at exactly 3 goals as a +0.90 win', () => {
    expect(settleGoalTotal('OVER', 3, 0.9, 2, 1)).toEqual({
      outcome: 'HALF_WIN',
      profitUnits: 0.9,
    });
  });

  it('settles 3+90 Under at exactly 3 goals as a -0.90 loss', () => {
    expect(settleGoalTotal('UNDER', 3, 0.9, 2, 1)).toEqual({
      outcome: 'HALF_LOSS',
      profitUnits: -0.9,
    });
  });
});

describe('settlePrediction routing', () => {
  const base = {
    tipType: 'ASIAN_HANDICAP',
    bodyGoalLine: 1,
    bodyModifierPct: -0.5,
    bodySelection: 'HOME',
    goalGoalLine: null,
    goalModifierPct: null,
    goalTotalSide: null,
  };

  it('routes ASIAN_HANDICAP through the body market', () => {
    expect(settlePrediction(base, 3, 1)).toEqual({ outcome: 'WIN', profitUnits: 1 });
  });

  it('routes standard tips through win/loss', () => {
    expect(
      settlePrediction({ ...base, tipType: 'HOME_WIN' }, 2, 1)
    ).toEqual({ outcome: 'WIN', profitUnits: 1 });
    expect(
      settlePrediction({ ...base, tipType: 'BTTS_YES' }, 2, 0)
    ).toEqual({ outcome: 'LOSS', profitUnits: -1 });
  });

  it('returns VOID for incomplete ASIAN_HANDICAP data', () => {
    expect(
      settlePrediction({ ...base, bodySelection: null }, 2, 1)
    ).toEqual({ outcome: 'VOID', profitUnits: 0 });
  });
});
