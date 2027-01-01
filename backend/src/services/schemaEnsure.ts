import { prisma } from '../lib/prisma';
import { env } from '../config/env';
import { purgePre2027LegacySettlements } from './autoDailySlate';

const COLUMN_STATEMENTS = [
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "intlHomeOdds" DOUBLE PRECISION',
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "intlDrawOdds" DOUBLE PRECISION',
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "intlAwayOdds" DOUBLE PRECISION',
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "intlOddsSource" TEXT',
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "htHomeScore" INTEGER',
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "htAwayScore" INTEGER',
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "specialDoubleChance" TEXT',
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "specialBtts" TEXT',
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "specialHtFt" TEXT',
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "bestSpecialMarketType" TEXT',
  'ALTER TABLE "Prediction" ADD COLUMN IF NOT EXISTS "bestSpecialMarketPick" TEXT',
];

const ENSURE_TIMEOUT_MS = 6000;
const RETRY_COOLDOWN_MS = 60_000;

let ensurePromise: Promise<void> | null = null;
let lastFailureAt = 0;

/**
 * Vercel serverless imports `app` directly and never runs `prisma db push`.
 * Ensure nullable market columns exist in PostgreSQL before Prisma queries them.
 * Idempotent, non-throwing, cached per process, and skipped for SQLite/test DBs.
 */
export function ensurePredictionInternationalColumns(): Promise<void> {
  if (
    env.nodeEnv === 'test' ||
    String(process.env.DATABASE_URL ?? env.databaseUrl).startsWith('file:')
  ) {
    return Promise.resolve();
  }

  if (ensurePromise) return ensurePromise;
  if (lastFailureAt > 0 && Date.now() - lastFailureAt < RETRY_COOLDOWN_MS) {
    return Promise.resolve();
  }

  const run = (async () => {
    for (const sql of COLUMN_STATEMENTS) {
      await prisma.$executeRawUnsafe(sql);
    }
  })();

  let timedOut = false;
  const timeoutPromise = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      timedOut = true;
      resolve();
    }, ENSURE_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
  });

  const guarded = Promise.race([run, timeoutPromise])
    .then(() => {
      if (timedOut) {
        lastFailureAt = Date.now();
        ensurePromise = null;
      } else {
        lastFailureAt = 0;
      }
    })
    .catch((err) => {
      lastFailureAt = Date.now();
      ensurePromise = null;
      console.warn('[schemaEnsure] Prediction market columns check failed:', (err as Error)?.message ?? err);
    });

  ensurePromise = guarded;
  return guarded;
}

let legacyCleanupStarted = false;

export function runPre2027LegacyCleanupOnce(): Promise<void> {
  if (
    legacyCleanupStarted ||
    env.nodeEnv === 'test' ||
    String(process.env.DATABASE_URL ?? env.databaseUrl).startsWith('file:')
  ) {
    return Promise.resolve();
  }
  legacyCleanupStarted = true;

  return Promise.race([
    purgePre2027LegacySettlements({ dryRun: false }).then((result) => {
      if (result.deletedPredictions > 0) {
        console.info(
          `[schemaEnsure] Purged ${result.deletedPredictions} pre-2027 legacy prediction(s) across ${result.deletedMatches} match(es).`
        );
      }
    }),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 15_000);
      if (typeof timer.unref === 'function') timer.unref();
    }),
  ]).catch((err) => {
    console.warn('[schemaEnsure] Pre-2027 cleanup skipped:', (err as Error)?.message ?? err);
  });
}
