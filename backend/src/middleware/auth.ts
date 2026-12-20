import { NextFunction, Request, Response } from 'express';
import { verifyToken } from '../lib/jwt';
import { prisma } from '../lib/prisma';
import { env } from '../config/env';

export interface AuthUser {
  id: string;
  email: string;
  role: string;
  vipExpiresAt: Date | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function extractToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) return header.slice('Bearer '.length).trim();
  // Fallback for safe GET navigations (e.g. receipt file links opened in a new tab).
  if (req.method === 'GET') {
    const q = req.query.token;
    if (typeof q === 'string' && q.trim()) return q.trim();
  }
  return null;
}

async function loadUserFromToken(token: string): Promise<AuthUser | null> {
  try {
    const payload = verifyToken(token);
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) return null;
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      vipExpiresAt: user.vipExpiresAt,
    };
  } catch {
    return null;
  }
}

/** Require a valid JWT. Attaches `req.user`. */
export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const user = await loadUserFromToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  req.user = user;
  next();
}

/** Attach `req.user` when a valid token is present; otherwise continue as guest. */
export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractToken(req);
  if (token) {
    const user = await loadUserFromToken(token);
    if (user) req.user = user;
  }
  next();
}

export function isVipActive(
  user: Pick<AuthUser, 'role' | 'vipExpiresAt'> | undefined
): boolean {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  if (user.role !== 'VIP') return false;
  return !!user.vipExpiresAt && user.vipExpiresAt.getTime() > Date.now();
}

/** Allow only the given roles. Admin is not implicitly allowed unless listed. */
export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Insufficient permissions' });
      return;
    }
    next();
  };
}

/** Allow active VIP users and admins. */
export function requireVip(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (!isVipActive(req.user)) {
    res.status(403).json({ error: 'Active VIP subscription required' });
    return;
  }
  next();
}

/**
 * Allow an admin JWT OR a shared SYSTEM_SYNC_TOKEN (used by GitHub Actions /
 * external cron). When the system token matches, it is treated as full admin
 * for automation endpoints. Configure SYSTEM_SYNC_TOKEN in production.
 */
export async function requireSystemOrAdmin(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractToken(req);
  if (token && env.systemSyncToken && token === env.systemSyncToken) {
    // Grant a synthetic admin principal for automation without a DB user row.
    req.user = {
      id: 'system-sync',
      email: 'system@automation.local',
      role: 'ADMIN',
      vipExpiresAt: null,
    };
    next();
    return;
  }

  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const user = await loadUserFromToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  if (user.role !== 'ADMIN') {
    res.status(403).json({ error: 'Insufficient permissions' });
    return;
  }

  req.user = user;
  next();
}
