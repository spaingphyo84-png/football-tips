export function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateShort(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatDateTimeLocal(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function formatMMK(amount: number): string {
  return amount.toLocaleString('en-US');
}

const BURMESE_DIGITS = ['၀', '၁', '၂', '၃', '၄', '၅', '၆', '၇', '၈', '၉'];

/** Format an integer with comma separators using Myanmar digits. */
export function formatBurmeseNumber(amount: number): string {
  return Math.round(amount)
    .toLocaleString('en-US')
    .replace(/[0-9]/g, (digit) => BURMESE_DIGITS[Number(digit)]);
}

/** Backend winRate/roi values are fractions (0.5 => 50%). */
export function formatPercent(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

export function formatUnits(units: number | null | undefined): string {
  if (units == null) return '—';
  const rounded = Math.round(units * 100) / 100;
  return `${rounded > 0 ? '+' : ''}${rounded}`;
}
