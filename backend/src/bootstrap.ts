import bcrypt from 'bcryptjs';
import { env } from './config/env';
import { prisma } from './lib/prisma';

const PLANS = [
  {
    name: '1-Day VIP Pass',
    durationDays: 1,
    originalPrice: 5000,
    salePrice: 2500,
    priceMMK: 2500,
  },
  {
    name: '7-Day VIP Pass',
    durationDays: 7,
    originalPrice: 35000,
    salePrice: 17500,
    priceMMK: 17500,
  },
  {
    name: '30-Day VIP Pass',
    durationDays: 30,
    originalPrice: 150000,
    salePrice: 75000,
    priceMMK: 75000,
  },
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
      update: {
        durationDays: plan.durationDays,
        originalPrice: plan.originalPrice,
        salePrice: plan.salePrice,
        priceMMK: plan.salePrice,
        active: true,
      },
      create: { ...plan, active: true },
    });
  }
  await prisma.plan.updateMany({
    where: { name: { notIn: PLANS.map((plan) => plan.name) } },
    data: { active: false },
  });

  console.log(`[bootstrap] admin and ${PLANS.length} plans ready`);
}
