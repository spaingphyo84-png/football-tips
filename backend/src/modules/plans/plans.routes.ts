import { Router } from 'express';
import { body, param } from 'express-validator';
import { prisma } from '../../lib/prisma';
import { authenticate, requireRole } from '../../middleware/auth';
import { handleValidation } from '../../middleware/validate';

export const plansRouter = Router();

plansRouter.get('/', async (_req, res) => {
  const plans = await prisma.plan.findMany({
    where: { active: true },
    orderBy: { durationDays: 'asc' },
  });
  res.json({ plans });
});

// Admin: edit the anchor (original) price and the actual sale price.
plansRouter.put(
  '/:id',
  authenticate,
  requireRole('ADMIN'),
  param('id').isString().notEmpty(),
  body('originalPrice').isInt({ min: 1 }),
  body('salePrice').isInt({ min: 1 }),
  handleValidation,
  async (req, res) => {
    const originalPrice = Number(req.body.originalPrice);
    const salePrice = Number(req.body.salePrice);
    if (salePrice > originalPrice) {
      res.status(400).json({ error: 'Sale price cannot be higher than the original price' });
      return;
    }

    const plan = await prisma.plan.findUnique({ where: { id: req.params.id } });
    if (!plan) {
      res.status(404).json({ error: 'Plan not found' });
      return;
    }

    const updated = await prisma.plan.update({
      where: { id: plan.id },
      data: {
        originalPrice,
        salePrice,
        // Keep the legacy alias in sync for older clients/tests.
        priceMMK: salePrice,
      },
    });
    res.json({ plan: updated });
  }
);
