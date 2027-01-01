import { Request, Response, Router } from 'express';
import { body, param } from 'express-validator';
import { prisma } from '../../lib/prisma';
import { isVipActive, optionalAuth, requireRole, authenticate, requireSystemOrAdmin } from '../../middleware/auth';
import { handleValidation } from '../../middleware/validate';
import { computeStats } from '../../utils/stats';
import { cleanMyanmarOddsRaw, parseMyanmarOdds } from '../../utils/myanmarOdds';
import { generatePredictionDraft } from '../../services/aiPrediction';
import { extractMatchesFromImport, ExtractedMatch } from '../../services/matchExtraction';
import { extractResultsFromImport } from '../../services/resultExtraction';
import { settleExtractedResults } from '../../services/resultSettlement';
import {
  freezePublishFields,
  planConfidenceTiers,
} from '../../services/banker';
import { normalizeTeamName, teamNameSimilarity } from '../../utils/teamMatch';
import { uploadImportImage } from '../../middleware/upload';
import { ApiError } from '../../middleware/error';
import {
  bettingCycleLabel,
  footballDayEnd,
  footballDayStart,
  footballDayWindowLabel,
} from '../../utils/bettingDay';
import { broadcastFreePicks } from '../../services/telegram';
import { resolveMarketConsensus, type MarketConsensus } from '../../services/marketConsensus';
import { applyMarketAlignment } from '../../utils/marketAlignment';
import { env } from '../../config/env';
import {
  runAutoSlate,
  type AutoSlateSummary,
  type PreparedSlateItem,
  getSlateSyncStatus,
  recordAutoSyncResult,
  setAutoSyncJobRunning,
  resetLegacyOcrStats,
  promoteSkippedToFree,
  countActiveFootballDayMatches,
  SLATE_MIN_ACTIVE_MATCHES,
  purgePre2027LegacySettlements,
  VIP_MIN_WIN_PROBABILITY,
  VIP_MIN_DC_PROBABILITY,
  type VipSelectionEvaluation,
  type VipPickSpec,
} from '../../services/autoDailySlate';
import { runResultCheck as syncResults } from '../../services/autoSettlement';
import { buildDailyThreeFoldCombo, serializeDailyCombo } from '../../services/dailyCombo';
import {
  broadcastDailySlateDigest,
  isTelegramDigestConfigured,
} from '../../services/telegramBroadcast';
import {
  computeMarketWinRates,
  extractConsensusOneXTwo,
  gradeBtts,
  gradeDoubleChance,
  gradeHtFt,
  isMyanmarHitStatus,
  normalizeBttsCode,
  normalizeDoubleChanceCode,
  normalizeHtFtCode,
  normalizeSpecialMarketType,
  resolveActualGoals,
  resolveInternationalOdds,
} from '../../utils/marketGrading';
import { enrichHistoryMarketData } from '../../services/internationalOddsEnrichment';

export const predictionsRouter = Router();

const PUBLIC_ACTIVE_LOOKBACK_MS = 3 * 60 * 60 * 1000;
const PUBLIC_ACTIVE_LOOKAHEAD_MS = 36 * 60 * 60 * 1000;
const TONIGHT_VIP_WINDOW_MS = 24 * 60 * 60 * 1000;
const VISITOR_TOP_UP_COOLDOWN_MS = 5 * 60 * 1000;
const CRON_SYNC_LOCK_MS = 10 * 60 * 1000;
let lastVisitorTopUpAt = 0;
let lastCronSyncAt = 0;
let cronSyncInFlight = false;
const VERCEL_CRON_AWAIT = Boolean(process.env.VERCEL);
const CRON_AWAIT_DEADLINE_MS = 45_000;

function activeHomeFeedWhere(
  cycleStart: Date,
  cycleEnd: Date,
  activeFrom: Date,
  activeTo: Date
) {
  return {
    isSkipped: false,
    match: {
      archivedAt: null,
      status: { not: 'VOID' },
      OR: [
        {
          status: { not: 'FINISHED' },
          OR: [
            { kickoff: { gte: cycleStart, lte: cycleEnd } },
            { kickoff: { gte: activeFrom, lte: activeTo } },
          ],
        },
        { status: 'FINISHED', kickoff: { gte: activeFrom, lte: activeTo } },
      ],
    },
  };
}

function byKickoffAsc(a: any, b: any): number {
  return (
    new Date(a.match?.kickoff ?? 0).getTime() - new Date(b.match?.kickoff ?? 0).getTime() ||
    (a.displayOrder ?? 0) - (b.displayOrder ?? 0) ||
    new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime() ||
    String(a.id).localeCompare(String(b.id))
  );
}

const TIP_TYPES = [
  'HOME_WIN',
  'DRAW',
  'AWAY_WIN',
  'OVER',
  'UNDER',
  'BTTS_YES',
  'BTTS_NO',
  'ASIAN_HANDICAP',
  'DOUBLE_CHANCE',
];

/**
 * Build an editable preview draft from compact extraction data without a second
 * Groq call. The screenshot extraction already returns a one-sentence analysis.
 */
function defaultSpecialMarketForMatch(match: {
  homeTeam: string;
  awayTeam: string;
  favoriteSide?: string | null;
  bodyOddsRaw?: string | null;
  goalTotalRaw?: string | null;
  goalTotalSide?: string | null;
}) {
  const body = match.bodyOddsRaw ? parseMyanmarOdds(match.bodyOddsRaw) : null;
  const goal = match.goalTotalRaw ? parseMyanmarOdds(match.goalTotalRaw) : null;
  const favAway = match.favoriteSide === 'AWAY';
  const doubleChance = favAway ? 'X2 (Draw or Away)' : '1X (Home or Draw)';
  const btts = (goal && (goal.goalLine >= 3 || match.goalTotalSide === 'UNDER')) ? 'No (NG)' : (goal && goal.goalLine <= 2 ? 'No (NG)' : 'Yes (GG)');
  const htFt = favAway ? 'X/2' : '1/1';
  return { type: 'DOUBLE_CHANCE', doubleChance, btts, htFt };
}

function draftFromExtractedMatch(match: ExtractedMatch) {
  const body = match.bodyOddsRaw ? parseMyanmarOdds(match.bodyOddsRaw) : null;
  const goal = match.goalTotalRaw ? parseMyanmarOdds(match.goalTotalRaw) : null;

  let tipType = 'HOME_WIN';
  let tip = `${match.homeTeam} to win`;
  let confidence = 62;
  let fallbackAnalysis = `${match.homeTeam} vs ${match.awayTeam}: no Myanmar odds were visible.`;

  if (body) {
    const selection =
      match.bodySelection === 'AWAY' || match.bodySelection === 'HOME'
        ? match.bodySelection
        : match.favoriteSide === 'AWAY'
          ? 'AWAY'
          : 'HOME';
    const team = selection === 'AWAY' ? match.awayTeam : match.homeTeam;
    const underdog = selection === 'AWAY' ? match.homeTeam : match.awayTeam;
    const isUnderdogPick =
      (match.favoriteSide === 'HOME' && selection === 'AWAY') ||
      (match.favoriteSide === 'AWAY' && selection === 'HOME');
    const isTrap = body.modifierPct <= -0.75;
    tipType = 'ASIAN_HANDICAP';
    tip = `${team} ${match.bodyOddsRaw}`;
    confidence = isTrap ? 60 : body.goalLine > 0 ? 69 : 66;
    fallbackAnalysis = isUnderdogPick
      ? `Body ${match.bodyOddsRaw} favors ${underdog}, but value leans to underdog ${team} at line ${body.goalLine}.`
      : `Body ${match.bodyOddsRaw} backs ${team} at goal line ${body.goalLine}.`;
  } else if (goal) {
    const side = match.goalTotalSide === 'UNDER' ? 'UNDER' : 'OVER';
    tipType = side;
    tip = `${side === 'OVER' ? 'Over' : 'Under'} ${goal.goalLine}`;
    confidence = 64;
    fallbackAnalysis = `Goal ${match.goalTotalRaw} sets the total at ${goal.goalLine} (${side}).`;
  }

  const special = defaultSpecialMarketForMatch(match);
  // Reconcile with default predicted score to avoid contradictions.
  let dc = special.doubleChance;
  let btts = special.btts;
  let htft = special.htFt;
  let best = special.type as 'DOUBLE_CHANCE' | 'BTTS' | 'HT_FT';
  const predictedScore = '1 - 0';
  const sm = predictedScore.match(/(\d+)\s*[-:]\s*(\d+)/);
  if (sm) {
    const hg = Number(sm[1]); const ag = Number(sm[2]);
    btts = hg > 0 && ag > 0 ? 'Yes (GG)' : 'No (NG)';
    if (hg > ag) dc = '1X (Home or Draw)';
    else if (ag > hg) dc = 'X2 (Draw or Away)';
    else dc = match.favoriteSide === 'AWAY' ? 'X2 (Draw or Away)' : '1X (Home or Draw)';
    if (hg > ag) htft = hg >= 2 && ag === 0 ? '1/1' : 'X/1';
    else if (ag > hg) htft = ag >= 2 && hg === 0 ? '2/2' : 'X/2';
    else htft = hg === 0 && ag === 0 ? 'X/X' : '1/X';
    const goalDiff = Math.abs(hg - ag); const total = hg + ag;
    if (goalDiff === 0) best = btts === 'Yes (GG)' ? 'BTTS' : 'DOUBLE_CHANCE';
    else if (goalDiff >= 2) best = 'DOUBLE_CHANCE';
    else if (total >= 3 && btts === 'Yes (GG)') best = 'BTTS';
    else best = 'DOUBLE_CHANCE';
  }
  const pick = best === 'BTTS' ? `BTTS: ${btts}` : best === 'HT_FT' ? `HT/FT: ${htft}` : dc;
  return {
    tipType,
    tip,
    confidence,
    analysis: match.analysis ?? fallbackAnalysis,
    predictedScore,
    recommendedPick: tip,
    draftProvider: 'extract',
    bestSpecialMarketType: best,
    bestSpecialMarketPick: pick,
    specialDoubleChance: dc,
    specialBtts: btts,
    specialHtFt: htft,
  };
}

function consensusOverride(raw: unknown): MarketConsensus | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Partial<MarketConsensus>;
  if (!value.implied || !value.odds) return null;
  return value as MarketConsensus;
}

