export type Role = 'FREE' | 'VIP' | 'ADMIN';

export type TipType =
  | 'HOME_WIN'
  | 'DRAW'
  | 'AWAY_WIN'
  | 'OVER'
  | 'UNDER'
  | 'BTTS_YES'
  | 'BTTS_NO'
  | 'ASIAN_HANDICAP'
  | 'DOUBLE_CHANCE';

export interface DailyComboLeg {
  index: number;
  locked: boolean;
  placeholder?: boolean;
  predictionId: string | null;
  isFree: boolean | null;
  league: string | null;
  homeTeam: string | null;
  awayTeam: string | null;
  kickoff: string | null;
  market: 'DOUBLE_CHANCE' | '1X2' | null;
  code: '1X' | 'X2' | '1' | '2' | null;
  tipType: string | null;
  decimalOdds: number | null;
  probability: number | null;
  pickLabel: string | null;
}

export interface DailyCombo {
  footballDay: string;
  available: boolean;
  combinedOdds: number | null;
  combinedProbability: number | null;
  legs: DailyComboLeg[];
}

export type ResultStatus = 'PENDING' | 'WIN' | 'HALF_WIN' | 'LOSS' | 'HALF_LOSS' | 'PUSH' | 'VOID';
export type PaymentStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type PaymentMethod = 'KBZPAY' | 'WAVEPAY';

export interface User {
  id: string;
  email: string;
  role: Role;
  vipExpiresAt: string | null;
  vipActive?: boolean;
  createdAt?: string;
}

export interface Plan {
  id: string;
  name: string;
  durationDays: number;
  priceMMK: number;
  originalPrice: number;
  salePrice: number;
  active: boolean;
  createdAt?: string;
}

export interface Match {
  id: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  status: 'SCHEDULED' | 'FINISHED' | 'VOID';
  homeScore: number | null;
  awayScore: number | null;
  finalScore?: string | null;
  archivedAt?: string | null;
}

export interface Prediction {
  id: string;
  matchId: string;
  match: Match;
  tipType: TipType;
  tip: string | null;
  confidence: number | null;
  analysis: string | null;
  predictedScore: string | null;
  recommendedPick: string | null;
  bestSpecialMarketType?: 'DOUBLE_CHANCE' | 'BTTS' | 'HT_FT' | string | null;
  bestSpecialMarketPick?: string | null;
  specialDoubleChance?: string | null;
  specialBtts?: string | null;
  specialHtFt?: string | null;
  isFree: boolean;
  isVip: boolean;
  isBanker: boolean;
  isSuperBanker?: boolean;
  isSkipped: boolean;
  displayOrder?: number;
  publishedAt: string;
  bodyOddsRaw: string | null;
  bodyGoalLine: number | null;
  bodyModifierPct: number | null;
  bodySelection: 'HOME' | 'AWAY' | null;
  goalTotalRaw: string | null;
  goalGoalLine: number | null;
  goalModifierPct: number | null;
  goalTotalSide: 'OVER' | 'UNDER' | null;
  resultStatus: ResultStatus;
  profitUnits: number | null;
  settledAt?: string | null;
  locked: boolean;
}

export interface PredictionTeaser {
  id: string;
  match: Match;
  tipType: TipType;
  confidence: number | null;
  isFree: boolean;
  isVip: boolean;
  publishedAt: string;
  bodyOddsRaw: string | null;
  bodyGoalLine: number | null;
  bodyModifierPct: number | null;
  bodySelection: 'HOME' | 'AWAY' | null;
  goalTotalRaw: string | null;
  goalGoalLine: number | null;
  goalModifierPct: number | null;
  goalTotalSide: 'OVER' | 'UNDER' | null;
  tip: string | null;
  analysis: string | null;
  predictedScore: string | null;
  recommendedPick: string | null;
  bestSpecialMarketType?: 'DOUBLE_CHANCE' | 'BTTS' | 'HT_FT' | string | null;
  bestSpecialMarketPick?: string | null;
  specialDoubleChance?: string | null;
  specialBtts?: string | null;
  specialHtFt?: string | null;
  isBanker?: boolean;
  isSuperBanker?: boolean;
  isSkipped?: boolean;
  displayOrder?: number;
  locked: boolean;
}

export interface InternationalOneXTwoOdds {
  home: number;
  draw: number;
  away: number;
}

export interface MarketWinRates {
  all: number;
  vip: number;
  doubleChance: number;
  btts: number;
  myanmarOdds: number;
}

