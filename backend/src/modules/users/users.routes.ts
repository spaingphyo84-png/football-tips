import { Router } from 'express';
import { body, param } from 'express-validator';
import { prisma } from '../../lib/prisma';
import { authenticate, requireRole } from '../../middleware/auth';
import { handleValidation } from '../../middleware/validate';

export const usersRouter = Router();

usersRouter.use(authenticate, requireRole('ADMIN'));

usersRouter.get('/', async (_req, res) => {
  const users = await prisma.user.findMany({
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      email: true,
      role: true,
      vipExpiresAt: true,
      createdAt: true,
    },
  });
  res.json({ users });
});

usersRouter.patch(
  '/:id/role',
  param('id').isString().notEmpty(),
  body('role').isIn(['FREE', 'VIP', 'ADMIN']),
  handleValidation,
  async (req, res) => {
    const role = String(req.body.role);
    const existing = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const data: { role: string; vipExpiresAt?: Date | null } = { role };
    if (role === 'FREE') {
      data.vipExpiresAt = null;
    } else if (role === 'VIP' && !existing.vipExpiresAt) {
      data.vipExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    }

    const user = await prisma.user.update({ where: { id: existing.id }, data });
    res.json({
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        vipExpiresAt: user.vipExpiresAt,
      },
    });
  }
);

usersRouter.patch(
  '/:id/vip-extend',
  param('id').isString().notEmpty(),
  body('days').isInt({ min: 1, max: 3650 }),
  handleValidation,
  async (req, res) => {
    const days = Number(req.body.days);
    const existing = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const now = Date.now();
    const base =
      existing.role === 'VIP' && existing.vipExpiresAt && existing.vipExpiresAt.getTime() > now
        ? existing.vipExpiresAt.getTime()
        : now;
    const vipExpiresAt = new Date(base + days * 24 * 60 * 60 * 1000);

    const user = await prisma.user.update({
      where: { id: existing.id },
      data: { role: 'VIP', vipExpiresAt },
    });

    res.json({
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        vipExpiresAt: user.vipExpiresAt,
      },
    });
  }
);
