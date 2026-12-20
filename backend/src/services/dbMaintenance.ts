import fs from 'fs';
import { prisma } from '../lib/prisma';
import { uploadRoot } from '../middleware/upload';

/**
 * Database auto-pruning + zero-bloat maintenance.
 *
 * NOTE (architecture): this repo uses Prisma with Postgres (production) and
 * SQLite (tests), not MongoDB. The MongoDB Free Tier TTL-index approach is
 * therefore adapted to a scheduled prune: instead of self-deleting documents
 * via TTL indexes, we run an idempotent daily prune that deletes expired rows
 * and removes orphaned upload files. The retention windows are the same as the
 * MongoDB design (predictions 30d, payments 14d).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
export const PREDICTION_RETENTION_DAYS = 30;
export const PAYMENT_RETENTION_DAYS = 14;

const SETTLED = ['WIN', 'HALF_WIN', 'LOSS', 'HALF_LOSS', 'PUSH', 'VOID'];
const RESOLVED_PAYMENT = ['APPROVED', 'REJECTED'];

export interface DbMaintenanceSummary {
  predictionsDeleted: number;
  paymentsDeleted: number;
  receiptsRemoved: number;
  orphanMatchesDeleted: number;
  retentionDays: number;
  startedAt: string;
  finishedAt: string;
}

let lastMaintenanceAt: Date | null = null;
let lastMaintenanceSummary: DbMaintenanceSummary | null = null;

/** Last successful cleanup timestamp (in-memory; resets on cold start). */
export function getLastMaintenanceStatus(): {
  lastRunAt: string | null;
  summary: DbMaintenanceSummary | null;
} {
  return {
    lastRunAt: lastMaintenanceAt ? lastMaintenanceAt.toISOString() : null,
    summary: lastMaintenanceSummary,
  };
}

function removeReceiptFile(filePath?: string | null): boolean {
  if (!filePath) return false;
  const resolved = filePath.startsWith('/')
    ? filePath
    : `${process.cwd()}${filePath.startsWith('/') ? '' : '/'}${filePath}`;
  try {
    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
      return true;
    }
  } catch {
    // Best-effort; a stale path reference must not block the prune.
  }
  return false;
}

/**
 * Run the full DB maintenance pass:
 *  1. Delete settled predictions older than 30 days (freeing the vast majority
 *     of rows while preserving the recent 30-day win-rate stats).
 *  2. Delete resolved (APPROVED/REJECTED) payment records >14 days and their
 *     receipt image files.
 *  3. Delete orphaned matches (no remaining predictions) that are archived or
 *     older than the retention window.
 * All OCR screenshot uploads are already in-memory only (never persisted), so
 * there is nothing to prune for the screenshot path.
 */
export async function runDbMaintenance(now: Date = new Date()): Promise<DbMaintenanceSummary> {
  const predictionCutoff = new Date(now.getTime() - PREDICTION_RETENTION_DAYS * DAY_MS);
  const paymentCutoff = new Date(now.getTime() - PAYMENT_RETENTION_DAYS * DAY_MS);

  // 1. Prune settled predictions past the 30-day retention window.
  const oldPredictions = await prisma.prediction.findMany({
    where: {
      resultStatus: { in: SETTLED },
      settledAt: { not: null, lt: predictionCutoff },
    },
    select: { id: true, matchId: true },
  });
  const predictionIds = oldPredictions.map((prediction) => prediction.id);
  const predictionsDeleted =
    predictionIds.length > 0
      ? (
          await prisma.prediction.deleteMany({
            where: { id: { in: predictionIds } },
          })
        ).count
      : 0;

  // 2. Prune resolved payments >14 days and remove their receipt images.
  const oldPayments = await prisma.payment.findMany({
    where: { status: { in: RESOLVED_PAYMENT }, updatedAt: { lt: paymentCutoff } },
    select: { id: true, receiptPath: true },
  });
  const paymentIds = oldPayments.map((payment) => payment.id);
  let receiptsRemoved = 0;
  for (const payment of oldPayments) {
    if (payment.receiptPath) {
      const removed = removeReceiptFile(payment.receiptPath);
      if (removed) receiptsRemoved += 1;
    }
  }
  let paymentsDeleted = 0;
  if (paymentIds.length > 0) {
    paymentsDeleted = (
      await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } })
    ).count;
  }

  // 3. Delete orphaned matches with no remaining predictions. Scope to matches
  //    that are archived (already hidden from Home) OR older than 30 days so we
  //    never drop a currently-published upcoming fixture.
  const orphanMatches = await prisma.match.findMany({
    where: {
      archivedAt: { not: null },
      predictions: { none: {} },
    },
    select: { id: true },
  });
  const orphanIds = orphanMatches.map((match) => match.id);
  const orphanMatchesDeleted =
    orphanIds.length > 0
      ? (await prisma.match.deleteMany({ where: { id: { in: orphanIds } } })).count
      : 0;

  const cutoff = new Date(now.getTime() - PREDICTION_RETENTION_DAYS * DAY_MS);
  const oldOrphanMatches = await prisma.match.findMany({
    where: {
      kickoff: { lt: cutoff },
      predictions: { none: {} },
    },
    select: { id: true },
  });
  const oldOrphanIds = oldOrphanMatches
    .map((match) => match.id)
    .filter((id) => !orphanIds.includes(id));
  if (oldOrphanIds.length > 0) {
    await prisma.match.deleteMany({ where: { id: { in: oldOrphanIds } } });
  }
  const totalOrphanDeleted = orphanMatchesDeleted + (oldOrphanMatches.length > 0 ? oldOrphanIds.length : 0);

  const summary: DbMaintenanceSummary = {
    predictionsDeleted,
    paymentsDeleted,
    receiptsRemoved,
    orphanMatchesDeleted: totalOrphanDeleted,
    retentionDays: PREDICTION_RETENTION_DAYS,
    startedAt: now.toISOString(),
    finishedAt: new Date().toISOString(),
  };

  lastMaintenanceAt = new Date();
  lastMaintenanceSummary = summary;
  return summary;
}

/**
 * Compute approximate DB size / row counts for the system-health endpoint.
 */
export async function getDbStorageStats(): Promise<{
  db: 'prisma-postgres' | 'prisma-sqlite';
  matches: number;
  predictions: number;
  payments: number;
  users: number;
}> {
  const [matches, predictions, payments, users] = await Promise.all([
    prisma.match.count(),
    prisma.prediction.count(),
    prisma.payment.count(),
    prisma.user.count(),
  ]);
  return {
    db: process.env.DATABASE_URL?.includes('file:') ? 'prisma-sqlite' : 'prisma-postgres',
    matches,
    predictions,
    payments,
    users,
  };
}