import { Router } from 'express';
import { body, param } from 'express-validator';
import fs from 'fs';
import path from 'path';
import { prisma } from '../../lib/prisma';
import { authenticate, requireRole } from '../../middleware/auth';
import { handleValidation } from '../../middleware/validate';
import { uploadReceipt, uploadRoot } from '../../middleware/upload';

export const paymentsRouter = Router();

const DAY_MS = 24 * 60 * 60 * 1000;

// ---- User: submit a manual payment ----

paymentsRouter.post(
  '/',
  authenticate,
  uploadReceipt.single('receipt'),
  body('planId').isString().notEmpty(),
  body('method').isIn(['KBZPAY', 'WAVEPAY']),
  body('transactionRef').isString().trim().notEmpty(),
  body('amountMMK').isInt({ min: 1 }),
  handleValidation,
  async (req, res) => {
    const plan = await prisma.plan.findUnique({ where: { id: req.body.planId } });
    if (!plan || !plan.active) {
      res.status(404).json({ error: 'Plan not found' });
      return;
    }

    const payment = await prisma.payment.create({
      data: {
        userId: req.user!.id,
        planId: plan.id,
        amountMMK: Number(req.body.amountMMK),
        method: req.body.method,
        transactionRef: String(req.body.transactionRef).trim(),
        receiptPath: req.file ? req.file.path : null,
        status: 'PENDING',
      },
      include: { plan: true },
    });

    res.status(201).json({ payment });
  }
);

paymentsRouter.get('/mine', authenticate, async (req, res) => {
  const payments = await prisma.payment.findMany({
    where: { userId: req.user!.id },
    include: { plan: true },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ payments });
});

// ---- Admin: review payments ----

paymentsRouter.get('/', authenticate, requireRole('ADMIN'), async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : undefined;
  const payments = await prisma.payment.findMany({
    where: status ? { status } : undefined,
    include: {
      plan: true,
      user: { select: { id: true, email: true, role: true, vipExpiresAt: true } },
      reviewedBy: { select: { id: true, email: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ payments });
});

paymentsRouter.post(
  '/:id/approve',
  authenticate,
  requireRole('ADMIN'),
  param('id').isString().notEmpty(),
  handleValidation,
  async (req, res) => {
    const payment = await prisma.payment.findUnique({
      where: { id: req.params.id },
      include: { plan: true, user: true },
    });
    if (!payment) {
      res.status(404).json({ error: 'Payment not found' });
      return;
    }
    if (payment.status !== 'PENDING') {
      res.status(400).json({ error: `Payment is already ${payment.status}` });
      return;
    }

    const now = new Date();
    // Stacking renewal: extend from the later of now or the current expiry.
    const base =
      payment.user.vipExpiresAt && payment.user.vipExpiresAt.getTime() > now.getTime()
        ? payment.user.vipExpiresAt
        : now;
    const newExpiry = new Date(base.getTime() + payment.plan.durationDays * DAY_MS);

    const [updatedPayment, updatedUser] = await prisma.$transaction([
      prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: 'APPROVED',
          reviewedById: req.user!.id,
          reviewedAt: now,
          rejectionReason: null,
        },
        include: { plan: true },
      }),
      prisma.user.update({
        where: { id: payment.userId },
        data: {
          // Never downgrade an admin who happens to buy/renew a VIP plan.
          role: payment.user.role === 'ADMIN' ? 'ADMIN' : 'VIP',
          vipExpiresAt: newExpiry,
        },
        select: { id: true, email: true, role: true, vipExpiresAt: true },
      }),
    ]);

    res.json({ payment: updatedPayment, user: updatedUser });
  }
);

paymentsRouter.post(
  '/:id/reject',
  authenticate,
  requireRole('ADMIN'),
  param('id').isString().notEmpty(),
  body('reason').optional({ nullable: true }).isString(),
  handleValidation,
  async (req, res) => {
    const payment = await prisma.payment.findUnique({ where: { id: req.params.id } });
    if (!payment) {
      res.status(404).json({ error: 'Payment not found' });
      return;
    }
    if (payment.status !== 'PENDING') {
      res.status(400).json({ error: `Payment is already ${payment.status}` });
      return;
    }

    const updated = await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: 'REJECTED',
        reviewedById: req.user!.id,
        reviewedAt: new Date(),
        rejectionReason: req.body.reason ?? null,
      },
      include: { plan: true },
    });

    res.json({ payment: updated });
  }
);

// ---- Receipt file (owner or admin only) ----

paymentsRouter.get(
  '/:id/receipt',
  authenticate,
  param('id').isString().notEmpty(),
  handleValidation,
  async (req, res) => {
    const payment = await prisma.payment.findUnique({
      where: { id: req.params.id },
      select: { id: true, userId: true, receiptPath: true },
    });
    if (!payment || !payment.receiptPath) {
      res.status(404).json({ error: 'Receipt not found' });
      return;
    }
    const isOwner = payment.userId === req.user!.id;
    const isAdmin = req.user!.role === 'ADMIN';
    if (!isOwner && !isAdmin) {
      res.status(403).json({ error: 'Insufficient permissions' });
      return;
    }

    const filename = path.basename(payment.receiptPath);
    const absolute = path.resolve(process.cwd(), payment.receiptPath);
    const root = path.resolve(uploadRoot);
    if (!absolute.startsWith(root + path.sep) && absolute !== root) {
      res.status(404).json({ error: 'Receipt not found' });
      return;
    }
    if (!fs.existsSync(absolute)) {
      res.status(404).json({ error: 'Receipt not found' });
      return;
    }
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.sendFile(absolute);
  }
);
