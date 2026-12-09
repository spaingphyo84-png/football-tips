/**
 * Lightweight fuzzy team-name matching used when reconciling our fixtures with
 * football-data.org results. Names differ often between providers
 * (e.g. "Man United" vs "Manchester United", "Spurs" vs "Tottenham Hotspur").
 */

const STOP_WORDS = new Set([
  'fc',
  'cf',
  'sc',
  'ac',
  'afc',
  'club',
  'football',
  'soccer',
  'the',
  'cd',
  'de',
  'of',
  'ss',
  'as',
  'calcio',
]);

const ALIASES: Record<string, string> = {
  utd: 'united',
  man: 'manchester',
  spurs: 'tottenham',
  wolves: 'wolverhampton',
  wanderers: 'wolverhampton',
  brighton: 'brighton',
  newcastle: 'newcastle',
  west: 'west',
  st: 'saint',
  olympique: 'olympique',
  atletico: 'atletico',
  athletic: 'atletico',
  bilbao: 'bilbao',
  inter: 'internazionale',
  milan: 'milan',
};

function stripDiacritics(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function normalizeTeamName(name: string): string {
  return stripDiacritics(String(name ?? ''))
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .map((token) => ALIASES[token] ?? token)
    .filter((token) => token && !STOP_WORDS.has(token))
    .join(' ')
    .trim();
}

function bigrams(value: string): Set<string> {
  const compact = value.replace(/\s+/g, ' ');
  const set = new Set<string>();
  if (compact.length < 2) {
    if (compact) set.add(compact);
    return set;
  }
  for (let i = 0; i < compact.length - 1; i += 1) {
    set.add(compact.slice(i, i + 2));
  }
  return set;
}

function diceCoefficient(a: string, b: string): number {
  if (!a || !b) return a === b ? 1 : 0;
  if (a === b) return 1;
  const aSet = bigrams(a);
  const bSet = bigrams(b);
  let overlap = 0;
  for (const gram of aSet) if (bSet.has(gram)) overlap += 1;
  return (2 * overlap) / (aSet.size + bSet.size);
}

function tokenJaccard(a: string, b: string): number {
  const aTokens = new Set(a.split(' ').filter(Boolean));
  const bTokens = new Set(b.split(' ').filter(Boolean));
  if (aTokens.size === 0 || bTokens.size === 0) return 0;
  let intersection = 0;
  for (const token of aTokens) if (bTokens.has(token)) intersection += 1;
  const union = new Set([...aTokens, ...bTokens]).size;
  return intersection / union;
}

/** Similarity in [0, 1] between two free-form team names. */
export function teamNameSimilarity(left: string, right: string): number {
  const a = normalizeTeamName(left);
  const b = normalizeTeamName(right);
  if (!a || !b) return 0;
  if (a === b) return 1;

  const compactA = a.replace(/\s+/g, '');
  const compactB = b.replace(/\s+/g, '');
  const jaccard = tokenJaccard(a, b);
  const dice = diceCoefficient(compactA, compactB);
  const containment =
    a.includes(b) || b.includes(a)
      ? Math.min(a.length, b.length) / Math.max(a.length, b.length)
      : 0;

  return Math.max(jaccard, dice, containment);
}
