import { Request, Response, Router } from 'express';
import { body, param } from 'express-validator';
import { prisma } from '../../lib/prisma';
import { authenticate, requireRole } from '../../middleware/auth';
import { handleValidation } from '../../middleware/validate';
import { settlePrediction } from '../../utils/myanmarOdds';
import { fetchTodayFixtures } from '../../services/fixtures';
import { archiveOldMatches, runResultCheck } from '../../services/maintenance';
import { footballDayEnd, footballDayStart } from '../../utils/bettingDay';

export const matchesRouter = Router();

matchesRouter.use(authenticate, requireRole('ADMIN'));

matchesRouter.get('/today', async (_req, res) => {
  const result = await fetchTodayFixtures();
  res.json(result);
});

/**
 * Manual "Clear Old Matches Now": archive every match from a previous
 * 12:00 PM MMT betting cycle so the Home feed is reset for new uploads.
 */
matchesRouter.post('/archive', async (_req, res) => {
  const summary = await archiveOldMatches();
  res.json(summary);
});

/**
 * Delete pending (unstarted) matches from the current football day so admins can
 * cleanly re-publish today's slate. Settled/finished/void matches are preserved.
 */
matchesRouter.post('/clear-pending', async (_req, res) => {
  const now = new Date();
  const dayStart = footballDayStart(now);
  const dayEnd = footballDayEnd(now);

  const pendingMatches = await prisma.match.findMany({
    where: {
      kickoff: { gte: dayStart, lte: dayEnd },
      status: 'SCHEDULED',
      archivedAt: null,
      predictions: { none: { resultStatus: { not: 'PENDING' } } },
    },
    select: { id: true },
  });

  const orphanMatches = await prisma.match.findMany({
    where: {
      kickoff: { gte: dayStart, lte: dayEnd },
      archivedAt: null,
      predictions: { none: {} },
    },
    select: { id: true },
  });

  const ids = [...new Set([...pendingMatches.map((m) => m.id), ...orphanMatches.map((m) => m.id)])];
  if (ids.length === 0) {
    res.json({ deletedMatches: 0, deletedPredictions: 0, dayStart: dayStart.toISOString(), dayEnd: dayEnd.toISOString() });
    return;
  }

  const [deletedPredictions, deletedMatches] = await prisma.$transaction([
    prisma.prediction.deleteMany({ where: { matchId: { in: ids } } }),
    prisma.match.deleteMany({ where: { id: { in: ids } } }),
  ]);

  res.json({
    deletedMatches: deletedMatches.count,
    deletedPredictions: deletedPredictions.count,
    dayStart: dayStart.toISOString(),
    dayEnd: dayEnd.toISOString(),
  });
});

/**
 * Manual "⚡ Auto-Sync Results Now": fetch finished fixtures from
 * football-data.org + ESPN, fuzzy-match teams/date, then settle with the
 * existing Myanmar handicap rules. Kept alongside /auto-sync for old clients.
 */
async function handleAutoSync(_req: Request, res: Response) {
  try {
    const summary = await runResultCheck();
    res.json(summary);
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
}

matchesRouter.post('/auto-sync', handleAutoSync);
matchesRouter.post('/auto-check', handleAutoSync);

matchesRouter.get('/', async (_req, res) => {
  const matches = await prisma.match.findMany({
    include: {
      predictions: {
        select: {
          id: true,
          tip: true,
          tipType: true,
          resultStatus: true,
          profitUnits: true,
        },
      },
    },
    orderBy: { kickoff: 'desc' },
  });
  res.json({ matches });
});

matchesRouter.post(
  '/',
  body('league').isString().notEmpty(),
  body('homeTeam').isString().notEmpty(),
  body('awayTeam').isString().notEmpty(),
  body('kickoff').isISO8601(),
  handleValidation,
  async (req, res) => {
    const match = await prisma.match.create({
      data: {
        league: req.body.league,
        homeTeam: req.body.homeTeam,
        awayTeam: req.body.awayTeam,
        kickoff: new Date(req.body.kickoff),
      },
    });
    res.status(201).json({ match });
  }
);

/**
 * Record a final score and settle every prediction attached to the match.
 * Sending { status: "VOID" } voids the match and all of its predictions.
 */
matchesRouter.patch(
  '/:id/result',
  param('id').isString().notEmpty(),
  body('status').optional().isIn(['FINISHED', 'VOID']),
  body('homeScore').optional().isInt({ min: 0 }),
  body('awayScore').optional().isInt({ min: 0 }),
  handleValidation,
  async (req, res) => {
    const match = await prisma.match.findUnique({
      where: { id: req.params.id },
      include: { predictions: true },
    });
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    if (req.body.status === 'VOID') {
      const [updatedMatch] = await prisma.$transaction([
        prisma.match.update({
          where: { id: match.id },
          data: { status: 'VOID' },
        }),
        prisma.prediction.updateMany({
          where: { matchId: match.id },
          data: { resultStatus: 'VOID', profitUnits: 0, settledAt: new Date() },
        }),
      ]);
      res.json({ match: updatedMatch });
      return;
    }

    if (req.body.homeScore === undefined || req.body.awayScore === undefined) {
      res.status(400).json({ error: 'homeScore and awayScore are required' });
      return;
    }

    const homeScore = Number(req.body.homeScore);
    const awayScore = Number(req.body.awayScore);

    const updates = match.predictions.map((prediction) => {
      const settlement = settlePrediction(prediction, homeScore, awayScore);
      return prisma.prediction.update({
        where: { id: prediction.id },
        data: {
          resultStatus: settlement.outcome,
          profitUnits: settlement.profitUnits,
          settledAt: new Date(),
        },
      });
    });

    const [updatedMatch, ...updatedPredictions] = await prisma.$transaction([
      prisma.match.update({
        where: { id: match.id },
        data: { status: 'FINISHED', homeScore, awayScore, finalScore: `${homeScore} - ${awayScore}` },
      }),
      ...updates,
    ]);

    res.json({ match: updatedMatch, predictions: updatedPredictions });
  }
);