export interface HistoryPrediction {
  id: string;
  match: Match;
  tipType: TipType;
  tip: string | null;
  confidence: number | null;
  analysis?: string;
  predictedScore?: string | null;
  recommendedPick?: string | null;
  specialDoubleChance?: string | null;
  specialBtts?: string | null;
  specialHtFt?: string | null;
  bestSpecialMarketType?: string | null;
  bestSpecialMarketPick?: string | null;
  bestSpecialMarket?: 'DOUBLE_CHANCE' | 'BTTS' | 'HT_FT' | string;
  doubleChance?: '1X' | 'X2' | '12' | string;
  btts?: 'Yes' | 'No' | string;
  htFt?: string;
  doubleChanceHit?: boolean | null;
  bttsHit?: boolean | null;
  htFtHit?: boolean | null;
  bestSpecialMarketHit?: boolean | null;
  myanmarHit?: boolean | null;
  actualHomeGoals?: number | null;
  actualAwayGoals?: number | null;
  halfTimeHomeGoals?: number | null;
  halfTimeAwayGoals?: number | null;
  internationalOdds?: InternationalOneXTwoOdds;
  odds1x2?: InternationalOneXTwoOdds;
  homeOdds?: number;
  drawOdds?: number;
  awayOdds?: number;
  internationalOddsSource?: 'bookmaker' | 'consensus' | 'derived' | string;
  impliedProbabilities?: { home: number; draw: number; away: number };
  isFree: boolean;
  isVip?: boolean;
  isBanker?: boolean;
  isSuperBanker?: boolean;
  isSkipped?: boolean;
  displayOrder?: number;
  publishedAt: string;
  bodyOddsRaw: string | null;
  bodyGoalLine?: number | null;
  bodyModifierPct?: number | null;
  bodySelection: 'HOME' | 'AWAY' | null;
  goalTotalRaw: string | null;
  goalGoalLine?: number | null;
  goalModifierPct?: number | null;
  goalTotalSide: 'OVER' | 'UNDER' | null;
  resultStatus: ResultStatus;
  profitUnits: number | null;
  settledAt?: string | null;
  locked?: boolean;
}

export interface StatsBucket {
  total: number;
  settled: number;
  wins: number;
  losses: number;
  pushes: number;
  voids: number;
  pending: number;
  winRate: number;
  roi: number;
  profitUnits: number;
}

export interface VipStreak {
  last5Settled: number;
  last5Wins: number;
  winStreak: number;
}

export interface StatsResult {
  overall: StatsBucket;
  byLeague: Record<string, StatsBucket>;
  byMonth: Record<string, StatsBucket>;
  vip?: StatsBucket;
  free?: StatsBucket;
  vipStreak?: VipStreak;
}

export interface Payment {
  id: string;
  userId: string;
  planId: string;
  plan: Plan;
  amountMMK: number;
  method: PaymentMethod;
  transactionRef: string;
  receiptPath: string | null;
  status: PaymentStatus;
  rejectionReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
  user?: Pick<User, 'id' | 'email' | 'role' | 'vipExpiresAt'>;
  reviewedBy?: { id: string; email: string } | null;
}

export interface AiDraft {
  tipType: TipType;
  tip: string;
  confidence: number;
  analysis: string;
  predictedScore: string;
  recommendedPick: string;
  provider: string;
  normalized: {
    body: { goalLine: number; modifierPct: number } | null;
    goalTotal: { goalLine: number; modifierPct: number } | null;
  };
}

export interface ImportedMatch {
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  bodyOddsRaw: string | null;
  favoriteSide?: 'HOME' | 'AWAY' | null;
  bodySelection: 'HOME' | 'AWAY' | null;
  goalTotalRaw: string | null;
  goalTotalSide: 'OVER' | 'UNDER' | null;
}

export interface ImportedDraftMatch extends ImportedMatch {
  tipType: TipType;
  tip: string;
  confidence: number;
  analysis: string;
  predictedScore?: string;
  recommendedPick?: string;
  draftProvider?: string;
  marketConsensus?: unknown;
  specialDoubleChance?: string | null;
  specialBtts?: string | null;
  specialHtFt?: string | null;
  bestSpecialMarketType?: string | null;
  bestSpecialMarketPick?: string | null;
}

export interface ImportExtractionResult {
  matches: ImportedDraftMatch[];
  provider: string;
  usedFallback: boolean;
  notes?: string;
}

export interface Fixture {
  externalId?: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
}

export interface FixturesResult {
  fixtures: Fixture[];
  provider: string;
  usedFallback: boolean;
  notes?: string;
}

export interface SettledResultMatch {
  matchId: string;
  fixture: string;
  league: string;
  kickoff: string;
  finalScore: string;
  orientation: 'HOME' | 'AWAY';
  settled: number;
}

export interface UnmatchedResult {
  homeTeam: string;
  awayTeam: string;
  finalScore: string;
}

export interface ResultImportResponse {
  provider: string;
  uploaded: number;
  extracted: number;
  matched: number;
  settled: number;
  skipped: number;
  unmatched: number;
  matches: SettledResultMatch[];
  unmatchedResults: UnmatchedResult[];
}

export interface SkippedPredictionsResponse {
  bettingDay: string;
  count: number;
  predictions: Prediction[];
}

export interface PaymentAccounts {
  kpayNumber: string;
  kpayName: string;
  wavepayNumber: string;
  wavepayName: string;
}

export interface AuthResponse {
  token: string;
  user: User;
}
