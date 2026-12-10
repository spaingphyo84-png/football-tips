import { prisma } from '../lib/prisma';

const DAY_MS = 24 * 60 * 60 * 1000;

export type ReviewDecision = 'APPROVED' | 'REJECTED';

export interface ReviewResult {
  ok: boolean;
  status: number;
  error?: string;
  payment?: any;
  user?: any;
  message: string;
}

export async function reviewPayment(options: {
  paymentId: string;
  decision: ReviewDecision;
  reviewerId?: string | null;
  reason?: string | null;
}): Promise<ReviewResult> {
  const payment = await prisma.payment.findUnique({
    where: { id: options.paymentId },
    include: { plan: true, user: true },
  });
  if (!payment) {
    return { ok: false, status: 404, error: 'Payment not found', message: 'Payment not found' };
  }
  if (payment.status !== 'PENDING') {
    const message = `Payment is already ${payment.status}`;
    return { ok: false, status: 400, error: message, message };
  }

  const now = new Date();

  if (options.decision === 'REJECTED') {
    const updated = await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: 'REJECTED',
        reviewedById: options.reviewerId ?? null,
        reviewedAt: now,
        rejectionReason: options.reason ?? null,
      },
      include: { plan: true },
    });
    return { ok: true, status: 200, payment: updated, message: '❌ REJECTED by Admin' };
  }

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
        reviewedById: options.reviewerId ?? null,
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

  return {
    ok: true,
    status: 200,
    payment: updatedPayment,
    user: updatedUser,
    message: `✅ APPROVED by Admin (expires ${newExpiry.toISOString().slice(0, 10)})`,
  };
}
