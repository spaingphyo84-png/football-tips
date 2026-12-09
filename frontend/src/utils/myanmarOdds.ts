/**
 * Myanmar odds parsing/normalization shared by the admin UI.
 *
 * 555Mix notation (Body handicap and Goal Total use the same format):
 *   "="      -> { goalLine: 0, modifierPct: 0 }
 *   "= -85"  -> { goalLine: 0, modifierPct: -0.85 }
 *   "= +30"  -> { goalLine: 0, modifierPct: +0.30 }
 *   "1 -80"  -> { goalLine: 1, modifierPct: -0.80 }
 *   "1 +95"  -> { goalLine: 1, modifierPct: +0.95 }
 *   "2 +95"  -> { goalLine: 2, modifierPct: +0.95 }
 * Whitespace is stripped before parsing, so spaced and compact forms are equivalent.
 */

export interface NormalizedMyanmarOdds {
  goalLine: number;
  modifierPct: number;
}

const ODDS_PATTERN = /^(=|\d{1,2})?([+-])(\d{1,3})$/;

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

export function isValidMyanmarOdds(raw: unknown): boolean {
  return parseMyanmarOdds(raw) !== null;
}

/** Canonical display/storage form with all whitespace removed: "= -85" -> "=-85". */
export function cleanMyanmarOddsRaw(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, '').trim();
}

/** Canonical form when valid, otherwise null. */
export function normalizeMyanmarOddsRaw(raw: unknown): string | null {
  if (!parseMyanmarOdds(raw)) return null;
  return cleanMyanmarOddsRaw(raw);
}

/** Human-readable modifier, e.g. -0.85 -> "-85", 0.3 -> "+30". */
export function formatModifierPct(modifierPct: number): string {
  const percent = Math.round(modifierPct * 100);
  return `${percent >= 0 ? '+' : ''}${percent}`;
}
