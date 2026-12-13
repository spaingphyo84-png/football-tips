import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { refreshBankerFlag } from './banker';
import { runResultCheck } from './autoSettlement';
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
 */
export async function archiveOldMatches(now: Date = new Date()): Promise<ArchiveSummary> {
  const cycleStart = footballDayStart(now);
  const result = await prisma.match.updateMany({
    where: { archivedAt: null, kickoff: { lt: cycleStart } },
    data: { archivedAt: now },
  });

  if (result.count > 0) {
    await refreshBankerFlag();
  }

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

let resultTimer: NodeJS.Timeout | null = null;
let archiveTimer: NodeJS.Timeout | null = null;
let vipExpiryTimer: NodeJS.Timeout | null = null;
let schedulerStarted = false;

function log(scope: string, message: string): void {
  // eslint-disable-next-line no-console
  console.log(`[maintenance:${scope}] ${message}`);
}

async function safeRetier(): Promise<void> {
  try {
    await refreshBankerFlag();
    log('tiers', 'Enforced confidence tiers and refreshed the Banker of the Day.');
  } catch (err) {
    log('tiers', `Tier refresh failed: ${(err as Error).message}`);
  }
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

/**
 * Start the daily 12:00 PM MMT (05:30 UTC) archive job and the 15-minute result
 * checker. The archive timer is anchored to the Football Day boundary, not to
 * local midnight. Safe to call once from the server entrypoint (never in tests).
 */
export function startMaintenanceScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  void (async () => {
    await safeRetier();
    await safeArchive();
  })();
  void safeVipExpiry();
  setTimeout(() => void safeResultCheck(), 5000);

  const intervalMs = Math.max(1, env.football.resultCheckIntervalMinutes) * 60 * 1000;
  resultTimer = setInterval(() => void safeResultCheck(), intervalMs);
  vipExpiryTimer = setInterval(() => void safeVipExpiry(), 60 * 60 * 1000);
  scheduleDailyArchive();

  log(
    'scheduler',
    `Started: archive at 12:00 MMT (05:30 UTC) daily, results every ${env.football.resultCheckIntervalMinutes} min, VIP expiry hourly.`
  );
}

export function stopMaintenanceScheduler(): void {
  if (resultTimer) clearInterval(resultTimer);
  if (archiveTimer) clearTimeout(archiveTimer);
  if (vipExpiryTimer) clearInterval(vipExpiryTimer);
  resultTimer = null;
  archiveTimer = null;
  vipExpiryTimer = null;
  schedulerStarted = false;
}
