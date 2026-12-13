import { Router } from 'express';
import { body, param } from 'express-validator';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { prisma } from '../../lib/prisma';
import { authenticate, requireRole } from '../../middleware/auth';
import { handleValidation } from '../../middleware/validate';
import { uploadReceipt, uploadRoot } from '../../middleware/upload';
import { notifyAdminNewPayment } from '../../services/telegram';
import { reviewPayment } from '../../services/paymentReview';

export const paymentsRouter = Router();

function receiptFileHash(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function removeUploadedFile(file?: Express.Multer.File): void {
  if (!file) return;
  try {
    fs.unlinkSync(file.path);
  } catch {
    // Best-effort cleanup; the DB decision has already been made.
  }
}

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
      removeUploadedFile(req.file);
      res.status(404).json({ error: 'Plan not found' });
      return;
    }

    // Always charge the configured sale price, even if the client sends a
    // stale/manipulated amount. Old rows fall back to the legacy priceMMK.
    const salePrice = plan.salePrice > 0 ? plan.salePrice : plan.priceMMK;
    if (Number(req.body.amountMMK) !== salePrice) {
      removeUploadedFile(req.file);
      res.status(400).json({ error: `Payment amount must be ${salePrice} MMK` });
      return;
    }

    let receiptHash: string | null = null;
    if (req.file) {
      try {
        receiptHash = receiptFileHash(req.file.path);
      } catch {
        removeUploadedFile(req.file);
        res.status(500).json({ error: 'Could not read the uploaded receipt' });
        return;
      }

      const reusedReceipt = await prisma.payment.findUnique({ where: { receiptHash } });
      if (reusedReceipt) {
        removeUploadedFile(req.file);
        res.status(409).json({ error: 'This receipt image has already been submitted.' });
        return;
      }
    }

    try {
      const payment = await prisma.payment.create({
        data: {
          userId: req.user!.id,
          planId: plan.id,
          amountMMK: salePrice,
          method: req.body.method,
          transactionRef: String(req.body.transactionRef).trim(),
          receiptPath: req.file ? req.file.path : null,
          receiptHash,
          status: 'PENDING',
        },
        include: {
          plan: true,
          user: { select: { id: true, email: true, role: true, vipExpiresAt: true } },
        },
      });

      void notifyAdminNewPayment(payment);
      res.status(201).json({ payment });
    } catch (err) {
      removeUploadedFile(req.file);
      if ((err as { code?: string }).code === 'P2002') {
        res.status(409).json({ error: 'This receipt image has already been submitted.' });
        return;
      }
      res.status(500).json({ error: 'Could not submit payment' });
    }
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
    const result = await reviewPayment({
      paymentId: req.params.id,
      decision: 'APPROVED',
      reviewerId: req.user!.id,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error ?? 'Failed to approve payment' });
      return;
    }
    res.json({ payment: result.payment, user: result.user });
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
    const result = await reviewPayment({
      paymentId: req.params.id,
      decision: 'REJECTED',
      reviewerId: req.user!.id,
      reason: req.body.reason ?? null,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error ?? 'Failed to reject payment' });
      return;
    }
    res.json({ payment: result.payment });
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
