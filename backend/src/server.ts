import { app } from './app';
import { env } from './config/env';
import { prisma } from './lib/prisma';
import { startMaintenanceScheduler, stopMaintenanceScheduler } from './services/maintenance';

const server = app.listen(env.port, () => {
  // eslint-disable-next-line no-console
  console.log(`Football tips API listening on http://localhost:${env.port}`);
  startMaintenanceScheduler();
});

async function shutdown(signal: string) {
  // eslint-disable-next-line no-console
  console.log(`\n${signal} received, shutting down...`);
  stopMaintenanceScheduler();
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
