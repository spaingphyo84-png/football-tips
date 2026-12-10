import { execSync } from 'child_process';
import path from 'path';

export default async function globalSetup(): Promise<void> {
  const cwd = path.join(__dirname, '..');
  const schema = path.join('prisma', 'schema.sqlite.prisma');
  const env = { ...process.env, DATABASE_URL: 'file:./test.db' };

  execSync(`npx prisma db push --schema ${schema} --force-reset --skip-generate`, {
    cwd,
    env,
    stdio: 'inherit',
  });
  execSync(`npx prisma generate --schema ${schema}`, { cwd, env, stdio: 'inherit' });
  execSync(`npx ts-node --transpile-only --compiler-options '{"module":"commonjs"}' prisma/seed.ts`, {
    cwd,
    env,
    stdio: 'inherit',
  });
}