async function alignExtractedDraft(
  match: ExtractedMatch,
  draft: ReturnType<typeof draftFromExtractedMatch>
): Promise<{
  draft: ReturnType<typeof draftFromExtractedMatch> & {
    vipEligible: boolean;
    bodySelection?: string | null;
    goalTotalSide?: string | null;
  };
  consensus: MarketConsensus | null;
}> {
  const consensus =
    env.nodeEnv === 'test'
      ? null
      : await resolveMarketConsensus({
          league: match.league,
          homeTeam: match.homeTeam,
          awayTeam: match.awayTeam,
          kickoff: match.kickoff,
        }).catch((err) => {
          console.warn('[predictions] consensus lookup failed:', (err as Error).message);
          return null;
        });

  const aligned = applyMarketAlignment({
    draft: {
      ...draft,
      provider: 'extract',
    },
    consensus,
    favoriteSide: match.favoriteSide ?? '',
    bodySelection: match.bodySelection,
    goalTotalSide: match.goalTotalSide,
    bodyOddsRaw: match.bodyOddsRaw,
    goalTotalRaw: match.goalTotalRaw,
    body: match.bodyOddsRaw ? parseMyanmarOdds(match.bodyOddsRaw) : null,
    goal: match.goalTotalRaw ? parseMyanmarOdds(match.goalTotalRaw) : null,
    homeTeam: match.homeTeam,
    awayTeam: match.awayTeam,
  });

  return {
    draft: {
      ...draft,
      tipType: aligned.tipType,
      tip: aligned.tip,
      confidence: aligned.confidence,
      analysis: aligned.analysis,
      recommendedPick: aligned.recommendedPick,
      predictedScore: aligned.predictedScore,
      vipEligible: aligned.vipEligible,
      bodySelection: aligned.bodySelection,
      goalTotalSide: aligned.goalTotalSide,
    },
    consensus,
  };
}

function normalizeDc(v: unknown): string | null {
  const raw = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (/\b1\s*X\b/.test(raw) || raw.includes('HOME OR DRAW')) return '1X (Home or Draw)';
  if (/\bX\s*2\b/.test(raw) || raw.includes('DRAW OR AWAY')) return 'X2 (Draw or Away)';
  if (/\b12\b/.test(raw) || raw.includes('HOME OR AWAY')) return '12 (Home or Away)';
  return null;
}
function normalizeBtts(v: unknown): string | null {
  const raw = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (/\bYES\b/.test(raw) || /\bGG\b/.test(raw)) return 'Yes (GG)';
  if (/\bNO\b/.test(raw) || /\bNG\b/.test(raw)) return 'No (NG)';
  return null;
}
function normalizeHtft(v: unknown): string | null {
  const raw = typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, '') : '';
  const m = raw.match(/([12X])\/([12X])/);
  return m ? `${m[1]}/${m[2]}` : null;
}
function inferSpecialMarkets(prediction: any) {
  const existingDc = normalizeDc(prediction.specialDoubleChance);
  const existingBtts = normalizeBtts(prediction.specialBtts);
  const existingHtft = normalizeHtft(prediction.specialHtFt);
  const bestType = (prediction.bestSpecialMarketType === 'DOUBLE_CHANCE' || prediction.bestSpecialMarketType === 'BTTS' || prediction.bestSpecialMarketType === 'HT_FT')
    ? prediction.bestSpecialMarketType
    : (normalizeDc(prediction.bestSpecialMarketPick) ? 'DOUBLE_CHANCE' : normalizeBtts(prediction.bestSpecialMarketPick) ? 'BTTS' : normalizeHtft(prediction.bestSpecialMarketPick) ? 'HT_FT' : null);

  const favAway = prediction.bodySelection === 'AWAY';
  let dc = existingDc ?? (favAway ? 'X2 (Draw or Away)' : '1X (Home or Draw)');
  let btts = existingBtts ?? (((prediction.goalGoalLine ?? 2) >= 3 || prediction.goalTotalSide === 'OVER') ? 'Yes (GG)' : 'No (NG)');
  let htft = existingHtft ?? (favAway ? 'X/2' : '1/1');

  // Backward compat: if only bestSpecialMarketPick exists, place it into the right slot.
  const pick = typeof prediction.bestSpecialMarketPick === 'string' ? prediction.bestSpecialMarketPick : '';
  const pickDc = normalizeDc(pick);
  const pickBtts = normalizeBtts(pick);
  const pickHtft = normalizeHtft(pick);
  if (!existingDc && pickDc) dc = pickDc;
  if (!existingBtts && pickBtts) btts = pickBtts;
  if (!existingHtft && pickHtft) htft = pickHtft;

  // Enforce consistency with predicted score.
  const scoreMatch = String(prediction.predictedScore ?? '').trim().match(/(\d+)\s*[-:]\s*(\d+)/);
  let resolvedBest: 'DOUBLE_CHANCE' | 'BTTS' | 'HT_FT' = (bestType ?? 'DOUBLE_CHANCE') as any;
  if (scoreMatch) {
    const home = Number(scoreMatch[1]);
    const away = Number(scoreMatch[2]);
    btts = home > 0 && away > 0 ? 'Yes (GG)' : 'No (NG)';
    if (home > away) dc = '1X (Home or Draw)';
    else if (away > home) dc = 'X2 (Draw or Away)';
    else dc = favAway ? 'X2 (Draw or Away)' : '1X (Home or Draw)';

    if (home > away) htft = home >= 2 && away === 0 ? '1/1' : 'X/1';
    else if (away > home) htft = away >= 2 && home === 0 ? '2/2' : 'X/2';
    else htft = home === 0 && away === 0 ? 'X/X' : '1/X';

    const goalDiff = Math.abs(home - away);
    const total = home + away;
    const dominant = goalDiff >= 2 && Math.min(home, away) === 0 && (Math.max(home, away) === 2 || Math.max(home, away) === 3);
    if (bestType === 'HT_FT' && dominant && Number(prediction.confidence ?? 0) >= 90) resolvedBest = 'HT_FT';
    else if (goalDiff === 0) resolvedBest = btts === 'Yes (GG)' ? 'BTTS' : 'DOUBLE_CHANCE';
    else if (goalDiff >= 2) resolvedBest = 'DOUBLE_CHANCE';
    else if (total >= 3 && btts === 'Yes (GG)') resolvedBest = 'BTTS';
    else resolvedBest = 'DOUBLE_CHANCE';
  }

  return { specialDoubleChance: dc, specialBtts: btts, specialHtFt: htft, bestSpecialMarketType: resolvedBest };
}

function serializePrediction(prediction: any, canViewFull: boolean) {
  const locked = !prediction.isFree && !canViewFull;
  const specials = inferSpecialMarkets(prediction);
  const bestPick = specials.bestSpecialMarketType === 'BTTS'
    ? `BTTS: ${specials.specialBtts}`
    : specials.bestSpecialMarketType === 'HT_FT'
      ? `HT/FT: ${specials.specialHtFt}`
      : specials.specialDoubleChance;
  return {
    id: prediction.id,
    matchId: prediction.matchId,
    match: prediction.match,
    // Keep tipType visible for card labeling; sensitive pick details are nulled below when locked.
    tipType: prediction.tipType,
    tip: locked ? null : prediction.tip,
    confidence: prediction.confidence,
    analysis: locked ? null : prediction.analysis,
    predictedScore: locked ? null : prediction.predictedScore,
    recommendedPick: locked ? null : prediction.recommendedPick,
    bestSpecialMarketType: specials.bestSpecialMarketType,
    bestSpecialMarketPick: locked ? null : (prediction.bestSpecialMarketPick ?? bestPick),
    specialDoubleChance: locked ? null : specials.specialDoubleChance,
    specialBtts: locked ? null : specials.specialBtts,
    specialHtFt: locked ? null : specials.specialHtFt,
    isFree: prediction.isFree,
    isVip: !prediction.isFree,
    isBanker: prediction.isBanker,
    isSuperBanker: Boolean(prediction.isSuperBanker),
    isSkipped: prediction.isSkipped,
    displayOrder: prediction.displayOrder ?? 0,
    publishedAt: prediction.publishedAt,
    bodyOddsRaw: locked ? null : prediction.bodyOddsRaw,
    bodyGoalLine: locked ? null : prediction.bodyGoalLine,
    bodyModifierPct: locked ? null : prediction.bodyModifierPct,
    bodySelection: locked ? null : prediction.bodySelection,
    goalTotalRaw: locked ? null : prediction.goalTotalRaw,
    goalGoalLine: locked ? null : prediction.goalGoalLine,
    goalModifierPct: locked ? null : prediction.goalModifierPct,
    goalTotalSide: locked ? null : prediction.goalTotalSide,
    resultStatus: prediction.resultStatus,
    profitUnits: prediction.profitUnits,
    settledAt: prediction.settledAt,
    locked,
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
      fields.bodyOddsRaw = cleanMyanmarOddsRaw(raw);
      fields.bodyGoalLine = parsed.goalLine;
      fields.bodyModifierPct = parsed.modifierPct;
    }
  }

  if (has('bodySelection')) {
    const selection = input.bodySelection;
    if (selection === null || selection === undefined || selection === '') fields.bodySelection = null;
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
      fields.goalTotalRaw = cleanMyanmarOddsRaw(raw);
      fields.goalGoalLine = parsed.goalLine;
      fields.goalModifierPct = parsed.modifierPct;
    }
  }

  if (has('goalTotalSide')) {
    const side = input.goalTotalSide;
    if (side === null || side === undefined || side === '') fields.goalTotalSide = null;
    else if (side === 'OVER' || side === 'UNDER') fields.goalTotalSide = side;
    else return { fields, error: 'goalTotalSide must be OVER or UNDER' };
  }

  return { fields };
}

function optionalDecimalOdds(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = typeof value === 'string' ? Number(value.trim()) : Number(value);
  if (!Number.isFinite(num) || num <= 1 || num >= 1000) return NaN;
  return Math.round(num * 100) / 100;
}

