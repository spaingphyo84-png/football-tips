/**
 * Myanmar odds normalization and settlement.
 *
 * Notation is shared by Body (Asian handicap) and Goal Total markets.
 * The integer before "-" / "+" is the goal line; the trailing number is a
 * percentage modifier applied at the EXACT line (a stake adjustment, not a
 * standard Asian quarter-ball line shift).
 *
 * Real 555Mix formats (spaces may appear around the sign):
 *   "="      -> { goalLine: 0, modifierPct: 0 }      (level; draw = push/void)
 *   "= -85"  -> { goalLine: 0, modifierPct: -0.85 }  (same as "=-85" / "0-85" / "-85")
 *   "= +30"  -> { goalLine: 0, modifierPct: +0.30 }
 *   "1 -80"  -> { goalLine: 1, modifierPct: -0.80 }  (same as "1-80")
 *   "2 +95"  -> { goalLine: 2, modifierPct: +0.95 }
 */

export interface NormalizedMyanmarOdds {
  goalLine: number;
  modifierPct: number;
}

export type Outcome = 'WIN' | 'HALF_WIN' | 'LOSS' | 'HALF_LOSS' | 'PUSH' | 'VOID';

export interface Settlement {
  outcome: Outcome;
  profitUnits: number;
}

// Accepts: =, =-85, =+30, -85, +30, 0-85, 1-80, 2+95 (after whitespace stripped)
const ODDS_PATTERN = /^(=|\d{1,2})?([+-])(\d{1,3})$/;

/**
 * Parse a raw Myanmar odds string into `{ goalLine, modifierPct }`.
 * All whitespace is stripped before parsing, so "1 -80" / "= -85" are valid.
 * Returns null when the notation is invalid.
 */
export function parseMyanmarOdds(raw: unknown): NormalizedMyanmarOdds | null {
  if (typeof raw !== 'string') return null;
  const value = raw.replace(/\s+/g, '').trim();
  if (!value) return null;
  if (value === '=') return { goalLine: 0, modifierPct: 0 };

  const match = ODDS_PATTERN.exec(value);
  if (!match) return null;

  const lineToken = match[1];
  const goalLine = !lineToken || lineToken === '=' ? 0 : Number(lineToken);
  const percent = Number(match[3]);
  if (!Number.isInteger(goalLine) || goalLine < 0 || goalLine > 99) return null;
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) return null;

  const sign = match[2] === '-' ? -1 : 1;
  return {
    goalLine,
    modifierPct: sign * (percent / 100),
  };
}

/**
 * True when the raw value is valid Myanmar odds notation.
 */
export function isValidMyanmarOdds(raw: unknown): boolean {
  return parseMyanmarOdds(raw) !== null;
}

/**
 * Normalize a raw odds string for storage/display by removing all whitespace.
 * E.g. "= -85" -> "=-85", "1 -80" -> "1-80", "2 +95" -> "2+95".
 * Returns an empty string for non-string input.
 */
export function cleanMyanmarOddsRaw(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, '').trim();
}

/**
 * Normalize a raw odds string only when it is valid; otherwise return null.
 */
export function normalizeMyanmarOddsRaw(raw: unknown): string | null {
  if (!parseMyanmarOdds(raw)) return null;
  return cleanMyanmarOddsRaw(raw);
}

/**
 * Settle at the exact goal line using 555Mix / Myanmar juice rules.
 *
 * Plus juice is the underdog payout: at the exact line it wins that percentage
 * (e.g. `+90` -> +0.90). Minus juice is the favorite's discount: at the exact
 * line it only loses the remaining percentage (`-90` -> -0.10, `-50` -> -0.50,
 * `-100` -> 0.00 push). This is why `3-90` Over with exactly 3 goals is a
 * -0.10 loss, not -0.90.
 */
function roundedUnits(value: number): number {
  return Math.round(value * 100) / 100;
}

function settleAtLine(diff: number, modifierPct: number): Settlement {
  if (diff > 0) return { outcome: 'WIN', profitUnits: 1 };
  if (diff < 0) return { outcome: 'LOSS', profitUnits: -1 };
  if (modifierPct >= 1) return { outcome: 'WIN', profitUnits: roundedUnits(modifierPct) };
  if (modifierPct > 0) return { outcome: 'HALF_WIN', profitUnits: roundedUnits(modifierPct) };
  if (modifierPct <= -1) return { outcome: 'PUSH', profitUnits: 0 };
  if (modifierPct < 0) {
    return { outcome: 'HALF_LOSS', profitUnits: roundedUnits(-(1 + modifierPct)) };
  }
  return { outcome: 'VOID', profitUnits: 0 };
}

