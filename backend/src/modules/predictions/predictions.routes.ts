import { Router } from 'express';
import { body, param } from 'express-validator';
import { prisma } from '../../lib/prisma';
import { isVipActive, optionalAuth, requireRole, authenticate } from '../../middleware/auth';
import { handleValidation } from '../../middleware/validate';
import { computeStats } from '../../utils/stats';
import { parseMyanmarOdds } from '../../utils/myanmarOdds';
import { generatePredictionDraft } from '../../services/aiPrediction';

export const predictionsRouter = Router();

const TIP_TYPES = [
  'HOME_WIN',
  'DRAW',
  'AWAY_WIN',
  'OVER',
  'UNDER',
  'BTTS_YES',
  'BTTS_NO',
  'ASIAN_HANDICAP',
];

function serializePrediction(prediction: any, canViewFull: boolean) {
  return {
    id: prediction.id,
    matchId: prediction.matchId,
    match: prediction.match,
    tipType: prediction.tipType,
    tip: prediction.tip,
    confidence: prediction.confidence,
    analysis: canViewFull ? prediction.analysis : null,
    isFree: prediction.isFree,
    publishedAt: prediction.publishedAt,
    bodyOddsRaw: prediction.bodyOddsRaw,
    bodyGoalLine: prediction.bodyGoalLine,
    bodyModifierPct: prediction.bodyModifierPct,
    bodySelection: prediction.bodySelection,
    goalTotalRaw: prediction.goalTotalRaw,
    goalGoalLine: prediction.goalGoalLine,
    goalModifierPct: prediction.goalModifierPct,
    goalTotalSide: prediction.goalTotalSide,
    resultStatus: prediction.resultStatus,
    profitUnits: prediction.profitUnits,
    locked: !canViewFull,
  };
}

interface OddsFields {
  bodyOddsRaw?: string | null;
  bodyGoalLine?: number | null;
  bodyModifierPct?: number | null;
  bodySelection?: string | null;
  goalTotalRaw?: string | null;
  goalGoalLine?: number | null;
  goalModifierPct?: number | null;
  goalTotalSide?: string | null;
}

