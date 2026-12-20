import { app } from './app';
import { env } from './config/env';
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
  await bootstrap();
  const server = app.listen(env.port, () => {
    // eslint-disable-next-line no-console
    console.log(`Football tips API listening on http://localhost:${env.port}`);
    startMaintenanceScheduler();
    startTelegramPolling();
  });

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