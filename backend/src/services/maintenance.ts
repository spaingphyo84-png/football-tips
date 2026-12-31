import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { runResultCheck } from './autoSettlement';
import { isTodaysSlateUnderTarget } from './autoDailySlate';
import { runDbMaintenance, getLastMaintenanceStatus } from './dbMaintenance';
import {
  bettingCycleLabel,
  footballDayEnd,
  footballDayStart,
  footballDayWindowLabel,
  nextFootballDayStart,
} from '../utils/bettingDay';


export interface ArchiveSummary {
  archived: number;
  cycleStart: string;
  cycleEnd: string;
  bettingDay: string;
  footballDayWindow: string;
}

export {
  fetchEspnFinishedFixtures,
  fetchFinishedFixtures,
  fetchFootballDataFinishedFixtures,
  runResultCheck,
} from './autoSettlement';
export type {
  FinishedFixture,
  ResultCheckMatch,
  ResultCheckSummary,
} from './autoSettlement';

export interface VipExpirySummary {
  expired: number;
}

/**
 * Mark every match whose kickoff falls before the current 12:00 PM MMT Football
 * Day as archived. This runs at noon, never at midnight, so late-night European
 * fixtures stay on the Home feed through the night and morning.
 *
 * Archiving only hides matches from the Home feed; settled predictions remain in
 * the permanent public Track Record (history/stats do not filter archivedAt).
 * Finished matches stay visible for 3 hours after kickoff, so noon archiving
 * never removes a recently finished result that is still within that window.
 */
export const POST_MATCH_VISIBLE_MS = 3 * 60 * 60 * 1000;

export async function archiveOldMatches(now: Date = new Date()): Promise<ArchiveSummary> {
  const cycleStart = footballDayStart(now);
  const archiveBefore = new Date(Math.min(cycleStart.getTime(), now.getTime() - POST_MATCH_VISIBLE_MS));
  const result = await prisma.match.updateMany({
    where: { archivedAt: null, kickoff: { lt: archiveBefore } },
    data: { archivedAt: now },
  });

  return {
    archived: result.count,
    cycleStart: cycleStart.toISOString(),
    cycleEnd: footballDayEnd(now).toISOString(),
    bettingDay: bettingCycleLabel(now),
    footballDayWindow: footballDayWindowLabel(now),
  };
}

/**
 * Downgrade expired VIP users back to FREE. ADMIN accounts are never downgraded.
 */
export async function expireVipUsers(now: Date = new Date()): Promise<VipExpirySummary> {
  const result = await prisma.user.updateMany({
    where: {
      role: 'VIP',
      vipExpiresAt: { not: null, lt: now },
    },
    data: { role: 'FREE' },
  });
  return { expired: result.count };
}

// ---- 100% automated daily slate scheduler ----
//
// Myanmar odds ("555Mix") release new lines around 14:00 and 18:00 MMT; the
// slate runner mirrors that twice-daily cadence. It is an in-process timer
// (Render free-tier friendly) that reschedules itself to the next run time.
const SLATE_RUN_TIMES_MMT = [14, 18];
const MMT_OFFSET_MS = (6 * 60 + 30) * 60 * 1000;
let slateTimer: NodeJS.Timeout | null = null;
let slateRunning = false;

async function safeAutoSlate(): Promise<void> {
  if (slateRunning) return;
  slateRunning = true;
  try {
    const { runAutoSlateAndPublish } = await import('../modules/predictions/predictions.routes');
    const result = await runAutoSlateAndPublish();
    log(
      'slate',
      `Auto-slate for ${bettingCycleLabel()}: ${result.message} (published ${result.count}, VIP ${result.summary.vip}, FREE ${result.summary.free}).`
    );
  } catch (err) {
    log('slate', `Auto-slate failed: ${(err as Error).message}`);
  } finally {
    slateRunning = false;
  }
}

function nextSlateRunMs(now: Date): number {
  const candidates: number[] = [];
  for (const hour of SLATE_RUN_TIMES_MMT) {
    const runUtcMs =
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, 0, 0, 0) -
      MMT_OFFSET_MS;
    candidates.push(runUtcMs);
  }
  const todayNext = candidates.find((ms) => ms > now.getTime());
  if (todayNext) return todayNext - now.getTime();
  const tomorrow = new Date(now.getTime());
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const first =
    Date.UTC(
      tomorrow.getUTCFullYear(),
      tomorrow.getUTCMonth(),
      tomorrow.getUTCDate(),
      SLATE_RUN_TIMES_MMT[0],
      0,
      0,
      0
    ) - MMT_OFFSET_MS;
  return first - now.getTime();
}

function scheduleAutoSlate(): void {
  const delay = Math.max(60 * 1000, nextSlateRunMs(new Date()) + 5000);
  slateTimer = setTimeout(async () => {
    await safeAutoSlate();
    scheduleAutoSlate();
  }, delay);
}

