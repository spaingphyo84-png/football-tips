import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { env } from '../src/config/env';

const prisma = new PrismaClient();

const PLANS = [
  { name: 'Weekly VIP', durationDays: 7, priceMMK: 5000 },
  { name: 'Monthly VIP', durationDays: 30, priceMMK: 15000 },
  { name: '3-Month VIP', durationDays: 90, priceMMK: 40000 },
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
      update: { durationDays: plan.durationDays, priceMMK: plan.priceMMK, active: true },
      create: { ...plan, active: true },
    });
  }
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
