import { execSync } from 'child_process';
import path from 'path';

export default async function globalSetup(): Promise<void> {
  const cwd = path.join(__dirname, '..');
  const env = { ...process.env, DATABASE_URL: 'file:./test.db' };

  execSync('npx prisma db push --force-reset --skip-generate', {
    cwd,
    env,
    stdio: 'inherit',
  });
  execSync('npx ts-node prisma/seed.ts', { cwd, env, stdio: 'inherit' });
}