function normalizeOddsPayload(input: any, partial: boolean): { fields: OddsFields; error?: string } {
  const fields: OddsFields = {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(input, key);

  if (!partial || has('bodyOddsRaw')) {
    const raw = input.bodyOddsRaw;
    if (raw === undefined || raw === null || raw === '') {
      fields.bodyOddsRaw = null;
      fields.bodyGoalLine = null;
      fields.bodyModifierPct = null;
    } else {
      const parsed = parseMyanmarOdds(raw);
      if (!parsed) return { fields, error: 'Invalid Myanmar body odds notation' };
      fields.bodyOddsRaw = String(raw).trim();
      fields.bodyGoalLine = parsed.goalLine;
      fields.bodyModifierPct = parsed.modifierPct;
    }
  }

  if (has('bodySelection')) {
    const selection = input.bodySelection;
    if (selection === null || selection === '') fields.bodySelection = null;
    else if (selection === 'HOME' || selection === 'AWAY') fields.bodySelection = selection;
    else return { fields, error: 'bodySelection must be HOME or AWAY' };
  }

  if (!partial || has('goalTotalRaw')) {
    const raw = input.goalTotalRaw;
    if (raw === undefined || raw === null || raw === '') {
      fields.goalTotalRaw = null;
      fields.goalGoalLine = null;
      fields.goalModifierPct = null;
    } else {
      const parsed = parseMyanmarOdds(raw);
      if (!parsed) return { fields, error: 'Invalid Myanmar goal total odds notation' };
      fields.goalTotalRaw = String(raw).trim();
      fields.goalGoalLine = parsed.goalLine;
      fields.goalModifierPct = parsed.modifierPct;
    }
  }

  if (has('goalTotalSide')) {
    const side = input.goalTotalSide;
    if (side === null || side === '') fields.goalTotalSide = null;
    else if (side === 'OVER' || side === 'UNDER') fields.goalTotalSide = side;
    else return { fields, error: 'goalTotalSide must be OVER or UNDER' };
  }

  return { fields };
}

// ---- Public / visibility-gated reads ----

predictionsRouter.get('/stats', async (_req, res) => {
  const predictions = await prisma.prediction.findMany({
    include: { match: true },
  });
  res.json(computeStats(predictions as never));
});

predictionsRouter.get('/', optionalAuth, async (req, res) => {
  const canViewFull = isVipActive(req.user);
  const predictions = await prisma.prediction.findMany({
    where: canViewFull ? {} : { isFree: true },
    include: { match: true },
    orderBy: { publishedAt: 'desc' },
  });
  res.json({
    canViewFull,
    predictions: predictions.map((prediction) =>
      serializePrediction(prediction, canViewFull)
    ),
  });
});

// Locked VIP teasers: real upcoming premium picks with the tip/analysis hidden
// from non-VIP users so the public page can show compelling locked cards.
predictionsRouter.get('/teasers', optionalAuth, async (req, res) => {
  const canViewFull = isVipActive(req.user);
  const predictions = await prisma.prediction.findMany({
    where: { isFree: false },
    include: { match: true },
    orderBy: { publishedAt: 'desc' },
    take: 6,
  });

  res.json({
    canViewFull,
    teasers: predictions.map((prediction) => ({
      id: prediction.id,
      match: prediction.match,
      tipType: prediction.tipType,
      confidence: prediction.confidence,
      publishedAt: prediction.publishedAt,
      bodyOddsRaw: prediction.bodyOddsRaw,
      bodyGoalLine: prediction.bodyGoalLine,
      bodyModifierPct: prediction.bodyModifierPct,
      bodySelection: prediction.bodySelection,
      goalTotalRaw: prediction.goalTotalRaw,
      goalGoalLine: prediction.goalGoalLine,
      goalModifierPct: prediction.goalModifierPct,
      goalTotalSide: prediction.goalTotalSide,
      tip: canViewFull ? prediction.tip : null,
      analysis: canViewFull ? prediction.analysis : null,
      locked: !canViewFull,
    })),
  });
});

// Public historical tips log (settled only).
predictionsRouter.get('/history', async (_req, res) => {
  const predictions = await prisma.prediction.findMany({
    where: { resultStatus: { in: ['WIN', 'LOSS', 'PUSH', 'VOID'] } },
    include: { match: true },
    orderBy: { publishedAt: 'desc' },
    take: 100,
  });

  res.json({
    predictions: predictions.map((prediction) => ({
      id: prediction.id,
      match: prediction.match,
      tipType: prediction.tipType,
      tip: prediction.tip,
      confidence: prediction.confidence,
      isFree: prediction.isFree,
      publishedAt: prediction.publishedAt,
      bodyOddsRaw: prediction.bodyOddsRaw,
      bodySelection: prediction.bodySelection,
      goalTotalRaw: prediction.goalTotalRaw,
      goalTotalSide: prediction.goalTotalSide,
      resultStatus: prediction.resultStatus,
      profitUnits: prediction.profitUnits,
    })),
  });
});

predictionsRouter.get('/:id', optionalAuth, async (req, res) => {
  const prediction = await prisma.prediction.findUnique({
    where: { id: req.params.id },
    include: { match: true },
  });
  if (!prediction) {
    res.status(404).json({ error: 'Prediction not found' });
    return;
  }

  const canViewFull = isVipActive(req.user);
  if (!prediction.isFree && !canViewFull) {
    res.status(403).json({ error: 'Active VIP subscription required' });
    return;
  }

  res.json({ prediction: serializePrediction(prediction, canViewFull) });
});

// ---- Admin: AI draft generator ----

predictionsRouter.post(
  '/ai-draft',
  authenticate,
  requireRole('ADMIN'),
  body('league').isString().notEmpty(),
  body('homeTeam').isString().notEmpty(),
  body('awayTeam').isString().notEmpty(),
  body('bodyOddsRaw').optional({ nullable: true }).isString(),
  body('goalTotalRaw').optional({ nullable: true }).isString(),
  handleValidation,
  async (req, res) => {
    for (const [field, label] of [
      ['bodyOddsRaw', 'body'],
      ['goalTotalRaw', 'goal total'],
    ] as const) {
      const raw = req.body[field];
      if (raw !== undefined && raw !== null && raw !== '' && !parseMyanmarOdds(raw)) {
        res.status(400).json({ error: `Invalid Myanmar ${label} odds notation` });
        return;
      }
    }

    try {
      const draft = await generatePredictionDraft({
        league: req.body.league,
        homeTeam: req.body.homeTeam,
        awayTeam: req.body.awayTeam,
        kickoff: req.body.kickoff,
        bodyOddsRaw: req.body.bodyOddsRaw,
        bodySelection: req.body.bodySelection,
        goalTotalRaw: req.body.goalTotalRaw,
        goalTotalSide: req.body.goalTotalSide,
        homeStats: req.body.homeStats,
        awayStats: req.body.awayStats,
      });
      res.json({ draft });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  }
);

// ---- Admin: CRUD ----

predictionsRouter.post(
  '/',
  authenticate,
  requireRole('ADMIN'),
  body('tipType').isIn(TIP_TYPES),
  body('tip').isString().notEmpty(),
  body('confidence').isInt({ min: 0, max: 100 }),
  body('analysis').isString().notEmpty(),
  body('isFree').optional().isBoolean(),
  body('matchId').optional({ nullable: true }).isString(),
  handleValidation,
  async (req, res) => {
    const { fields, error } = normalizeOddsPayload(req.body, false);
    if (error) {
      res.status(400).json({ error });
      return;
    }

    if (req.body.tipType === 'ASIAN_HANDICAP' && (!fields.bodyOddsRaw || !fields.bodySelection)) {
      res.status(400).json({
        error: 'ASIAN_HANDICAP predictions require bodyOddsRaw and bodySelection',
      });
      return;
    }

    let matchConnect: any;
    if (req.body.matchId) {
      const match = await prisma.match.findUnique({ where: { id: req.body.matchId } });
      if (!match) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }
      matchConnect = { connect: { id: req.body.matchId } };
    } else {
      if (!req.body.league || !req.body.homeTeam || !req.body.awayTeam || !req.body.kickoff) {
        res.status(400).json({
          error: 'Provide matchId or league, homeTeam, awayTeam and kickoff',
        });
        return;
      }
      matchConnect = {
        create: {
          league: req.body.league,
          homeTeam: req.body.homeTeam,
          awayTeam: req.body.awayTeam,
          kickoff: new Date(req.body.kickoff),
        },
      };
    }

    const prediction = await prisma.prediction.create({
      data: {
        tipType: req.body.tipType,
        tip: req.body.tip,
        confidence: Number(req.body.confidence),
        analysis: req.body.analysis,
        isFree: req.body.isFree === true || req.body.isFree === 'true',
        ...fields,
        match: matchConnect,
      },
      include: { match: true },
    });

    res.status(201).json({ prediction: serializePrediction(prediction, true) });
  }
);

predictionsRouter.patch(
  '/:id',
  authenticate,
  requireRole('ADMIN'),
  param('id').isString().notEmpty(),
  body('tipType').optional().isIn(TIP_TYPES),
  body('confidence').optional().isInt({ min: 0, max: 100 }),
  handleValidation,
  async (req, res) => {
    const existing = await prisma.prediction.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      res.status(404).json({ error: 'Prediction not found' });
      return;
    }

    const { fields, error } = normalizeOddsPayload(req.body, true);
    if (error) {
      res.status(400).json({ error });
      return;
    }

    const effectiveTipType = req.body.tipType ?? existing.tipType;
    const effectiveBodyRaw =
      fields.bodyOddsRaw !== undefined ? fields.bodyOddsRaw : existing.bodyOddsRaw;
    const effectiveBodySelection =
      fields.bodySelection !== undefined ? fields.bodySelection : existing.bodySelection;
    if (
      effectiveTipType === 'ASIAN_HANDICAP' &&
      (!effectiveBodyRaw || !effectiveBodySelection)
    ) {
      res.status(400).json({
        error: 'ASIAN_HANDICAP predictions require bodyOddsRaw and bodySelection',
      });
      return;
    }

    const data: any = { ...fields };
    for (const key of ['tipType', 'tip', 'analysis'] as const) {
      if (req.body[key] !== undefined) data[key] = req.body[key];
    }
    if (req.body.confidence !== undefined) data.confidence = Number(req.body.confidence);
    if (req.body.isFree !== undefined) {
      data.isFree = req.body.isFree === true || req.body.isFree === 'true';
    }
    if (req.body.matchId !== undefined) data.matchId = req.body.matchId;

    const prediction = await prisma.prediction.update({
      where: { id: req.params.id },
      data,
      include: { match: true },
    });

    res.json({ prediction: serializePrediction(prediction, true) });
  }
);

predictionsRouter.delete(
  '/:id',
  authenticate,
  requireRole('ADMIN'),
  async (req, res) => {
    const existing = await prisma.prediction.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      res.status(404).json({ error: 'Prediction not found' });
      return;
    }
    await prisma.prediction.delete({ where: { id: req.params.id } });
    res.status(204).send();
  }
);