function normalizeSpecialAndIntlFields(
  input: any,
  partial: boolean
): { fields: Record<string, unknown>; error?: string } {
  const fields: Record<string, unknown> = {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(input, key);
  const firstDefined = (...keys: string[]) => {
    for (const key of keys) if (has(key)) return input[key];
    return undefined;
  };

  const dc = firstDefined('specialDoubleChance', 'doubleChance');
  if (!partial || dc !== undefined) {
    fields.specialDoubleChance = dc == null || String(dc).trim() === '' ? null : String(dc).trim();
  }
  const btts = firstDefined('specialBtts', 'btts');
  if (!partial || btts !== undefined) {
    fields.specialBtts = btts == null || String(btts).trim() === '' ? null : String(btts).trim();
  }
  const htFt = firstDefined('specialHtFt', 'htFt');
  if (!partial || htFt !== undefined) {
    fields.specialHtFt = htFt == null || String(htFt).trim() === '' ? null : String(htFt).trim();
  }

  const bestRaw = firstDefined('bestSpecialMarketType', 'bestSpecialMarket');
  if (bestRaw !== undefined) {
    fields.bestSpecialMarketType =
      bestRaw == null || String(bestRaw).trim() === ''
        ? null
        : (normalizeSpecialMarketType(bestRaw) ?? String(bestRaw).trim().toUpperCase());
  }
  if (has('bestSpecialMarketPick')) {
    fields.bestSpecialMarketPick =
      input.bestSpecialMarketPick == null || String(input.bestSpecialMarketPick).trim() === ''
        ? null
        : String(input.bestSpecialMarketPick).trim();
  }

  const oddsObj = input.odds1x2 ?? input.internationalOdds ?? {};
  const homeOdds = optionalDecimalOdds(firstDefined('intlHomeOdds', 'homeOdds') ?? oddsObj.home);
  const drawOdds = optionalDecimalOdds(firstDefined('intlDrawOdds', 'drawOdds') ?? oddsObj.draw);
  const awayOdds = optionalDecimalOdds(firstDefined('intlAwayOdds', 'awayOdds') ?? oddsObj.away);
  if (Number.isNaN(homeOdds) || Number.isNaN(drawOdds) || Number.isNaN(awayOdds)) {
    return { fields, error: 'International 1X2 decimal odds must be numbers greater than 1' };
  }
  const touchedHome = has('intlHomeOdds') || has('homeOdds') || oddsObj.home !== undefined;
  const touchedDraw = has('intlDrawOdds') || has('drawOdds') || oddsObj.draw !== undefined;
  const touchedAway = has('intlAwayOdds') || has('awayOdds') || oddsObj.away !== undefined;
  if (!partial || touchedHome) fields.intlHomeOdds = homeOdds;
  if (!partial || touchedDraw) fields.intlDrawOdds = drawOdds;
  if (!partial || touchedAway) fields.intlAwayOdds = awayOdds;
  if (fields.intlHomeOdds != null && fields.intlDrawOdds != null && fields.intlAwayOdds != null) {
    fields.intlOddsSource = 'bookmaker';
  }

  return { fields };
}

interface PreparedImportItem {
  vipEligible?: boolean;
  match: { league: string; homeTeam: string; awayTeam: string; kickoff: Date };
  prediction: {
    tipType: string;
    tip: string;
    confidence: number;
    analysis: string;
    predictedScore?: string | null;
    recommendedPick?: string | null;
    bestSpecialMarketType?: string | null;
    bestSpecialMarketPick?: string | null;
    specialDoubleChance?: string | null;
    specialBtts?: string | null;
    specialHtFt?: string | null;
    isFree: boolean;
    bodyOddsRaw?: string | null;
    bodyGoalLine?: number | null;
    bodyModifierPct?: number | null;
    bodySelection?: string | null;
    goalTotalRaw?: string | null;
    goalGoalLine?: number | null;
    goalModifierPct?: number | null;
    goalTotalSide?: string | null;
    intlHomeOdds?: number | null;
    intlDrawOdds?: number | null;
    intlAwayOdds?: number | null;
    intlOddsSource?: string | null;
  };
}

function importError(message: string): ApiError {
  const error: ApiError = new Error(message);
  error.status = 400;
  return error;
}

function preparePublishItem(raw: any, index: number): PreparedImportItem {
  const label = `Match ${index + 1}`;
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

  const league = text(raw?.league);
  const homeTeam = text(raw?.homeTeam);
  const awayTeam = text(raw?.awayTeam);
  if (!league || !homeTeam || !awayTeam) {
    throw importError(`${label}: league, homeTeam and awayTeam are required`);
  }

  const kickoff = new Date(String(raw?.kickoff ?? ''));
  if (Number.isNaN(kickoff.getTime())) throw importError(`${label}: invalid kickoff`);

  const tipType = text(raw?.tipType);
  if (!TIP_TYPES.includes(tipType)) throw importError(`${label}: invalid tip type`);

  const tip = text(raw?.tip);
  if (!tip) throw importError(`${label}: tip is required`);
  const analysis = text(raw?.analysis) || 'Imported prediction.';
  const predictedScore = text(raw?.predictedScore) || null;
  const recommendedPick = text(raw?.recommendedPick) || null;

  const confidenceNumber = Number(raw?.confidence);
  if (!Number.isFinite(confidenceNumber)) {
    throw importError(`${label}: confidence must be a number`);
  }
  const isFree = raw?.isFree === true || raw?.isFree === 'true';
  const vipEligible = raw?.vipEligible === undefined ? undefined : raw.vipEligible === true;
  // Keep the raw AI confidence for ranking; tier ranges are enforced only after
  // the whole batch has been sorted by confidence (see createPreparedBatch).
  const confidence = Math.max(0, Math.min(100, Math.round(confidenceNumber)));

  const { fields, error } = normalizeOddsPayload(raw ?? {}, false);
  if (error) throw importError(`${label}: ${error}`);

  let bodySelection = fields.bodySelection ?? (fields.bodyOddsRaw ? 'HOME' : null);
  const goalTotalSide =
    fields.goalTotalSide ??
    (fields.goalTotalRaw ? (tipType === 'UNDER' ? 'UNDER' : 'OVER') : null);

  if (tipType === 'ASIAN_HANDICAP' && (!fields.bodyOddsRaw || !bodySelection)) {
    throw importError(`${label}: Body odds and selection are required for a body handicap tip`);
  }

  const bestSpecialMarketType =
    typeof raw?.bestSpecialMarketType === 'string' && raw.bestSpecialMarketType.trim()
      ? raw.bestSpecialMarketType.trim().toUpperCase().replace(/[\s/-]+/g, '_')
      : (typeof raw?.bestSpecialMarket === 'string' && raw.bestSpecialMarket.trim()
        ? raw.bestSpecialMarket.trim().toUpperCase().replace(/[\s/-]+/g, '_')
        : null);
  const bestSpecialMarketPick =
    typeof raw?.bestSpecialMarketPick === 'string' && raw.bestSpecialMarketPick.trim()
      ? raw.bestSpecialMarketPick.trim()
      : null;
  let specialDoubleChance = typeof raw?.specialDoubleChance === 'string' && raw.specialDoubleChance.trim() ? raw.specialDoubleChance.trim() : (typeof raw?.doubleChance === 'string' && raw.doubleChance.trim() ? raw.doubleChance.trim() : null);
  if (tipType === 'DOUBLE_CHANCE') {
    if (!specialDoubleChance) specialDoubleChance = bodySelection === 'AWAY' ? 'X2' : '1X';
    if (!bodySelection) {
      const code = normalizeDoubleChanceCode(specialDoubleChance) ?? String(specialDoubleChance).toUpperCase();
      bodySelection = code.includes('X2') && !code.includes('1X') ? 'AWAY' : 'HOME';
    }
  }
  const specialBtts = typeof raw?.specialBtts === 'string' && raw.specialBtts.trim() ? raw.specialBtts.trim() : (typeof raw?.btts === 'string' && raw.btts.trim() ? raw.btts.trim() : null);
  const specialHtFt = typeof raw?.specialHtFt === 'string' && raw.specialHtFt.trim() ? raw.specialHtFt.trim() : (typeof raw?.htFt === 'string' && raw.htFt.trim() ? raw.htFt.trim() : null);
  const consensusOneXTwo = extractConsensusOneXTwo(raw?.marketConsensus);
  const explicitHome = optionalDecimalOdds(raw?.intlHomeOdds ?? raw?.homeOdds ?? raw?.odds1x2?.home);
  const explicitDraw = optionalDecimalOdds(raw?.intlDrawOdds ?? raw?.drawOdds ?? raw?.odds1x2?.draw);
  const explicitAway = optionalDecimalOdds(raw?.intlAwayOdds ?? raw?.awayOdds ?? raw?.odds1x2?.away);
  const hasExplicitOneXTwo =
    explicitHome != null && !Number.isNaN(explicitHome) &&
    explicitDraw != null && !Number.isNaN(explicitDraw) &&
    explicitAway != null && !Number.isNaN(explicitAway);
  const intlOdds = hasExplicitOneXTwo
    ? { home: explicitHome, draw: explicitDraw, away: explicitAway }
    : consensusOneXTwo;
  const normalizedBestType = bestSpecialMarketType
    ? (normalizeSpecialMarketType(bestSpecialMarketType) ?? bestSpecialMarketType)
    : null;

  return {
    vipEligible,
    match: { league, homeTeam, awayTeam, kickoff },
    prediction: {
      tipType,
      tip,
      confidence,
      analysis,
      predictedScore,
      recommendedPick,
      bestSpecialMarketType: normalizedBestType,
      bestSpecialMarketPick,
      specialDoubleChance,
      specialBtts,
      specialHtFt,
      intlHomeOdds: intlOdds?.home ?? null,
      intlDrawOdds: intlOdds?.draw ?? null,
      intlAwayOdds: intlOdds?.away ?? null,
      intlOddsSource: intlOdds ? (hasExplicitOneXTwo ? 'bookmaker' : 'consensus') : null,
      isFree,
      ...fields,
      bodySelection,
      goalTotalSide,
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Random 1.5-2s stagger between sequential AI calls to respect rate limits. */
function staggerDelay(): number {
  // Keep unit/integration tests fast and deterministic.
  if (env.nodeEnv === 'test') return 0;
  return 1500 + Math.floor(Math.random() * 500);
}

/**
 * Call generatePredictionDraft with exponential backoff retry on rate limits /
 * transient failures so a Groq 429 never breaks the whole batch. Returns null
 * (graceful fallback) after retries so the caller can skip the fixture.
 */
async function generateDraftWithBackoff(input: Parameters<typeof generatePredictionDraft>[0]): Promise<Awaited<ReturnType<typeof generatePredictionDraft>> | null> {
  const MAX_ATTEMPTS = 3;
  const BASE = 2000;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await generatePredictionDraft(input);
    } catch (err) {
      const message = (err as Error).message ?? '';
      const isRetryable =
        /429|rate.?limit|timeout|abort|ECONN|could not fetch|network/i.test(message) ||
        attempt < MAX_ATTEMPTS;
      if (!isRetryable) return null;
      if (attempt === MAX_ATTEMPTS) return null;
      await sleep(BASE * 2 ** (attempt - 1));
    }
  }
  return null;
}

interface SkippedDetail {
  raw: any;
  index: number;
}

function isHeadlineLeague(league: string): number {
  const l = league.toLowerCase();
  if (/(champions league|premier league|la liga\b|serie a\b|bundesliga\b|ligue 1\b|europa league)/.test(l)) return 3;
  if (/(championship|eredivisie|primeira|primeira liga|liga mx|brasileirao|mls|major league soccer|saudi|j1|serie b|la liga 2)/.test(l)) return 2;
  return 1;
}

async function prepareAutoPublishItems(
  rawItems: any[],
  allowMissingOdds: boolean,
  options: { groqLimit?: number } = {}
): Promise<PreparedImportItem[]> {
  const prepared: PreparedImportItem[] = [];
  const groqLimit = options.groqLimit ?? (allowMissingOdds ? 15 : rawItems.length);

  // Rank so top headline matches use Groq; rest use deterministic fast path.
  const ranked = rawItems
    .map((raw, originalIndex) => ({ raw, originalIndex }))
    .sort((a, b) => {
      const la = isHeadlineLeague(String(a.raw?.league ?? ''));
      const lb = isHeadlineLeague(String(b.raw?.league ?? ''));
      if (lb !== la) return lb - la;
      const ca = a.raw?.marketConsensus ? 1 : 0;
      const cb = b.raw?.marketConsensus ? 1 : 0;
      if (cb !== ca) return cb - ca;
      return a.originalIndex - b.originalIndex;
    });
  const groqOriginalIndexes = new Set(ranked.slice(0, Math.max(0, groqLimit)).map((r) => r.originalIndex));

  // Process strictly sequentially (one AI call at a time) with a 1.5-2s
  // stagger and per-call exponential backoff, so rate limits never break a
  // large batch and no duplicate fixture is generated concurrently.
  for (let index = 0; index < rawItems.length; index += 1) {
    const raw = rawItems[index];
    const label = `Match ${index + 1}`;
    try {
    const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

    const league = text(raw?.league);
    const homeTeam = text(raw?.homeTeam);
    const awayTeam = text(raw?.awayTeam);
    if (!league || !homeTeam || !awayTeam) {
      throw importError(`${label}: league, homeTeam and awayTeam are required`);
    }

    const kickoff = new Date(String(raw?.kickoff ?? ''));
    if (Number.isNaN(kickoff.getTime())) throw importError(`${label}: invalid kickoff`);

    const bodyOddsRaw = cleanMyanmarOddsRaw(raw?.bodyOddsRaw) || null;
    const goalTotalRaw = cleanMyanmarOddsRaw(raw?.goalTotalRaw) || null;
    if (!allowMissingOdds && !bodyOddsRaw && !goalTotalRaw) {
      throw importError(`${label}: enter Myanmar body odds or goal total odds`);
    }
    if (bodyOddsRaw && !parseMyanmarOdds(bodyOddsRaw)) {
      throw importError(`${label}: invalid Myanmar body odds`);
    }
    if (goalTotalRaw && !parseMyanmarOdds(goalTotalRaw)) {
      throw importError(`${label}: invalid Myanmar goal total odds`);
    }

    const favoriteSide =
      raw?.favoriteSide === 'AWAY' ? 'AWAY' : raw?.favoriteSide === 'HOME' ? 'HOME' : undefined;
    const bodySelection =
      raw?.bodySelection === 'AWAY'
        ? 'AWAY'
        : raw?.bodySelection === 'HOME'
          ? 'HOME'
          : favoriteSide ?? 'HOME';
    const goalTotalSide = raw?.goalTotalSide === 'UNDER' ? 'UNDER' : 'OVER';

    const useGroq = typeof (raw as any)?.useGroq === 'boolean' ? Boolean((raw as any).useGroq) : groqOriginalIndexes.has(index);
    let usedGroq = false;
    let draft = useGroq
      ? await generateDraftWithBackoff({
          league,
          homeTeam,
          awayTeam,
          kickoff: kickoff.toISOString(),
          bodyOddsRaw: bodyOddsRaw ?? undefined,
          favoriteSide,
          bodySelection: bodyOddsRaw ? bodySelection : undefined,
          goalTotalRaw: goalTotalRaw ?? undefined,
          goalTotalSide: goalTotalRaw ? goalTotalSide : undefined,
          marketConsensus: consensusOverride(raw?.marketConsensus),
        })
      : null;
    if (draft) usedGroq = true;
    if (!draft) {
      // Deterministic fast path (or Groq fallback) so fixtures still publish.
      draft = await generatePredictionDraft({
          league,
          homeTeam,
          awayTeam,
          kickoff: kickoff.toISOString(),
          bodyOddsRaw: bodyOddsRaw ?? undefined,
          favoriteSide,
          bodySelection: bodyOddsRaw ? bodySelection : undefined,
          goalTotalRaw: goalTotalRaw ?? undefined,
          goalTotalSide: goalTotalRaw ? goalTotalSide : undefined,
          marketConsensus: consensusOverride(raw?.marketConsensus),
          providerOverride: 'fallback',
        } as any);
    }

    if (!draft) continue; // gracefully skip a fixture the AI could not draft.

    // No body line available: never publish a handicap pick without one.
    const tipType =
      draft.tipType === 'ASIAN_HANDICAP' && !bodyOddsRaw ? 'HOME_WIN' : draft.tipType;
    const alignedSelection =
      draft.bodySelection === 'HOME' || draft.bodySelection === 'AWAY'
        ? draft.bodySelection
        : draft.selectedSide === 'HOME' || draft.selectedSide === 'AWAY'
          ? draft.selectedSide
          : bodySelection;
    const alignedGoalSide =
      draft.goalTotalSide === 'OVER' || draft.goalTotalSide === 'UNDER'
        ? draft.goalTotalSide
        : draft.selectedSide === 'OVER' || draft.selectedSide === 'UNDER'
          ? draft.selectedSide
          : goalTotalSide;

    prepared.push(
      preparePublishItem(
        {
          league,
          homeTeam,
          awayTeam,
          kickoff: kickoff.toISOString(),
          tipType,
          tip: draft.tip,
          confidence: draft.confidence,
          analysis: draft.analysis,
          predictedScore: draft.predictedScore,
          recommendedPick: draft.recommendedPick,
          bestSpecialMarketType: draft.bestSpecialMarketType ?? null,
          bestSpecialMarketPick: draft.bestSpecialMarketPick ?? null,
          specialDoubleChance: (draft as any).specialDoubleChance ?? null,
          specialBtts: (draft as any).specialBtts ?? null,
          specialHtFt: (draft as any).specialHtFt ?? null,
          isFree: false,
          // VIP picks must come from Groq-analyzed headline fixtures.
          vipEligible: usedGroq ? draft.vipEligible : false,
          bodyOddsRaw: bodyOddsRaw ?? undefined,
          bodySelection: bodyOddsRaw ? alignedSelection : undefined,
          goalTotalRaw: goalTotalRaw ?? undefined,
          goalTotalSide: goalTotalRaw ? alignedGoalSide : undefined,
          marketConsensus: (draft as any)?.marketConsensus ?? raw?.marketConsensus ?? null,
        },
        index
      )
    );

    } catch (err) {
      // Auto-sync must never abort the whole slate because one match failed.
      // Manual imports keep their strict fail-fast behaviour.
      if (!allowMissingOdds) throw err;
      console.warn(`[auto-sync] skipped ${label}: ${(err as Error)?.message ?? 'unknown error'}`);
    }

    // Stagger between Groq AI calls only (deterministic path must stay fast).
    const didGroq = typeof (raw as any)?.useGroq === 'boolean' ? Boolean((raw as any).useGroq) : groqOriginalIndexes.has(index);
    if (didGroq && index < rawItems.length - 1) await sleep(staggerDelay());
  }
  return prepared;
}

const FREE_CONFIDENCE_MIN = 65;
const FREE_CONFIDENCE_MAX = 74;
const VIP_CONFIDENCE_MIN = 86;
const VIP_CONFIDENCE_MAX = 92;

function rankedVipCount(totalVip: number): number {
  if (totalVip <= 0) return 0;
  if (totalVip <= 3) return totalVip;
  return Math.min(3, totalVip);
}

function shapeConfidenceForTier(confidence: number, tier: 'FREE' | 'VIP'): number {
  const safe = Number.isFinite(confidence) ? Math.round(confidence) : tier === 'VIP' ? 84 : 70;
  if (tier === 'VIP') return Math.max(VIP_CONFIDENCE_MIN, Math.min(VIP_CONFIDENCE_MAX, safe));
  // FREE must always be below 75.
  return Math.max(FREE_CONFIDENCE_MIN, Math.min(FREE_CONFIDENCE_MAX, safe));
}

function footballDayMatchKey(homeTeam: string, awayTeam: string, kickoff: Date | string): string {
  const date = kickoff instanceof Date ? kickoff : new Date(kickoff);
  const dayKey = Number.isNaN(date.getTime()) ? String(kickoff) : footballDayStart(date).toISOString();
  return `${normalizeTeamName(homeTeam)}|${normalizeTeamName(awayTeam)}|${dayKey}`;
}

async function createPreparedBatch(
  items: PreparedImportItem[],
  options: { autoGate?: boolean; skipBelowConfidence?: number; manualTiering?: boolean } = {}
): Promise<any[]> {
  const autoGate = options.autoGate !== false;
  const manualTiering = options.manualTiering === true;
  return prisma.$transaction(async (tx) => {
    const saved = new Map<string, any>();
    const newPredictionIds = new Set<string>();
    const vipEligibleById = new Map<string, boolean>();

    for (const item of items) {
      const isSkipped =
        options.skipBelowConfidence != null &&
        item.prediction.confidence < options.skipBelowConfidence;

      // 555Mix screenshots often overlap. Treat the same normalized teams on the
      // same 12:00 PM MMT Football Day as one fixture, regardless of small
      // kickoff/name differences, then refresh its prediction instead of creating
      // a duplicate card.
      const dayStart = footballDayStart(item.match.kickoff);
      const dayEnd = footballDayEnd(item.match.kickoff);
      const dayMatches = await tx.match.findMany({
        where: { kickoff: { gte: dayStart, lte: dayEnd } },
      });
      const matchKey = footballDayMatchKey(
        item.match.homeTeam,
        item.match.awayTeam,
        item.match.kickoff
      );
      let match = dayMatches.find(
        (candidate) =>
          footballDayMatchKey(candidate.homeTeam, candidate.awayTeam, candidate.kickoff) ===
          matchKey
      );
      if (!match) {
        match = dayMatches.find(
          (candidate) =>
            teamNameSimilarity(item.match.homeTeam, candidate.homeTeam) >= 0.85 &&
            teamNameSimilarity(item.match.awayTeam, candidate.awayTeam) >= 0.85
        );
      }

      if (!match) {
        match = await tx.match.create({ data: item.match });
      } else if (
        match.league !== item.match.league ||
        match.homeTeam !== item.match.homeTeam ||
        match.awayTeam !== item.match.awayTeam ||
        match.kickoff.getTime() !== item.match.kickoff.getTime()
      ) {
        match = await tx.match.update({
          where: { id: match.id },
          data: {
            league: item.match.league,
            homeTeam: item.match.homeTeam,
            awayTeam: item.match.awayTeam,
            kickoff: item.match.kickoff,
          },
        });
      }

      const existingPrediction = await tx.prediction.findFirst({
        where: { matchId: match.id },
        orderBy: { publishedAt: 'desc' },
        include: { match: true },
      });

      // Free/VIP slots are assigned by confidence after the batch is created.
      // Default to FREE so any unexpected failure never leaks VIP picks publicly.
      let prediction: any;
      if (existingPrediction) {
        // Never rewrite a settled record from a re-uploaded screenshot. It still
        // counts as a duplicate (no new card), but its historical result stands.
        prediction =
          existingPrediction.resultStatus === 'PENDING'
            ? await tx.prediction.update({
                where: { id: existingPrediction.id },
                data: {
                  ...item.prediction,
                  isFree: autoGate && !manualTiering ? true : item.prediction.isFree,
                  isSkipped,
                  matchId: match.id,
                },
                include: { match: true },
              })
            : { ...existingPrediction, match };
      } else {
        prediction = await tx.prediction.create({
          data: {
            ...item.prediction,
            isFree: autoGate && !manualTiering ? true : item.prediction.isFree,
            isSkipped,
            matchId: match.id,
          },
          include: { match: true },
        });
        newPredictionIds.add(prediction.id);
      }
      saved.set(prediction.id, prediction);
      vipEligibleById.set(prediction.id, item.vipEligible ?? true);
    }

    const created = [...saved.values()];
    if (autoGate && !manualTiering) {
      // Skipped (risky) picks stay unpublished and must not consume a slot.
      const published = created.filter((prediction) => !prediction.isSkipped);
      const assignments = planConfidenceTiers(
        published.map((prediction) => ({
          id: prediction.id,
          confidence: prediction.confidence,
          publishedAt: prediction.publishedAt,
          vipEligible: vipEligibleById.get(prediction.id) ?? true,
        }))
      );
      const byId = new Map(created.map((prediction) => [prediction.id, prediction]));
      for (const assignment of assignments) {
        await tx.prediction.update({
          where: { id: assignment.id },
          data: { isFree: assignment.isFree, confidence: assignment.confidence },
        });
        const prediction = byId.get(assignment.id);
        if (prediction) {
          prediction.isFree = assignment.isFree;
          prediction.confidence = assignment.confidence;
        }
      }
    }

    // For manual admin preview publishing, enforce tier confidence ranges based
    // on the admin's chosen VIP/FREE flags, while keeping VIP exclusive.
    if (autoGate && manualTiering) {
      const published = created.filter((prediction) => !prediction.isSkipped);
      const vip = published
        .filter((prediction) => !prediction.isFree && (vipEligibleById.get(prediction.id) ?? true))
        .sort((a, b) => b.confidence - a.confidence || String(a.id).localeCompare(String(b.id)));
      const free = published
        .filter((prediction) => prediction.isFree)
        .sort((a, b) => b.confidence - a.confidence || String(a.id).localeCompare(String(b.id)));

      const desiredVipMax = rankedVipCount(vip.length);
      const cappedVip = vip.slice(0, desiredVipMax);
      const overflowVip = vip.slice(desiredVipMax);
      const ineligibleVip = published.filter(
        (prediction) => !prediction.isFree && !(vipEligibleById.get(prediction.id) ?? true)
      );
      const finalFree = [...free, ...ineligibleVip, ...overflowVip];

      for (let i = 0; i < cappedVip.length; i += 1) {
        const prediction = cappedVip[i];
        const confidence = shapeConfidenceForTier(prediction.confidence, 'VIP');
        await tx.prediction.update({ where: { id: prediction.id }, data: { isFree: false, confidence } });
        prediction.isFree = false;
        prediction.confidence = confidence;
      }
      for (let i = 0; i < finalFree.length; i += 1) {
        const prediction = finalFree[i];
        const confidence = shapeConfidenceForTier(prediction.confidence, 'FREE');
        await tx.prediction.update({ where: { id: prediction.id }, data: { isFree: true, confidence } });
        prediction.isFree = true;
        prediction.confidence = confidence;
      }
    }

    // Freeze Banker badges and display order on first publish only. Duplicates
    // and re-uploads keep the values assigned by their original publish.
    const newPublished = created
      .filter((prediction) => newPredictionIds.has(prediction.id))
      .map((prediction) => ({
        id: prediction.id,
        confidence: prediction.confidence,
        isFree: prediction.isFree,
        isSkipped: prediction.isSkipped,
      }));
    const frozen = await freezePublishFields(tx, newPublished);
    const frozenById = new Map(frozen.map((fields) => [fields.id, fields]));
    for (const prediction of created) {
      const fields = frozenById.get(prediction.id);
      if (fields) Object.assign(prediction, fields);
    }

    return created;
  });
}

// ---- Public / visibility-gated reads ----

predictionsRouter.get('/stats', async (_req, res) => {
  // Skipped (risky) matches are unpublished and must not affect public stats.
  const predictions = await prisma.prediction.findMany({
    where: { isSkipped: false },
    include: { match: true },
    orderBy: [{ settledAt: 'desc' }, { publishedAt: 'desc' }],
  });
  const overall = computeStats(predictions as never);
  const vip = computeStats((predictions as any[]).filter((p) => !p.isFree) as never);
  const free = computeStats((predictions as any[]).filter((p) => p.isFree) as never);

  const vipSettled = (predictions as any[]).filter(
    (p) => !p.isFree && p.resultStatus !== 'PENDING'
  );
  const last5Vip = vipSettled.slice(0, 5);
  const last5VipWins = last5Vip.filter(
    (p) => p.resultStatus === 'WIN' || p.resultStatus === 'HALF_WIN'
  ).length;

  res.json({
    ...overall,
    vip: vip.overall,
    free: free.overall,
    vipStreak: {
      last5Settled: last5Vip.length,
      last5Wins: last5VipWins,
      winStreak: (() => {
        let n = 0;
        for (const p of vipSettled) {
          if (p.resultStatus === 'WIN' || p.resultStatus === 'HALF_WIN') n += 1;
          else if (p.resultStatus === 'LOSS' || p.resultStatus === 'HALF_LOSS') break;
          else continue;
        }
        return n;
      })(),
    },
  });
});

/**
 * Public idempotent wake-up endpoint for free external ping services
 * (cron-job.org). A 10-minute mutex lock makes repeated pings harmless.
 */
predictionsRouter.get('/cron-sync', async (_req, res) => {
  const nowMs = Date.now();
  if (cronSyncInFlight || nowMs - lastCronSyncAt < CRON_SYNC_LOCK_MS) {
    return res.status(200).json({
      ok: true,
      started: false,
      locked: true,
      message: 'Cron sync is already running or ran within the last 10 minutes.',
      lastRunAt: lastCronSyncAt ? new Date(lastCronSyncAt).toISOString() : null,
    });
  }

  lastCronSyncAt = nowMs;
  cronSyncInFlight = true;

  if (VERCEL_CRON_AWAIT) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          const slate = await runAutoSlateAndPublish();
          if (slate.count > 0) {
            await broadcastDailySlateDigest({ now: new Date() }).catch(() => undefined);
          }
          await syncResults();
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('cron deadline')), CRON_AWAIT_DEADLINE_MS);
        }),
      ]);
      return res.status(200).json({
        ok: true,
        started: true,
        locked: false,
        awaited: true,
        message: 'Slate sync and result check completed.',
      });
    } catch {
      lastCronSyncAt = 0;
      return res.status(200).json({
        ok: true,
        started: true,
        locked: false,
        awaited: true,
        timedOut: true,
        message: 'Slate sync still in progress; published picks are live.',
      });
    } finally {
      if (timer) clearTimeout(timer);
      cronSyncInFlight = false;
    }
  }

  void (async () => {
    try {
      const slate = await runAutoSlateAndPublish();
      if (slate.count > 0) {
        await broadcastDailySlateDigest({ now: new Date() }).catch(() => undefined);
      }
      await syncResults();
    } catch (err) {
      console.warn('[cron-sync] background task failed:', (err as Error).message);
    } finally {
      cronSyncInFlight = false;
    }
  })();

  return res.status(200).json({
    ok: true,
    started: true,
    locked: false,
    message: 'Background slate sync and result check started.',
  });
});

