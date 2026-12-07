/**
 * Myanmar odds normalization and settlement.
 *
 * Notation is shared by Body (Asian handicap) and Goal Total markets.
 * The integer before "-" / "+" is the goal line; the trailing number is a
 * percentage modifier applied at the EXACT line (a stake adjustment, not a
 * standard Asian quarter-ball line shift).
 *
 *   "="     -> { goalLine: 0, modifierPct: 0 }      (level; draw = push/void)
 *   "1-50"  -> { goalLine: 1, modifierPct: -0.50 }   (margin = 1 -> favorite loses 50% stake)
 *   "2+30"  -> { goalLine: 2, modifierPct: +0.30 }   (total = 2 -> over wins 30% stake)
 */

export interface NormalizedMyanmarOdds {
  goalLine: number;
  modifierPct: number;
}

export type Outcome = 'WIN' | 'LOSS' | 'PUSH' | 'VOID';

export interface Settlement {
  outcome: Outcome;
  profitUnits: number;
}

const ODDS_PATTERN = /^(\d{1,2})([+-])(\d{1,3})$/;

/**
 * Parse a raw Myanmar odds string into `{ goalLine, modifierPct }`.
 * Returns null when the notation is invalid.
 */
export function parseMyanmarOdds(raw: unknown): NormalizedMyanmarOdds | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value === '=') return { goalLine: 0, modifierPct: 0 };

  const match = ODDS_PATTERN.exec(value);
  if (!match) return null;

  const goalLine = Number(match[1]);
  const percent = Number(match[3]);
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

function settleAtLine(diff: number, modifierPct: number): Settlement {
  if (diff > 0) return { outcome: 'WIN', profitUnits: 1 };
  if (diff < 0) return { outcome: 'LOSS', profitUnits: -1 };
  if (modifierPct > 0) return { outcome: 'WIN', profitUnits: modifierPct };
  if (modifierPct < 0) return { outcome: 'LOSS', profitUnits: modifierPct };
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
  const diff = side === 'OVER' ? total - goalLine : goalLine - total;
  const modifier = side === 'OVER' ? modifierPct : -modifierPct;
  return settleAtLine(diff, modifier);
}

export interface SettleablePrediction {
  tipType: string;
  bodyGoalLine: number | null;
  bodyModifierPct: number | null;
  bodySelection: string | null;
  goalGoalLine: number | null;
  goalModifierPct: number | null;
  goalTotalSide: string | null;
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
    default:
      return { outcome: 'VOID', profitUnits: 0 };
  }
}

function decision(correct: boolean): Settlement {
  return correct
    ? { outcome: 'WIN', profitUnits: 1 }
    : { outcome: 'LOSS', profitUnits: -1 };
}
