export type Role = 'FREE' | 'VIP' | 'ADMIN';

export type TipType =
  | 'HOME_WIN'
  | 'DRAW'
  | 'AWAY_WIN'
  | 'OVER'
  | 'UNDER'
  | 'BTTS_YES'
  | 'BTTS_NO'
  | 'ASIAN_HANDICAP';

export type ResultStatus = 'PENDING' | 'WIN' | 'LOSS' | 'PUSH' | 'VOID';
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
}

export interface Prediction {
  id: string;
  matchId: string;
  match: Match;
  tipType: TipType;
  tip: string | null;
  confidence: number;
  analysis: string | null;
  isFree: boolean;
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
  locked: boolean;
}

export interface PredictionTeaser {
  id: string;
  match: Match;
  tipType: TipType;
  confidence: number;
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
  locked: boolean;
}

export interface HistoryPrediction {
  id: string;
  match: Match;
  tipType: TipType;
  tip: string;
  confidence: number;
  isFree: boolean;
  publishedAt: string;
  bodyOddsRaw: string | null;
  bodySelection: 'HOME' | 'AWAY' | null;
  goalTotalRaw: string | null;
  goalTotalSide: 'OVER' | 'UNDER' | null;
  resultStatus: ResultStatus;
  profitUnits: number | null;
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

export interface StatsResult {
  overall: StatsBucket;
  byLeague: Record<string, StatsBucket>;
  byMonth: Record<string, StatsBucket>;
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
  provider: string;
  normalized: {
    body: { goalLine: number; modifierPct: number } | null;
    goalTotal: { goalLine: number; modifierPct: number } | null;
  };
}

export interface AuthResponse {
  token: string;
  user: User;
}
