import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { body } from 'express-validator';
import { prisma } from '../../lib/prisma';
import { signToken } from '../../lib/jwt';
import { authenticate, isVipActive } from '../../middleware/auth';
import { handleValidation } from '../../middleware/validate';

export const authRouter = Router();

interface UserLike {
  id: string;
  email: string;
  role: string;
  vipExpiresAt: Date | null;
  createdAt: Date;
}

function serializeUser(user: UserLike) {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    vipExpiresAt: user.vipExpiresAt,
    vipActive: isVipActive(user),
    createdAt: user.createdAt,
  };
}

authRouter.post(
  '/register',
  body('email').isEmail().withMessage('Valid email is required').normalizeEmail(),
  body('password')
    .isString()
    .isLength({ min: 8 })
    .withMessage('Password must be at least 8 characters'),
  handleValidation,
  async (req, res) => {
    const email = String(req.body.email).toLowerCase();
    const password = String(req.body.password);

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      res.status(409).json({ error: 'Email is already registered' });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: { email, passwordHash, role: 'FREE' },
    });

    const token = signToken({ sub: user.id, role: user.role });
    res.status(201).json({ token, user: serializeUser(user) });
  }
);

authRouter.post(
  '/login',
  body('email').isEmail().withMessage('Valid email is required').normalizeEmail(),
  body('password').isString().notEmpty().withMessage('Password is required'),
  handleValidation,
  async (req, res) => {
    const email = String(req.body.email).toLowerCase();
    const password = String(req.body.password);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const token = signToken({ sub: user.id, role: user.role });
    res.json({ token, user: serializeUser(user) });
  }
);

authRouter.get('/me', authenticate, async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  res.json({ user: serializeUser(user) });
});
