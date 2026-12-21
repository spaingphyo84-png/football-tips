import { app } from './app';
import { prisma } from './lib/prisma';
import { bootstrap } from './bootstrap';
import { startMaintenanceScheduler, stopMaintenanceScheduler } from './services/maintenance';
import { startTelegramPolling, stopTelegramPolling } from './services/telegram';

// ---- Global unhandled-rejection / uncaught-exception safety guards ----
//
// An external API outage (ESPN, Football-Data, Groq) or an unexpected async
// error must never crash the Node process. Log loudly and keep serving.
process.on('unhandledRejection', (reason) => {
  // eslint-disable-next-line no-console
  console.error('[server] unhandledRejection:', reason);
});

process.on('uncaughtException', (error) => {
  // eslint-disable-next-line no-console
  console.error('[server] uncaughtException:', error);
});

async function main() {
  // Bind the HTTP server to 0.0.0.0 immediately so Render's port scanner sees
  // an open port within milliseconds (never hitting "Port scan timeout").
  const port = Number(process.env.PORT) || 10000;
  const host = '0.0.0.0';
  const server = app.listen(port, host, () => {
    // eslint-disable-next-line no-console
    console.log(`Football tips API listening on http://${host}:${port}`);

    // Defer all background work (DB bootstrap, maintenance scheduler, telegram
    // polling, cold-start slate) until AFTER the port is bound and accept()
    // fires, so the port scan and health check succeed immediately on startup.
    setImmediate(() => {
      void runBackgroundWork().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[server] background init failed:', err);
      });
    });
  });

  async function runBackgroundWork(): Promise<void> {
    await bootstrap();
    startMaintenanceScheduler();
    startTelegramPolling();

    // Promote any legacy held-back/skipped active matches to FREE on startup.
    try {
      const { promoteSkippedToFree } = await import('./services/autoDailySlate');
      const promoted = await promoteSkippedToFree(new Date());
      if (promoted > 0) console.log(`[startup] promoted ${promoted} held-back match(es) to FREE`);
    } catch (err) {
      console.warn('[startup] promote skipped failed:', (err as Error).message);
    }
  }

  async function shutdown(signal: string) {
    // eslint-disable-next-line no-console
    console.log(`\n${signal} received, shutting down...`);
    stopTelegramPolling();
    stopMaintenanceScheduler();
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});