/**
 * Settle a Body/Asian handicap prediction.
 * `selection` is the backed side; the goal line is given away by that side.
 */
export function settleBodyHandicap(
  selection: 'HOME' | 'AWAY',
  goalLine: number,
  modifierPct: number,
  homeScore: number,
  awayScore: number
): Settlement {
  const selected = selection === 'HOME' ? homeScore : awayScore;
  const opponent = selection === 'HOME' ? awayScore : homeScore;
  const diff = selected - goalLine - opponent;
  return settleAtLine(diff, modifierPct);
}

/**
 * Settle a Goal Total (Over/Under) prediction using Myanmar notation.
 */
export function settleGoalTotal(
  side: 'OVER' | 'UNDER',
  goalLine: number,
  modifierPct: number,
  homeScore: number,
  awayScore: number
): Settlement {
  const total = homeScore + awayScore;
  if (side === 'OVER') {
    return settleAtLine(total - goalLine, modifierPct);
  }

  const diff = goalLine - total;
  // The stored modifier always describes the Over side. When it is negative,
  // Under owns the positive juice (`3-90` -> Under +0.90 at the exact line).
  if (modifierPct < 0) return settleAtLine(diff, -modifierPct);
  // When it is positive, Under owns the negative juice (`3+90` -> Under -0.90
  // at the exact line), which is a full-juice loss rather than the favorite's
  // reduced -0.10 exact-line loss.
  if (modifierPct > 0 && diff === 0) {
    return { outcome: 'HALF_LOSS', profitUnits: -roundedUnits(modifierPct) };
  }
  return settleAtLine(diff, -modifierPct);
}

export interface SettleablePrediction {
  tipType: string;
  bodyGoalLine: number | null;
  bodyModifierPct: number | null;
  bodySelection: string | null;
  goalGoalLine: number | null;
  goalModifierPct: number | null;
  goalTotalSide: string | null;
  specialDoubleChance?: string | null;
}

/**
 * Settle any prediction (standard or Myanmar-odds based) against a final score.
 */
export function settlePrediction(
  prediction: SettleablePrediction,
  homeScore: number,
  awayScore: number
): Settlement {
  const { tipType } = prediction;

  if (tipType === 'ASIAN_HANDICAP') {
    if (
      prediction.bodyGoalLine == null ||
      prediction.bodyModifierPct == null ||
      (prediction.bodySelection !== 'HOME' && prediction.bodySelection !== 'AWAY')
    ) {
      return { outcome: 'VOID', profitUnits: 0 };
    }
    return settleBodyHandicap(
      prediction.bodySelection,
      prediction.bodyGoalLine,
      prediction.bodyModifierPct,
      homeScore,
      awayScore
    );
  }

  if (tipType === 'OVER' || tipType === 'UNDER') {
    const line = prediction.goalGoalLine ?? 0;
    const modifier = prediction.goalModifierPct ?? 0;
    const side =
      prediction.goalTotalSide === 'UNDER' || tipType === 'UNDER' ? 'UNDER' : 'OVER';
    return settleGoalTotal(side, line, modifier, homeScore, awayScore);
  }

  switch (tipType) {
    case 'HOME_WIN':
      return decision(homeScore > awayScore);
    case 'DRAW':
      return decision(homeScore === awayScore);
    case 'AWAY_WIN':
      return decision(awayScore > homeScore);
    case 'BTTS_YES':
      return decision(homeScore > 0 && awayScore > 0);
    case 'BTTS_NO':
      return decision(homeScore === 0 || awayScore === 0);
    case 'DOUBLE_CHANCE': {
      const code = String(prediction.specialDoubleChance ?? '')
        .toUpperCase()
        .replace(/\s+/g, '');
      if (code.includes('12') || code.includes('HOMEORAWAY')) {
        return decision(homeScore !== awayScore);
      }
      const awaySide =
        code.includes('X2') ||
        (!code.includes('1X') && prediction.bodySelection === 'AWAY');
      return decision(awaySide ? awayScore >= homeScore : homeScore >= awayScore);
    }
    default:
      return { outcome: 'VOID', profitUnits: 0 };
  }
}

function decision(correct: boolean): Settlement {
  return correct
    ? { outcome: 'WIN', profitUnits: 1 }
    : { outcome: 'LOSS', profitUnits: -1 };
}