predictionsRouter.get('/', optionalAuth, async (req, res) => {
  const canViewFull = isVipActive(req.user);
  const now = new Date();
  const cycleStart = footballDayStart(now);
  const cycleEnd = footballDayEnd(now);
  const activeFrom = new Date(now.getTime() - PUBLIC_ACTIVE_LOOKBACK_MS);
  const activeTo = new Date(now.getTime() + PUBLIC_ACTIVE_LOOKAHEAD_MS);
  // Home shows the current 12:00 PM MMT cycle plus a rolling active window so
  // freshly synced fixtures are never hidden by a server-clock/day-boundary
  // mismatch. Admins can request the full list (including archived cycles).
  const includeArchived = req.query.includeArchived === 'true' && req.user?.role === 'ADMIN';
  const predictions = await prisma.prediction.findMany({
    where: includeArchived ? {} : activeHomeFeedWhere(cycleStart, cycleEnd, activeFrom, activeTo),
    include: { match: true },
    orderBy: [{ match: { kickoff: 'asc' } }, { displayOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  const serialized = predictions.map((prediction) => serializePrediction(prediction, canViewFull));
  const vipCount = serialized.filter((p) => !p.isFree).length;
  const superBankerCount = serialized.filter((p) => !p.isFree && p.isBanker).length;
  const maxVipConfidence = serialized
    .filter((p) => !p.isFree && typeof p.confidence === 'number')
    .reduce((m, p) => Math.max(m, Number(p.confidence)), 0);

  // Promote any legacy held-back/skipped active matches to FREE so they appear immediately.
  // Also backfill missing special-market picks for existing rows.
  if (env.nodeEnv !== 'test') {
    await promoteSkippedToFree(now).catch(() => {
      /* best-effort */
    });
    try {
      const missing = await prisma.prediction.findMany({
        where: {
          OR: [
            { bestSpecialMarketPick: null },
            { specialDoubleChance: null },
            { specialBtts: null },
            { specialHtFt: null },
          ],
        },
        include: { match: true },
        take: 60,
      });
      for (const p of missing) {
        const special = defaultSpecialMarketForMatch({
          homeTeam: p.match.homeTeam,
          awayTeam: p.match.awayTeam,
          favoriteSide: p.bodySelection ?? undefined,
          bodyOddsRaw: p.bodyOddsRaw,
          goalTotalRaw: p.goalTotalRaw,
          goalTotalSide: p.goalTotalSide,
        });
        const pick = special.type === 'BTTS' ? `BTTS: ${special.btts}` : special.type === 'HT_FT' ? `HT/FT: ${special.htFt}` : special.doubleChance;
        await prisma.prediction.update({
          where: { id: p.id },
          data: {
            bestSpecialMarketType: special.type,
            bestSpecialMarketPick: pick,
            specialDoubleChance: special.doubleChance,
            specialBtts: special.btts,
            specialHtFt: special.htFt,
          },
        });
      }
    } catch {
      /* best-effort */
    }
  }

  // Re-read after promotion when we may have just un-skipped rows.
  const finalPredictions = env.nodeEnv !== 'test'
    ? await prisma.prediction.findMany({
        where: includeArchived ? {} : activeHomeFeedWhere(cycleStart, cycleEnd, activeFrom, activeTo),
        include: { match: true },
        orderBy: [{ match: { kickoff: 'asc' } }, { displayOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      })
    : predictions;

  const finalSerialized = finalPredictions
    .map((prediction) => serializePrediction(prediction, canViewFull))
    .sort(byKickoffAsc);
  const finalVipCount = finalSerialized.filter((p) => !p.isFree).length;
  const finalSuperBankerCount = finalSerialized.filter((p) => !p.isFree && p.isBanker).length;
  const finalMaxVipConfidence = finalSerialized
    .filter((p) => !p.isFree && typeof p.confidence === 'number')
    .reduce((m, p) => Math.max(m, Number(p.confidence)), 0);

  // Auto-top-up on public home load: whenever today's Football Day has fewer
  // than 8 active published matches, fill the slate in the background (5-minute
  // cooldown lock) so visitors always see 15-35+ picks without admin action.
  if (env.nodeEnv !== 'test' && req.user?.role !== 'ADMIN') {
    void triggerAutoTopUpIfNeeded(now);
  }

  const comboRaw = await buildDailyThreeFoldCombo(now).catch(() => null);

  res.json({
    canViewFull,
    bettingDay: bettingCycleLabel(now),
    footballDayWindow: footballDayWindowLabel(now),
    cycleStart: footballDayStart(now).toISOString(),
    cycleEnd: footballDayEnd(now).toISOString(),
    vipTeaser: { vipCount: finalVipCount, superBankerCount: finalSuperBankerCount, maxVipConfidence: finalMaxVipConfidence },
    predictions: finalSerialized,
    combo: comboRaw ? serializeDailyCombo(comboRaw, canViewFull) : null,
  });
});

predictionsRouter.get('/daily-combo', optionalAuth, async (req, res) => {
  const canViewFull = isVipActive(req.user);
  const comboRaw = await buildDailyThreeFoldCombo(new Date()).catch(() => null);
  res.json({
    canViewFull,
    combo: comboRaw ? serializeDailyCombo(comboRaw, canViewFull) : null,
  });
});

// Locked VIP teasers: real upcoming premium picks with the tip/analysis hidden
// from non-VIP users so the public page can show compelling locked cards.
predictionsRouter.get('/teasers', optionalAuth, async (req, res) => {
  const canViewFull = isVipActive(req.user);
  const predictions = await prisma.prediction.findMany({
    where: { isFree: false, isSkipped: false, match: { archivedAt: null } },
    include: { match: true },
    orderBy: { publishedAt: 'desc' },
    take: 6,
  });

  res.json({
    canViewFull,
    teasers: predictions.map((prediction) => {
      const locked = !canViewFull;
      return {
        id: prediction.id,
        match: prediction.match,
        tipType: prediction.tipType,
        publishedAt: prediction.publishedAt,
        // Never leak premium pick details in teaser payload.
        bodyOddsRaw: locked ? null : prediction.bodyOddsRaw,
        bodyGoalLine: locked ? null : prediction.bodyGoalLine,
        bodyModifierPct: locked ? null : prediction.bodyModifierPct,
        bodySelection: locked ? null : prediction.bodySelection,
        goalTotalRaw: locked ? null : prediction.goalTotalRaw,
        goalGoalLine: locked ? null : prediction.goalGoalLine,
        goalModifierPct: locked ? null : prediction.goalModifierPct,
        goalTotalSide: locked ? null : prediction.goalTotalSide,
        tip: locked ? null : prediction.tip,
        analysis: locked ? null : prediction.analysis,
        predictedScore: locked ? null : prediction.predictedScore,
        recommendedPick: locked ? null : prediction.recommendedPick,
        confidence: prediction.confidence,
        isFree: prediction.isFree,
        isVip: !prediction.isFree,
        isBanker: prediction.isBanker,
        isSkipped: prediction.isSkipped,
        displayOrder: prediction.displayOrder ?? 0,
        locked,
      };
    }),
  });
});

function nonEmptyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function serializeHistoryPrediction(prediction: any, canViewFull: boolean) {
  const locked = !prediction.isFree && !canViewFull;
  const inferred = inferSpecialMarkets(prediction);

  const bestType =
    normalizeSpecialMarketType(prediction.bestSpecialMarketType) ??
    normalizeSpecialMarketType(inferred.bestSpecialMarketType) ??
    'DOUBLE_CHANCE';
  const bestPickRaw = nonEmptyText(prediction.bestSpecialMarketPick);

  const dcSource =
    nonEmptyText(prediction.specialDoubleChance) ??
    (normalizeDoubleChanceCode(bestPickRaw) ? bestPickRaw : null) ??
    inferred.specialDoubleChance;
  const bttsSource =
    nonEmptyText(prediction.specialBtts) ??
    (normalizeBttsCode(bestPickRaw) ? bestPickRaw : null) ??
    inferred.specialBtts;
  const htFtSource =
    nonEmptyText(prediction.specialHtFt) ??
    (normalizeHtFtCode(bestPickRaw) ? bestPickRaw : null) ??
    inferred.specialHtFt;

  const doubleChance = normalizeDoubleChanceCode(dcSource) ?? '1X';
  const btts = normalizeBttsCode(bttsSource) ?? 'No';
  const htFt = normalizeHtFtCode(htFtSource) ?? '1/1';

  const specialDoubleChance = nonEmptyText(prediction.specialDoubleChance) ?? inferred.specialDoubleChance;
  const specialBtts = nonEmptyText(prediction.specialBtts) ?? inferred.specialBtts;
  const specialHtFt = normalizeHtFtCode(prediction.specialHtFt) ?? htFt;
  const bestSpecialMarketPick =
    bestPickRaw ??
    (bestType === 'BTTS'
      ? `BTTS: ${btts === 'Yes' ? 'Yes (GG)' : 'No (NG)'}`
      : bestType === 'HT_FT'
        ? `HT/FT: ${htFt}`
        : specialDoubleChance);

  const { home: actualHomeGoals, away: actualAwayGoals } = resolveActualGoals(prediction.match);
  const doubleChanceHit = gradeDoubleChance(doubleChance, actualHomeGoals, actualAwayGoals);
  const bttsHit = gradeBtts(btts, actualHomeGoals, actualAwayGoals);
  const htFtHit = gradeHtFt(
    htFt,
    prediction.htHomeScore ?? null,
    prediction.htAwayScore ?? null,
    actualHomeGoals,
    actualAwayGoals
  );
  const bestSpecialMarketHit =
    bestType === 'BTTS' ? bttsHit : bestType === 'HT_FT' ? htFtHit : doubleChanceHit;

  const intl = resolveInternationalOdds(prediction);

  return {
    id: prediction.id,
    match: prediction.match,
    tipType: prediction.tipType,
    tip: locked ? null : prediction.tip,
    confidence: prediction.confidence,
    predictedScore: locked ? null : prediction.predictedScore,
    recommendedPick: locked ? null : prediction.recommendedPick,
    specialDoubleChance,
    specialBtts,
    specialHtFt,
    bestSpecialMarketType: bestType,
    bestSpecialMarketPick,
    bestSpecialMarket: bestType,
    doubleChance,
    btts,
    htFt,
    doubleChanceHit,
    bttsHit,
    htFtHit,
    bestSpecialMarketHit,
    myanmarHit: isMyanmarHitStatus(prediction.resultStatus),
    actualHomeGoals,
    actualAwayGoals,
    halfTimeHomeGoals: prediction.htHomeScore ?? null,
    halfTimeAwayGoals: prediction.htAwayScore ?? null,
    internationalOdds: intl.odds,
    odds1x2: intl.odds,
    homeOdds: intl.odds.home,
    drawOdds: intl.odds.draw,
    awayOdds: intl.odds.away,
    internationalOddsSource: intl.source,
    impliedProbabilities: intl.impliedProbabilities,
    internationalImplied: intl.impliedProbabilities,
    isFree: prediction.isFree,
    isVip: !prediction.isFree,
    isBanker: prediction.isBanker,
    isSuperBanker: Boolean(prediction.isSuperBanker),
    isSkipped: prediction.isSkipped,
    displayOrder: prediction.displayOrder ?? 0,
    locked,
    publishedAt: prediction.publishedAt,
    bodyOddsRaw: locked ? null : prediction.bodyOddsRaw,
    bodyGoalLine: locked ? null : prediction.bodyGoalLine,
    bodyModifierPct: locked ? null : prediction.bodyModifierPct,
    bodySelection: locked ? null : prediction.bodySelection,
    goalTotalRaw: locked ? null : prediction.goalTotalRaw,
    goalGoalLine: locked ? null : prediction.goalGoalLine,
    goalModifierPct: locked ? null : prediction.goalModifierPct,
    goalTotalSide: locked ? null : prediction.goalTotalSide,
    resultStatus: prediction.resultStatus,
    profitUnits: prediction.profitUnits,
    settledAt: prediction.settledAt,
  };
}

async function handleHistoryRequest(req: Request, res: Response): Promise<void> {
  const canViewFull = isVipActive(req.user);
  const predictions = await prisma.prediction.findMany({
    where: {
      isSkipped: false,
      resultStatus: { in: ['WIN', 'HALF_WIN', 'LOSS', 'HALF_LOSS', 'PUSH', 'VOID'] },
    },
    include: { match: true },
    orderBy: { publishedAt: 'desc' },
    take: 100,
  });

  await enrichHistoryMarketData(predictions).catch(() => undefined);
  const rows = predictions.map((prediction) => serializeHistoryPrediction(prediction, canViewFull));

  res.json({
    canViewFull,
    marketWinRates: computeMarketWinRates(rows),
    predictions: rows,
  });
}

// Public historical tips log (settled only). VIP Myanmar pick details stay hidden
// unless the caller is an active VIP/Admin. Special markets (DC/BTTS/HT-FT) and
// international 1X2 odds are public so visitors can verify accuracy on every row.
predictionsRouter.get('/history', optionalAuth, handleHistoryRequest);
predictionsRouter.get('/track-record', optionalAuth, handleHistoryRequest);

// Admin-only review queue for risky/skipped matches (legacy). New auto-sync publishes all as FREE/VIP.
predictionsRouter.get('/skipped', authenticate, requireRole('ADMIN'), async (_req, res) => {
  const predictions = await prisma.prediction.findMany({
    where: { isSkipped: true, match: { archivedAt: null } },
    include: { match: true },
    orderBy: [{ confidence: 'desc' }, { publishedAt: 'desc' }],
  });

  res.json({
    bettingDay: bettingCycleLabel(),
    count: predictions.length,
    predictions: predictions.map((prediction) => serializePrediction(prediction, true)),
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
        favoriteSide: req.body.favoriteSide,
        bodySelection: req.body.bodySelection,
        goalTotalRaw: req.body.goalTotalRaw,
        goalTotalSide: req.body.goalTotalSide,
        homeStats: req.body.homeStats,
        awayStats: req.body.awayStats,
        marketConsensus: consensusOverride(req.body.marketConsensus),
      });
      res.json({ draft });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  }
);

// ---- Admin: bulk import / auto-publish ----

predictionsRouter.post(
  '/import/extract',
  authenticate,
  requireRole('ADMIN'),
  uploadImportImage.any(),
  async (req, res) => {
    const files = ((req.files as Express.Multer.File[] | undefined) ?? []).filter((file) =>
      file.fieldname === 'images' || file.fieldname === 'image'
    );
    const text = typeof req.body?.text === 'string' ? req.body.text : '';
    if (!files.length && !text.trim()) {
      res.status(400).json({ error: 'Provide a screenshot image or paste Myanmar odds text' });
      return;
    }

    try {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const allMatches: ExtractedMatch[] = [];
      let provider = 'groq';
      const notes: string[] = [];

      // Process one image per Groq API call and merge matches to avoid token-limit truncation.
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        const extracted = await extractMatchesFromImport({
          text: index === 0 ? text : undefined,
          image: { buffer: file.buffer, mimetype: file.mimetype },
        });

        provider = extracted.provider;
        if (extracted.notes) notes.push(extracted.notes);
        allMatches.push(...extracted.matches);

        // Respect Groq free-tier limits when multiple screenshots are uploaded.
        if (index < files.length - 1) await sleep(3000);
      }

      // Text-only extraction (no screenshots).
      if (!files.length && text.trim()) {
        const extracted = await extractMatchesFromImport({ text });
        provider = extracted.provider;
        if (extracted.notes) notes.push(extracted.notes);
        allMatches.push(...extracted.matches);
      }

      // Deduplicate in case screenshots overlap. Use normalized teams plus the
      // 12:00 PM MMT Football Day so minor name/kickoff differences still merge.
      const seen = new Set<string>();
      const unique = allMatches.filter((m) => {
        const key = footballDayMatchKey(m.homeTeam, m.awayTeam, m.kickoff);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      const deduped = await Promise.all(
        unique.map(async (match) => {
          const base = draftFromExtractedMatch(match);
          const enriched = await alignExtractedDraft(match, base);
          return {
            ...match,
            ...enriched.draft,
            marketConsensus: enriched.consensus,
          };
        })
      );

      res.json({
        matches: deduped,
        provider,
        usedFallback: false,
        notes:
          notes.filter(Boolean).join(' ') ||
          (files.length > 1
            ? `Processed ${files.length} screenshots one-by-one and merged ${deduped.length} matches.`
            : undefined),
      });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  }
);

predictionsRouter.post(
  '/import/publish',
  authenticate,
  requireRole('ADMIN'),
  async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!items.length) {
      res.status(400).json({ error: 'Select at least one match to publish' });
      return;
    }
    if (items.length > 100) {
      res.status(400).json({ error: 'Publish at most 100 matches at a time' });
      return;
    }
    const manualTiering = req.body?.manualTiering === true;

    let prepared: PreparedImportItem[];
    try {
      prepared = items.map((item: any, index: number) => preparePublishItem(item, index));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    try {
      const created = await createPreparedBatch(prepared, { manualTiering });
      void broadcastFreePicks(created);
      res.status(201).json({
        predictions: created.map((prediction) => serializePrediction(prediction, true)),
        count: created.length,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }
);

predictionsRouter.post(
  '/import/auto-publish',
  authenticate,
  requireRole('ADMIN'),
  async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!items.length) {
      res.status(400).json({ error: 'Select at least one fixture' });
      return;
    }
    if (items.length > 100) {
      res.status(400).json({ error: 'Publish at most 100 fixtures at a time' });
      return;
    }
    const allowMissingOdds = req.body?.allowMissingOdds === true;
    let prepared: PreparedImportItem[];
    try {
      prepared = await prepareAutoPublishItems(items, allowMissingOdds);
    } catch (err) {
      const status = (err as ApiError).status === 400 ? 400 : 502;
      res.status(status).json({ error: (err as Error).message });
      return;
    }

    try {
      // Publish all valid matches directly (top 2-3 become VIP via tiering; rest FREE).
      const created = await createPreparedBatch(prepared);

      const published = created.filter((prediction) => !prediction.isSkipped);
      const skipped = created.filter((prediction) => prediction.isSkipped);

      void broadcastFreePicks(published);
      res.status(201).json({
        predictions: published.map((prediction) => serializePrediction(prediction, true)),
        count: published.length,
        skippedPredictions: skipped.map((prediction) => serializePrediction(prediction, true)),
        skippedCount: skipped.length,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }
);

// ---- Admin: 100% automated daily slate ----
//
// Manual trigger for the Auto-Sync engine. The Admin Dashboard calls this to
// ingest today's slate on demand; an in-process scheduler also fires it twice
// daily (14:00 & 18:00 MMT). Runs free-tier friendly (no external queue).

interface AutoSyncResult {
  summary: AutoSlateSummary;
  count: number;
  skippedCount: number;
  message: string;
}

function autoSyncMessage(summary: AutoSlateSummary, published: number, skipped: number): string {
  const fetchedCount = summary.fetchedCount ?? summary.fetched;
  const filteredCount = summary.filteredCount ?? 0;
  const promoted = summary.promotedSkipped ?? 0;
  const diagnostics = summary.diagnostics?.slice(0, 5).join(' ') ?? '';
  return (
    `Fetched ${fetchedCount} fixture(s); filtered ${filteredCount}; analysed ${summary.analysed}; ` +
    `published ${published} (${summary.vip} VIP / ${summary.free} FREE); skipped ${skipped}` +
    (promoted > 0 ? `; promoted ${promoted} held-back to FREE` : '') +
    '.' +
    (diagnostics ? ` ${diagnostics}` : '')
  );
}

/** Generate + persist ONE fixture, then return without waiting for the rest. */
async function publishSlateItem(
  item: PreparedSlateItem,
  state: {
    createdIds: string[];
    vipEligibleById: Map<string, boolean>;
    vipSelectionById?: Map<string, VipSelectionEvaluation>;
    skipped: { count: number };
  }
): Promise<void> {
  const prepared = await prepareAutoPublishItems([item], true);
  const ids: string[] = [];
  for (const entry of prepared) {
    const created = await createPreparedBatch([entry], { autoGate: false });
    for (const prediction of created) {
      ids.push(prediction.id);
      state.createdIds.push(prediction.id);
      state.vipEligibleById.set(prediction.id, entry.vipEligible ?? true);
      if (item.vipSelection) {
        state.vipSelectionById?.set(prediction.id, item.vipSelection);
      }
    }
  }

  // Auto-synced predictions are always publish-ready as FREE by default.
  // (VIP tier is finalized after the batch; nothing stays skipped.)
  if (ids.length) {
    await prisma.prediction.updateMany({
      where: { id: { in: ids } },
      data: { isSkipped: false, isFree: true, publishedAt: new Date() },
    });
  }
}

/** Re-tier only the predictions created by this run (top 2-3 VIP, rest FREE). */
/**
 * Re-tier the entire active slate after an auto-sync run: VIP is capped at 3
 * (or 1 when fewer than 5 matches) and every remaining match stays FREE so
 * Today's free picks are never empty.
 */
export async function finalizeAutoTiers(
  state: {
    createdIds: string[];
    vipEligibleById: Map<string, boolean>;
    vipSelectionById?: Map<string, VipSelectionEvaluation>;
  }
): Promise<{ published: any[]; vip: number; free: number }> {
  if (!state.createdIds.length) return { published: [], vip: 0, free: 0 };

  const now = new Date();
  const cycleStart = footballDayStart(now);
  const cycleEnd = footballDayEnd(now);
  const activeFrom = new Date(now.getTime() - PUBLIC_ACTIVE_LOOKBACK_MS);
  const activeTo = new Date(now.getTime() + PUBLIC_ACTIVE_LOOKAHEAD_MS);
  const rows = await prisma.prediction.findMany({
    where: {
      isSkipped: false,
      resultStatus: 'PENDING',
      match: {
        archivedAt: null,
        status: { notIn: ['FINISHED', 'VOID'] },
        OR: [
          { kickoff: { gte: cycleStart, lte: cycleEnd } },
          { kickoff: { gte: activeFrom, lte: activeTo } },
        ],
      },
    },
    include: { match: true },
    orderBy: [{ confidence: 'desc' }, { publishedAt: 'asc' }, { id: 'asc' }],
  });

  if (state.vipSelectionById) {
    const selectionMap = state.vipSelectionById;
    const eps = 1e-9;
    const candidates: Array<{ row: any; score: number; pick: VipPickSpec | null }> = [];

    for (const row of rows) {
      const sel = selectionMap.get(row.id);
      if (sel) {
        if (sel.qualified && sel.pick) {
          candidates.push({ row, score: sel.score, pick: sel.pick });
        }
        continue;
      }

      if (row.isFree) continue;
      const resolved = resolveInternationalOdds(row);
      const p = resolved.impliedProbabilities;
      const winProb = Math.max(p.home, p.away);
      const dcProb = Math.max(p.home + p.draw, p.draw + p.away);
      const strictPass =
        winProb + eps >= VIP_MIN_WIN_PROBABILITY || dcProb + eps >= VIP_MIN_DC_PROBABILITY;
      if (strictPass) {
        candidates.push({ row, score: Math.max(winProb, dcProb) * 100, pick: null });
      }
    }

    candidates.sort((a, b) => b.score - a.score || b.row.confidence - a.row.confidence);
    const selected = new Map<string, VipPickSpec | null>();
    for (const candidate of candidates.slice(0, 3)) {
      selected.set(candidate.row.id, candidate.pick);
    }

    for (const row of rows) {
      const isFree = !selected.has(row.id);
      const pick = selected.get(row.id) ?? null;
      const confidence = shapeConfidenceForTier(
        pick ? pick.confidence : row.confidence,
        isFree ? 'FREE' : 'VIP'
      );
      const data: Record<string, unknown> = { isFree, confidence };

      if (!isFree && pick) {
        data.tipType = pick.tipType;
        data.tip = pick.tip;
        data.recommendedPick = pick.recommendedPick;
        data.predictedScore = pick.predictedScore;
        data.bodySelection = pick.bodySelection;
        data.specialDoubleChance = pick.dcCode;
        data.bestSpecialMarketType = 'DOUBLE_CHANCE';
        data.bestSpecialMarketPick = pick.dcCode === 'X2' ? 'X2 Double Chance' : '1X Double Chance';
        data.bodyOddsRaw = null;
        data.bodyGoalLine = null;
        data.bodyModifierPct = null;
        data.goalTotalRaw = null;
        data.goalGoalLine = null;
        data.goalModifierPct = null;
        data.goalTotalSide = null;
      }

      const needsUpdate = Object.keys(data).some(
        (key) => (row as unknown as Record<string, unknown>)[key] !== data[key]
      );

      if (needsUpdate) {
        await prisma.prediction.update({
          where: { id: row.id },
          data,
        });
        Object.assign(row, data);
      }
    }

    const created = new Set(state.createdIds);
    const published = rows.filter((row) => created.has(row.id));
    return {
      published,
      vip: rows.filter((row) => !row.isFree).length,
      free: rows.filter((row) => row.isFree).length,
    };
  }

  const tonightCutoff = now.getTime() + TONIGHT_VIP_WINDOW_MS;
  const maxVip = rows.length >= 5 ? 3 : rows.length >= 2 ? 2 : 0;
  const ranked = [...rows].sort((a, b) => {
    const ea = state.vipEligibleById.get(a.id) !== false;
    const eb = state.vipEligibleById.get(b.id) !== false;
    if (ea !== eb) return ea ? -1 : 1;
    const ta = new Date(a.match.kickoff).getTime() <= tonightCutoff;
    const tb = new Date(b.match.kickoff).getTime() <= tonightCutoff;
    if (ta !== tb) return ta ? -1 : 1;
    return b.confidence - a.confidence || a.publishedAt.getTime() - b.publishedAt.getTime();
  });
  const vipIds = new Set(ranked.slice(0, maxVip).map((row) => row.id));

  for (const row of rows) {
    const isFree = !vipIds.has(row.id);
    const confidence = shapeConfidenceForTier(row.confidence, isFree ? 'FREE' : 'VIP');
    if (row.isFree !== isFree || row.confidence !== confidence) {
      await prisma.prediction.update({
        where: { id: row.id },
        data: { isFree, confidence },
      });
      row.isFree = isFree;
      row.confidence = confidence;
    }
  }

  const created = new Set(state.createdIds);
  const published = rows.filter((row) => created.has(row.id));
  return {
    published,
    vip: rows.filter((row) => !row.isFree).length,
    free: rows.filter((row) => row.isFree).length,
  };
}

/** Background top-up when today's active Football Day slate has < 8 published picks. */
export async function triggerAutoTopUpIfNeeded(now: Date = new Date()): Promise<boolean> {
  if (getSlateSyncStatus().running) return false;
  if (Date.now() - lastVisitorTopUpAt < VISITOR_TOP_UP_COOLDOWN_MS) return false;
  const activeCount = await countActiveFootballDayMatches(now).catch(() => SLATE_MIN_ACTIVE_MATCHES);
  if (activeCount >= SLATE_MIN_ACTIVE_MATCHES) return false;

  lastVisitorTopUpAt = Date.now();
  void runAutoSlateAndPublish().catch(() => {
    /* background auto-pilot is best-effort */
  });
  return true;
}

/**
 * Background auto-sync: fetch, prepare, and incrementally publish each fixture.
 * Safe to fire-and-forget — all failures are recorded in slate status.
 */
export async function runAutoSlateAndPublish(): Promise<AutoSyncResult> {
  setAutoSyncJobRunning(true);
  const state = {
    createdIds: [] as string[],
    vipEligibleById: new Map<string, boolean>(),
    vipSelectionById: new Map<string, VipSelectionEvaluation>(),
    skipped: { count: 0 },
  };
  const errors: string[] = [];

  try {
    const output = await runAutoSlate(new Date(), {
      onItem: async (item) => {
        try {
          await publishSlateItem(item, state);
        } catch (err) {
          const reason = (err as Error)?.message ?? 'unknown error';
          errors.push(`${item.homeTeam} vs ${item.awayTeam}: ${reason}`);
          throw err;
        }
      },
    });
    const summary: AutoSlateSummary = { ...output.summary };
    const matchFailures = (summary.diagnostics ?? []).filter((item) =>
      item.startsWith('Skipped match:')
    );
    if (matchFailures.length) errors.push(...matchFailures);

    if (summary.locked) {
      recordAutoSyncResult(summary);
      return { summary, count: 0, skippedCount: 0, message: 'Auto-sync already running.' };
    }

    const tiers = await finalizeAutoTiers(state);
    summary.published = tiers.published.length;
    summary.publishedCount = tiers.published.length;
    summary.skipped = (summary.skipped ?? 0) + state.skipped.count;
    summary.vip = tiers.vip;
    summary.free = tiers.free;

    if (tiers.published.length) void broadcastFreePicks(tiers.published);
    const message = autoSyncMessage(summary, tiers.published.length, summary.skipped);
    recordAutoSyncResult(summary, errors[0] ?? null);
    return {
      summary,
      count: tiers.published.length,
      skippedCount: summary.skipped,
      message,
    };
  } catch (err) {
    const reason = (err as Error)?.message ?? 'unknown error';
    const summary: AutoSlateSummary = {
      fetched: 0,
      alreadyPublished: 0,
      analysed: 0,
      published: 0,
      skipped: 0,
      vip: 0,
      free: 0,
      notes: reason,
      fetchedCount: 0,
      filteredCount: 0,
      publishedCount: 0,
      diagnostics: [reason],
    };
    recordAutoSyncResult(summary, reason);
    return { summary, count: 0, skippedCount: 0, message: `Auto-sync failed: ${reason}` };
  } finally {
    setAutoSyncJobRunning(false);
  }
}

predictionsRouter.post(
  '/auto-sync',
  requireSystemOrAdmin,
  async (_req, res) => {
    if (getSlateSyncStatus().running) {
      return res.status(202).json({
        started: false,
        running: true,
        message: 'Auto-sync already running. Refreshing slate...',
      });
    }

    // Start the work first so the mutex flips before the response is sent, then
    // return immediately — no AI/DB/network work blocks this HTTP request.
    void runAutoSlateAndPublish();
    return res.status(202).json({
      started: true,
      running: true,
      message: 'Auto-sync started in background. Refreshing slate...',
    });
  }
);

/**
 * 🔄 Reset Legacy OCR Stats: delete the pre-V2 screenshot-era settled data so
 * the public Track Record cleanly reflects the V2 accuracy engine. Admin only.
 */
predictionsRouter.post('/reset-legacy-ocr', authenticate, requireRole('ADMIN'), async (_req, res) => {
  try {
    const summary = await resetLegacyOcrStats();
    res.json({ summary });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

predictionsRouter.post('/cleanup-pre-2027', authenticate, requireRole('ADMIN'), async (req, res) => {
  try {
    const dryRun = req.query.dryRun === 'true' || req.body?.dryRun === true;
    const summary = await purgePre2027LegacySettlements({ dryRun, allSettled: true });
    res.json({ summary });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

predictionsRouter.post(
  '/broadcast-telegram',
  authenticate,
  requireRole('ADMIN'),
  async (req, res) => {
    try {
      const force = req.body?.force !== false;
      const result = await broadcastDailySlateDigest({ now: new Date(), force });
      res.json({ ...result, configured: isTelegramDigestConfigured() });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }
);

// ---- Admin: 555Mix past-results screenshot settlement ----

predictionsRouter.post(
  '/import/results',
  authenticate,
  requireRole('ADMIN'),
  uploadImportImage.array('images', 10),
  async (req, res) => {
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    const text = typeof req.body?.text === 'string' ? req.body.text : '';

    if (!files.length && !text.trim()) {
      res.status(400).json({ error: 'Upload at least one results screenshot' });
      return;
    }

    try {
      // Process screenshots sequentially with a pause to respect Groq rate limits.
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const allResults: Awaited<ReturnType<typeof extractResultsFromImport>>['results'] = [];
      let provider = 'groq';

      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        const extracted = await extractResultsFromImport({
          text: index === 0 ? text : undefined,
          images: [{ buffer: file.buffer, mimetype: file.mimetype }],
        });
        provider = extracted.provider;
        allResults.push(...extracted.results);

        if (index < files.length - 1) await sleep(3000);
      }

      // Text-only fallback.
      if (!files.length && text.trim()) {
        const extracted = await extractResultsFromImport({ text });
        provider = extracted.provider;
        allResults.push(...extracted.results);
      }

      const summary = await settleExtractedResults(allResults);

      res.json({
        provider,
        uploaded: files.length,
        extracted: allResults.length,
        ...summary,
      });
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
    const { fields: marketFields, error: marketError } = normalizeSpecialAndIntlFields(req.body, false);
    if (marketError) {
      res.status(400).json({ error: marketError });
      return;
    }

    if (req.body.tipType === 'ASIAN_HANDICAP' && (!fields.bodyOddsRaw || !fields.bodySelection)) {
      res.status(400).json({
        error: 'ASIAN_HANDICAP predictions require bodyOddsRaw and bodySelection',
      });
      return;
    }

    if (req.body.tipType === 'DOUBLE_CHANCE') {
      if (!marketFields.specialDoubleChance) {
        marketFields.specialDoubleChance = fields.bodySelection === 'AWAY' ? 'X2' : '1X';
      }
      if (!fields.bodySelection) {
        const code = String(marketFields.specialDoubleChance).toUpperCase();
        fields.bodySelection = code.includes('X2') && !code.includes('1X') ? 'AWAY' : 'HOME';
      }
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

    const isFree = req.body.isFree === true || req.body.isFree === 'true';
    const confidence = shapeConfidenceForTier(Number(req.body.confidence), isFree ? 'FREE' : 'VIP');

    const prediction = await prisma.prediction.create({
      data: {
        tipType: req.body.tipType,
        tip: req.body.tip,
        confidence,
        analysis: req.body.analysis,
        predictedScore: req.body.predictedScore ?? null,
        recommendedPick: req.body.recommendedPick ?? null,
        isFree,
        ...fields,
        ...marketFields,
        match: matchConnect,
      },
      include: { match: true },
    });

    const frozen = await freezePublishFields(prisma, [
      {
        id: prediction.id,
        confidence: prediction.confidence,
        isFree: prediction.isFree,
        isSkipped: prediction.isSkipped,
      },
    ]);
    if (frozen[0]) Object.assign(prediction, frozen[0]);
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
    const { fields: marketFields, error: marketError } = normalizeSpecialAndIntlFields(req.body, true);
    if (marketError) {
      res.status(400).json({ error: marketError });
      return;
    }

    if (req.body.tipType === 'DOUBLE_CHANCE') {
      if (!marketFields.specialDoubleChance) {
        marketFields.specialDoubleChance = fields.bodySelection === 'AWAY' ? 'X2' : '1X';
      }
      if (!fields.bodySelection) {
        const code = String(marketFields.specialDoubleChance).toUpperCase();
        fields.bodySelection = code.includes('X2') && !code.includes('1X') ? 'AWAY' : 'HOME';
      }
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

    const data: any = { ...fields, ...marketFields };
    for (const key of [
      'tipType',
      'tip',
      'analysis',
      'predictedScore',
      'recommendedPick',
    ] as const) {
      if (req.body[key] !== undefined) data[key] = req.body[key];
    }
    const nextIsFree =
      req.body.isFree !== undefined
        ? req.body.isFree === true || req.body.isFree === 'true'
        : existing.isFree;
    if (req.body.isFree !== undefined) {
      data.isFree = nextIsFree;
    }
    if (req.body.confidence !== undefined) {
      data.confidence = shapeConfidenceForTier(Number(req.body.confidence), nextIsFree ? 'FREE' : 'VIP');
    } else if (req.body.isFree !== undefined) {
      // Re-shape existing confidence when tier changes.
      data.confidence = shapeConfidenceForTier(existing.confidence, nextIsFree ? 'FREE' : 'VIP');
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