let resultTimer: NodeJS.Timeout | null = null;
let archiveTimer: NodeJS.Timeout | null = null;
let vipExpiryTimer: NodeJS.Timeout | null = null;
let schedulerStarted = false;

function log(scope: string, message: string): void {
  // eslint-disable-next-line no-console
  console.log(`[maintenance:${scope}] ${message}`);
}

async function safeArchive(): Promise<void> {
  try {
    const summary = await archiveOldMatches();
    if (summary.archived > 0) {
      log('archive', `Archived ${summary.archived} match(es) for ${summary.bettingDay}.`);
    }
  } catch (err) {
    log('archive', `Archive failed: ${(err as Error).message}`);
  }
}

async function safeResultCheck(): Promise<void> {
  try {
    const summary = await runResultCheck();
    if (summary.matched > 0) {
      log(
        'results',
        `Checked ${summary.checked}, matched ${summary.matched}, settled ${summary.settled} prediction(s).`
      );
    }
  } catch (err) {
    log('results', `Result check failed: ${(err as Error).message}`);
  }
}

async function safeVipExpiry(): Promise<void> {
  try {
    const summary = await expireVipUsers();
    if (summary.expired > 0) {
      log('vip', `Downgraded ${summary.expired} expired VIP user(s) to FREE.`);
    }
  } catch (err) {
    log('vip', `VIP expiry check failed: ${(err as Error).message}`);
  }
}

function scheduleDailyArchive(): void {
  const next = nextFootballDayStart(new Date());
  const delay = Math.max(1000, next.getTime() - Date.now() + 5000);
  archiveTimer = setTimeout(async () => {
    await safeArchive();
    scheduleDailyArchive();
  }, delay);
}

// ---- Database auto-pruning timer (daily, aligned with the archive cycle) ----
let dbMaintenanceTimer: NodeJS.Timeout | null = null;

async function safeDbMaintenance(): Promise<void> {
  try {
    const summary = await runDbMaintenance();
    log(
      'db',
      `Pruned ${summary.predictionsDeleted} old prediction(s), ${summary.paymentsDeleted} payment(s) (+${summary.receiptsRemoved} receipts removed), ${summary.orphanMatchesDeleted} orphan match(es).`
    );
  } catch (err) {
    log('db', `DB maintenance failed: ${(err as Error).message}`);
  }
}

function scheduleDbMaintenance(): void {
  const next = nextFootballDayStart(new Date());
  const delay = Math.max(1000, next.getTime() - Date.now() + 5 * 60 * 1000);
  dbMaintenanceTimer = setTimeout(async () => {
    await safeDbMaintenance();
    scheduleDbMaintenance();
  }, delay);
}

async function coldStartSlateCheck(): Promise<void> {
  // On server start, if today's Football Day has fewer than 8 active picks,
  // publish the full auto-slate so a cold boot on Render never leaves the Home
  // feed short until 14:00 MMT.
  try {
    if (await isTodaysSlateUnderTarget()) {
      log('slate', 'Today\'s slate is under target; running cold-start auto-sync.');
      await safeAutoSlate();
    }
  } catch (err) {
    log('slate', `Cold-start slate check failed: ${(err as Error).message}`);
  }
}

/**
 * Start the daily 12:00 PM MMT (05:30 UTC) archive job and the 15-minute result
 * checker. The archive timer is anchored to the Football Day boundary, not to
 * local midnight. Safe to call once from the server entrypoint (never in tests).
 */
export function startMaintenanceScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  void safeArchive();
  void safeVipExpiry();
  void safeDbMaintenance();
  setTimeout(() => void safeResultCheck(), 5000);
  setTimeout(() => void coldStartSlateCheck(), 8000);

  const intervalMs = Math.max(1, env.football.resultCheckIntervalMinutes) * 60 * 1000;
  resultTimer = setInterval(() => void safeResultCheck(), intervalMs);
  vipExpiryTimer = setInterval(() => void safeVipExpiry(), 60 * 60 * 1000);
  scheduleDailyArchive();
  scheduleAutoSlate();
  scheduleDbMaintenance();

  log(
    'scheduler',
    `Started: archive at 12:00 MMT (05:30 UTC) daily, results every ${env.football.resultCheckIntervalMinutes} min, VIP expiry hourly, daily slate at 14:00 & 18:00 MMT, DB prune daily.`
  );
}

export function stopMaintenanceScheduler(): void {
  if (resultTimer) clearInterval(resultTimer);
  if (archiveTimer) clearTimeout(archiveTimer);
  if (vipExpiryTimer) clearInterval(vipExpiryTimer);
  if (slateTimer) clearTimeout(slateTimer);
  if (dbMaintenanceTimer) clearTimeout(dbMaintenanceTimer);
  resultTimer = null;
  archiveTimer = null;
  vipExpiryTimer = null;
  slateTimer = null;
  dbMaintenanceTimer = null;
  schedulerStarted = false;
}
