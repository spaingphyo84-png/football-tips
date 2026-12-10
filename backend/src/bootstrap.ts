import bcrypt from 'bcryptjs';
import { env } from './config/env';
import { prisma } from './lib/prisma';

const PLANS = [
  { name: 'Weekly VIP', durationDays: 7, priceMMK: 5000 },
  { name: 'Monthly VIP', durationDays: 30, priceMMK: 15000 },
  { name: '3-Month VIP', durationDays: 90, priceMMK: 40000 },
];

export async function bootstrap(): Promise<void> {
  const passwordHash = await bcrypt.hash(env.adminPassword, 10);

  await prisma.user.upsert({
    where: { email: env.adminEmail },
    update: { role: 'ADMIN' },
    create: {
      email: env.adminEmail,
      passwordHash,
      role: 'ADMIN',
    },
  });

  for (const plan of PLANS) {
    await prisma.plan.upsert({
      where: { name: plan.name },
      update: { durationDays: plan.durationDays, priceMMK: plan.priceMMK, active: true },
      create: { ...plan, active: true },
    });
  }

  console.log(`[bootstrap] admin and ${PLANS.length} plans ready`);
}
