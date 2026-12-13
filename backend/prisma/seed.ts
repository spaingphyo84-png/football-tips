import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { env } from '../src/config/env';

const prisma = new PrismaClient();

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
    originalPrice: 30000,
    salePrice: 15000,
    priceMMK: 15000,
  },
  {
    name: '30-Day VIP Pass',
    durationDays: 30,
    originalPrice: 116000,
    salePrice: 58000,
    priceMMK: 58000,
  },
];

async function main() {
  const passwordHash = await bcrypt.hash(env.adminPassword, 10);

  const admin = await prisma.user.upsert({
    where: { email: env.adminEmail },
    update: { role: 'ADMIN', passwordHash },
    create: {
      email: env.adminEmail,
      passwordHash,
      role: 'ADMIN',
    },
  });
  console.log(`Seeded admin: ${admin.email}`);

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
  console.log(`Seeded ${PLANS.length} plans`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
