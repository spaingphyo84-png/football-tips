import { Router } from 'express';
import { prisma } from '../../lib/prisma';
import { authenticate, requireRole } from '../../middleware/auth';
import { getSlateSyncStatus } from '../../services/autoDailySlate';
import { getDbStorageStats, getLastMaintenanceStatus } from '../../services/dbMaintenance';

export const adminRouter = Router();

/**
 * System & DB health endpoint used by the Admin Dashboard health pill.
 * Returns storage row counts, last auto-sync status, and last cleanup timestamp.
 */
adminRouter.get('/system-health', authenticate, requireRole('ADMIN'), async (_req, res) => {
  try {
    const [storage, sync, maintenance] = await Promise.all([
      getDbStorageStats(),
      Promise.resolve(getSlateSyncStatus()),
      Promise.resolve(getLastMaintenanceStatus()),
    ]);
    res.json({
      status: 'ok',
      db: storage,
      storageBytesApprox:
        (storage.matches + storage.predictions + storage.payments + storage.users) * 256,
      autoSync: sync,
      dbMaintenance: maintenance,
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

export { prisma };