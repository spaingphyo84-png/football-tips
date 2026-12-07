import { Router } from 'express';
import { body, param } from 'express-validator';
import { prisma } from '../../lib/prisma';
import { authenticate, requireRole } from '../../middleware/auth';
import { handleValidation } from '../../middleware/validate';
import { settlePrediction } from '../../utils/myanmarOdds';

export const matchesRouter = Router();

matchesRouter.use(authenticate, requireRole('ADMIN'));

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
          data: { resultStatus: 'VOID', profitUnits: 0 },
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
        },
      });
    });

    const [updatedMatch, ...updatedPredictions] = await prisma.$transaction([
      prisma.match.update({
        where: { id: match.id },
        data: { status: 'FINISHED', homeScore, awayScore },
      }),
      ...updates,
    ]);

    res.json({ match: updatedMatch, predictions: updatedPredictions });
  }
);
