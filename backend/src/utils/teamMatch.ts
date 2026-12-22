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
  'cfc',
  'club',
  'clube',
  'gd',
  'football',
  'soccer',
  'the',
  'cd',
  'de',
  'del',
  'of',
  'ss',
  'as',
  'calcio',
  'fk',
  'sk',
  'if',
  'ff',
  'bk',
  'ca',
  'ec',
  'se',
  'sv',
  'sp',
  'cp',
  'praia',
  'town',
  'city',
  'united',
  'al',
  'el',
  // Common provider-added city qualifiers that break cross-source dedupe.
  'amsterdam',
  'eindhoven',
  'rotterdam',
  'portugal',
]);

const ALIASES: Record<string, string> = {
  utd: 'united',
  man: 'manchester',
  spurs: 'tottenham',
  wolves: 'wolverhampton',
  wanderers: 'wolverhampton',
  st: 'saint',
  ste: 'sainte',
  olympique: 'olympique',
  atletico: 'atletico',
  athletic: 'atletico',
  inter: 'internazionale',
  milano: 'milan',
  munchen: 'munich',
  psg: 'paris saint germain',
  juve: 'juventus',
  barca: 'barcelona',
  glasgow: 'glasgow',
  lisbon: 'lisbon',
  sporting: 'sporting',
  // Cross-provider club aliases.
  ajax: 'afc ajax',
  goahead: 'go ahead eagles',
  nacional: 'cd nacional',
  moreirense: 'moreirense',
};

const PHRASE_ALIASES: [RegExp, string][] = [
  [/\bsporting\s+clube\s+de\s+portugal\b/g, 'sporting'],
  [/\bsporting\s+cp\b/g, 'sporting'],
  [/\bsporting\s+lisbon\b/g, 'sporting'],
  [/\bsporting\s+clube\s+de\s+braga\b/g, 'braga'],
  [/\bsporting\s+braga\b/g, 'braga'],
  [/\bsc\s+braga\b/g, 'braga'],
  [/\bgd\s+estoril\s+praia\b/g, 'estoril'],
  [/\bestoril\s+praia\b/g, 'estoril'],
  [/\bmanchester\s+united\b/g, 'manchesterunited'],
  [/\bmanchester\s+utd\b/g, 'manchesterunited'],
  [/\bman\s+united\b/g, 'manchesterunited'],
  [/\bman\s+utd\b/g, 'manchesterunited'],
  [/\bmanchester\s+city\b/g, 'manchestercity'],
  [/\bman\s+city\b/g, 'manchestercity'],
  [/\bac\s+milan\b/g, 'acmilan'],
  [/\binter\s+milan\b/g, 'internazionale'],
];

function stripDiacritics(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function normalizeTeamName(name: string): string {
  let cleaned = stripDiacritics(String(name ?? ''))
    .toLowerCase()
    .replace(/&/g, ' and ')
    // Collapse abbreviation dots: "C.D." -> "CD", "A.F.C." -> "AFC"
    .replace(/\b([a-z])\.(?=[a-z]\b)/g, '$1');

  for (const [pattern, replacement] of PHRASE_ALIASES) {
    cleaned = cleaned.replace(pattern, replacement);
  }

  const expanded = cleaned
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .flatMap((token) => (ALIASES[token] ?? token).split(' '))
    .filter((token) => token && !STOP_WORDS.has(token));

  return [...new Set(expanded)].join(' ').trim();
}

/** Canonical home/away fixture key shared by incoming feeds and existing DB rows. */
export function canonicalFixtureKey(home: string, away: string): string {
  const homeKey = normalizeTeamName(home);
  const awayKey = normalizeTeamName(away);
  if (!homeKey || !awayKey || homeKey === awayKey) return '';
  return `${homeKey}|${awayKey}`;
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

function tokenSubsetScore(a: string, b: string): number {
  const aTokens = new Set(a.split(' ').filter(Boolean));
  const bTokens = new Set(b.split(' ').filter(Boolean));
  if (aTokens.size === 0 || bTokens.size === 0) return 0;

  const [small, large] =
    aTokens.size <= bTokens.size ? [aTokens, bTokens] : [bTokens, aTokens];
  for (const token of small) if (!large.has(token)) return 0;
  return 0.82 + 0.18 * (small.size / large.size);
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
  const subset = tokenSubsetScore(a, b);
  const dice = diceCoefficient(compactA, compactB) * 0.75;
  const sortedDice =
    diceCoefficient(a.split(' ').sort().join(''), b.split(' ').sort().join('')) * 0.75;
  const containment =
    a.includes(b) || b.includes(a)
      ? Math.min(a.length, b.length) / Math.max(a.length, b.length)
      : 0;

  return Math.max(jaccard, subset, dice, sortedDice, containment);
}
