export interface StatsPrediction {
  resultStatus: string;
  profitUnits: number | null;
  createdAt: Date;
  match: { league: string };
}

export interface StatsBucket {
  total: number;
  settled: number;
  wins: number;
  losses: number;
  pushes: number;
  voids: number;
  pending: number;
  winRate: number;
  roi: number;
  profitUnits: number;
}

export interface StatsResult {
  overall: StatsBucket;
  byLeague: Record<string, StatsBucket>;
  byMonth: Record<string, StatsBucket>;
}

const SETTLED = new Set(['WIN', 'HALF_WIN', 'LOSS', 'HALF_LOSS', 'PUSH', 'VOID']);

function emptyBucket(): StatsBucket {
  return {
    total: 0,
    settled: 0,
    wins: 0,
    losses: 0,
    pushes: 0,
    voids: 0,
    pending: 0,
    winRate: 0,
    roi: 0,
    profitUnits: 0,
  };
}

function addToBucket(bucket: StatsBucket, prediction: StatsPrediction): void {
  bucket.total += 1;

  if (!SETTLED.has(prediction.resultStatus)) {
    bucket.pending += 1;
    return;
  }

  bucket.settled += 1;
  bucket.profitUnits += prediction.profitUnits ?? 0;

  switch (prediction.resultStatus) {
    case 'WIN':
    case 'HALF_WIN':
      bucket.wins += 1;
      break;
    case 'LOSS':
    case 'HALF_LOSS':
      bucket.losses += 1;
      break;
    case 'PUSH':
      bucket.pushes += 1;
      break;
    case 'VOID':
      bucket.voids += 1;
      break;
  }
}

function finalizeBucket(bucket: StatsBucket): StatsBucket {
  const decisive = bucket.wins + bucket.losses + bucket.pushes;
  bucket.winRate = decisive > 0 ? round(bucket.wins / decisive) : 0;
  bucket.roi = decisive > 0 ? round(bucket.profitUnits / decisive) : 0;
  bucket.profitUnits = round(bucket.profitUnits);
  return bucket;
}

function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Aggregate track-record stats from predictions (with their match league).
 */
export function computeStats(predictions: StatsPrediction[]): StatsResult {
  const overall = emptyBucket();
  const byLeague: Record<string, StatsBucket> = {};
  const byMonth: Record<string, StatsBucket> = {};

  for (const prediction of predictions) {
    addToBucket(overall, prediction);

    const league = prediction.match?.league ?? 'Unknown';
    if (!byLeague[league]) byLeague[league] = emptyBucket();
    addToBucket(byLeague[league], prediction);

    const month = prediction.createdAt.toISOString().slice(0, 7);
    if (!byMonth[month]) byMonth[month] = emptyBucket();
    addToBucket(byMonth[month], prediction);
  }

  for (const bucket of Object.values(byLeague)) finalizeBucket(bucket);
  for (const bucket of Object.values(byMonth)) finalizeBucket(bucket);

  return {
    overall: finalizeBucket(overall),
    byLeague,
    byMonth,
  };
}
