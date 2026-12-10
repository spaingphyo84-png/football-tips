import { Router } from 'express';
import { body } from 'express-validator';
import { prisma } from '../../lib/prisma';
import { authenticate, requireRole } from '../../middleware/auth';
import { handleValidation } from '../../middleware/validate';
import { env } from '../../config/env';

export const settingsRouter = Router();

function envDefaults() {
  return {
    kpayNumber: env.payment.kpayNumber || '',
    kpayName: env.payment.kpayName || '',
    wavepayNumber: env.payment.wavepayNumber || '',
    wavepayName: env.payment.wavepayName || '',
  };
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

async function resolvePaymentAccounts() {
  const row = await prisma.paymentSetting.findUnique({ where: { id: 'default' } });
  const fallback = envDefaults();
  return {
    kpayNumber: row?.kpayNumber?.trim() || fallback.kpayNumber,
    kpayName: row?.kpayName?.trim() || fallback.kpayName,
    wavepayNumber: row?.wavepayNumber?.trim() || fallback.wavepayNumber,
    wavepayName: row?.wavepayName?.trim() || fallback.wavepayName,
  };
}

settingsRouter.get('/payment-accounts', async (_req, res) => {
  const accounts = await resolvePaymentAccounts();
  res.json({ accounts });
});

settingsRouter.put(
  '/payment-accounts',
  authenticate,
  requireRole('ADMIN'),
  body('kpayNumber').optional({ nullable: true }).isString(),
  body('kpayName').optional({ nullable: true }).isString(),
  body('wavepayNumber').optional({ nullable: true }).isString(),
  body('wavepayName').optional({ nullable: true }).isString(),
  handleValidation,
  async (req, res) => {
    const data = {
      kpayNumber: clean(req.body.kpayNumber) || null,
      kpayName: clean(req.body.kpayName) || null,
      wavepayNumber: clean(req.body.wavepayNumber) || null,
      wavepayName: clean(req.body.wavepayName) || null,
    };

    await prisma.paymentSetting.upsert({
      where: { id: 'default' },
      update: data,
      create: { id: 'default', ...data },
    });

    const accounts = await resolvePaymentAccounts();
    res.json({ accounts });
  }
);
