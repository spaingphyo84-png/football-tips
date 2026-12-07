import { Router } from 'express';
import { prisma } from '../../lib/prisma';

export const plansRouter = Router();

plansRouter.get('/', async (_req, res) => {
  const plans = await prisma.plan.findMany({
    where: { active: true },
    orderBy: { durationDays: 'asc' },
  });
  res.json({ plans });
});
