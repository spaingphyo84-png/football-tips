import type { MarketConsensus, ConsensusSide, TotalSide, LineSide } from '../services/marketConsensus';
import type { NormalizedMyanmarOdds } from './myanmarOdds';

export type PickSide = ConsensusSide | TotalSide;

export interface DraftLike {
  tipType: string;
  tip: string;
  confidence: number;
  analysis: string;
  recommendedPick: string;
  predictedScore: string;
  provider: string;
  bestSpecialMarketType?: string | null;
  bestSpecialMarketPick?: string | null;
  specialDoubleChance?: string | null;
  specialBtts?: string | null;
  specialHtFt?: string | null;
}

export interface AlignmentInput {
  draft: DraftLike;
  consensus: MarketConsensus | null;
  favoriteSide: 'HOME' | 'AWAY' | '' | null;
  bodySelection: 'HOME' | 'AWAY' | null;
  goalTotalSide: 'OVER' | 'UNDER' | null;
  bodyOddsRaw?: string | null;
  goalTotalRaw?: string | null;
  body: NormalizedMyanmarOdds | null;
  goal: NormalizedMyanmarOdds | null;
  homeTeam: string;
  awayTeam: string;
}

export interface AlignedDraft extends DraftLike {
  vipEligible: boolean;
  aligned: boolean;
  corrected: boolean;
  marketSide: ConsensusSide;
  formSide: LineSide;
  myanmarSide: LineSide;
  marketTotalSide: TotalSide;
  formTotalSide: TotalSide;
  signalsAgree: boolean;
  alignmentNotes: string[];
  selectedSide: PickSide;
  bodySelection: 'HOME' | 'AWAY' | null;
  goalTotalSide: 'OVER' | 'UNDER' | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function consensusSide(consensus: MarketConsensus | null, strong = false): ConsensusSide {
  if (!consensus) return null;
  const { home, draw, away } = consensus.implied;
  if (home + draw + away <= 0) return null;
  const ranked = [
    { side: 'HOME' as const, value: home },
    { side: 'DRAW' as const, value: draw },
    { side: 'AWAY' as const, value: away },
  ].sort((a, b) => b.value - a.value);

  const minProbability = strong ? 0.48 : 0.4;
  const minMargin = strong ? 0.08 : 0.04;
  if (ranked[0].value < minProbability) return null;
  if (ranked[0].value - ranked[1].value < minMargin) return null;
  return ranked[0].side;
}

export function consensusTotalSide(consensus: MarketConsensus | null, strong = false): TotalSide {
  if (!consensus) return null;
  const { over, under, totalLine } = consensus.implied;
  if (over == null || under == null || over + under <= 0) return null;
  const overProbability = over / (over + under);
  const line = totalLine ?? 2.5;

  if (line >= 3) return overProbability > 0.66 ? 'OVER' : 'UNDER';
  if (line <= 2) return overProbability >= 0.5 ? 'OVER' : 'UNDER';

  const threshold = strong ? 0.58 : 0.52;
  if (overProbability >= threshold) return 'OVER';
  if (overProbability <= 1 - threshold) return 'UNDER';
  return null;
}

function standingScore(value: string | null | undefined): number {
  if (!value) return 0;
  const points = Number(/([\d.]+)\s*pts/i.exec(value)?.[1] ?? 0);
  const rank = Number(/#(\d+)/.exec(value)?.[1] ?? 20);
  return clamp(points, 0, 100) * 0.03 + clamp(30 - rank, -10, 29) * 0.05;
}

function formScore(summary: { wins: number; draws: number; losses: number; goalsFor: number; goalsAgainst: number; leagueStanding?: string | null } | undefined): number | null {
  if (!summary || summary.wins + summary.draws + summary.losses === 0) return null;
  return (
    summary.wins * 3 +
    summary.draws +
    (summary.goalsFor - summary.goalsAgainst) * 0.35 +
    standingScore(summary.leagueStanding)
  );
}

export function formSide(consensus: MarketConsensus | null, strong = false): LineSide {
  const home = formScore(consensus?.form?.home);
  const away = formScore(consensus?.form?.away);
  if (home == null || away == null) return null;
  const diff = home - away;
  const threshold = strong ? 2.5 : 1.2;
  if (diff >= threshold) return 'HOME';
  if (diff <= -threshold) return 'AWAY';
  return null;
}

export function formTotalSide(consensus: MarketConsensus | null, strong = false): TotalSide {
  const home = consensus?.form?.home;
  const away = consensus?.form?.away;
  if (!home?.played || !away?.played) return null;
  const expected =
    (home.avgScored + away.avgConceded + away.avgScored + home.avgConceded) / 2;
  if (strong) {
    if (expected >= 2.9) return 'OVER';
    if (expected <= 2.1) return 'UNDER';
    return null;
  }
  if (expected >= 2.6) return 'OVER';
  if (expected <= 2.4) return 'UNDER';
  return null;
}

export function myanmarLineSide(input: AlignmentInput): LineSide {
  if (!input.body) return null;
  const side = input.favoriteSide || input.bodySelection;
  if (side === 'HOME' || side === 'AWAY') return side;
  return null;
}

function draftSide(draft: DraftLike, input: AlignmentInput): PickSide {
  if (draft.tipType === 'ASIAN_HANDICAP') {
    return (
      input.bodySelection ??
      (input.favoriteSide === 'HOME' || input.favoriteSide === 'AWAY' ? input.favoriteSide : null)
    );
  }
  if (draft.tipType === 'HOME_WIN' || draft.tipType === 'AWAY_WIN' || draft.tipType === 'DRAW') {
    return draft.tipType.replace('_WIN', '') as ConsensusSide;
  }
  if (draft.tipType === 'OVER' || draft.tipType === 'UNDER') return draft.tipType as TotalSide;
  return null;
}

function setBodySide(draft: DraftLike, input: AlignmentInput, side: 'HOME' | 'AWAY'): void {
  const team = side === 'HOME' ? input.homeTeam : input.awayTeam;
  draft.tipType = 'ASIAN_HANDICAP';
  draft.tip = `${team} ${input.bodyOddsRaw ?? ''}`.trim();
  draft.recommendedPick = `${team} ကို ရွေးပါ`;
}

function setGoalSide(draft: DraftLike, input: AlignmentInput, side: TotalSide): void {
  if (!side) return;
  draft.tipType = side;
  draft.tip = `${side === 'OVER' ? 'Over' : 'Under'} ${input.goal?.goalLine ?? ''}`.trim();
  draft.recommendedPick =
    side === 'OVER'
      ? `ဂိုးပေါ် Over ${input.goal?.goalLine ?? ''} ရွေးပါ`.trim()
      : `ဂိုးအောက် Under ${input.goal?.goalLine ?? ''} ရွေးပါ`.trim();
}

function appendNotes(analysis: string, notes: string[]): string {
  if (!notes.length) return analysis;
  return `${analysis} ${notes.join(' ')}`.replace(/\s+/g, ' ').trim().slice(0, 250);
}

export function applyMarketAlignment(input: AlignmentInput): AlignedDraft {
  const draft: DraftLike = { ...input.draft };
  const notes: string[] = [];
  let corrected = false;

  const market = consensusSide(input.consensus);
  const marketStrong = consensusSide(input.consensus, true);
  const form = formSide(input.consensus);
  const formStrong = formSide(input.consensus, true);
  const myanmarSide = myanmarLineSide(input);
  const marketTotal = consensusTotalSide(input.consensus);
  const marketTotalStrong = consensusTotalSide(input.consensus, true);
  const formTotal = formTotalSide(input.consensus);
  const formTotalStrong = formTotalSide(input.consensus, true);
  const myanmarGoal = input.goalTotalSide ?? null;

  let side: PickSide = draftSide(draft, input);

  if (draft.tipType === 'ASIAN_HANDICAP' || draft.tipType === 'HOME_WIN' || draft.tipType === 'AWAY_WIN' || draft.tipType === 'DRAW') {
    if (market && side && side !== market) {
      if (market === 'DRAW') {
        draft.tipType = 'DRAW';
        draft.tip = 'Draw';
        draft.recommendedPick = 'သရေ ရွေးပါ';
      } else if (input.body && (market === 'HOME' || market === 'AWAY')) {
        setBodySide(draft, input, market);
      } else if (market === 'HOME' || market === 'AWAY') {
        draft.tipType = market === 'HOME' ? 'HOME_WIN' : 'AWAY_WIN';
      }
      side = market;
      corrected = true;
      draft.confidence = Math.min(draft.confidence, 74);
      notes.push('အပြည်ပြည်ဆိုင်ရာ ဈေးကွက်နှင့် ညှိယူထားသည်။');
    }

    if (myanmarSide && market && myanmarSide !== market) {
      draft.confidence = Math.min(draft.confidence, 70);
      notes.push('ဈေးကွက်နှင့် 555Mix လိုင်း ကွဲလွဲနေသည်။');
    } else if (form && market && form !== market) {
      draft.confidence = Math.min(draft.confidence, 74);
      notes.push('အသင်းပုံစံနှင့် ဈေးကွက် ကွဲလွဲနေသည်။');
    }

    if (!market) {
      draft.confidence = Math.min(draft.confidence, 84);
      notes.push('အပြည်ပြည်ဆိုင်ရာ ဈေးကွက်အချက်အလက် မရ၍ ယုံကြည်မှု ကန့်သတ်ထားသည်။');
    }
  } else if (draft.tipType === 'OVER' || draft.tipType === 'UNDER') {
    if (input.goal && input.goal.goalLine >= 3 && draft.tipType === 'OVER') {
      setGoalSide(draft, input, 'UNDER');
      side = 'UNDER';
      corrected = true;
      draft.confidence = Math.min(draft.confidence, 74);
      notes.push('ဂိုးလိုင်းမြင့်သဖြင့် အောက်ဂိုးသို့ ပြောင်းလဲထားသည်။');
    }

    if (marketTotal && side && side !== marketTotal) {
      setGoalSide(draft, input, marketTotal);
      side = marketTotal;
      corrected = true;
      draft.confidence = Math.min(draft.confidence, 74);
      notes.push('အပြည်ပြည်ဆိုင်ရာ ဂိုးဈေးကွက်နှင့် ညှိယူထားသည်။');
    }

    if (myanmarGoal && marketTotal && myanmarGoal !== marketTotal) {
      draft.confidence = Math.min(draft.confidence, 70);
      notes.push('ဂိုးဈေးကွက်နှင့် 555Mix လိုင်း ကွဲလွဲနေသည်။');
    } else if (formTotal && marketTotal && formTotal !== marketTotal) {
      draft.confidence = Math.min(draft.confidence, 74);
      notes.push('အသင်းဂိုးပုံစံနှင့် ဈေးကွက် ကွဲလွဲနေသည်။');
    }

    if (!marketTotal) {
      draft.confidence = Math.min(draft.confidence, 84);
      notes.push('အပြည်ပြည်ဆိုင်ရာ ဂိုးဈေးကွက်အချက်အလက် မရ၍ ယုံကြည်မှု ကန့်သတ်ထားသည်။');
    }
  } else {
    draft.confidence = Math.min(draft.confidence, 84);
  }

  const hasOdds = Boolean(input.consensus && input.consensus.implied.home + input.consensus.implied.draw + input.consensus.implied.away > 0);
  const hasForm = Boolean(input.consensus?.form?.home?.played && input.consensus?.form?.away?.played);
  const bodyAgree =
    hasOdds &&
    hasForm &&
    marketStrong !== null &&
    marketStrong === formStrong &&
    marketStrong === myanmarSide &&
    side === myanmarSide;
  const goalAgree =
    hasOdds &&
    hasForm &&
    marketTotalStrong !== null &&
    marketTotalStrong === formTotalStrong &&
    marketTotalStrong === myanmarGoal &&
    side === myanmarGoal &&
    (myanmarGoal !== 'OVER' || (input.goal != null && input.goal.goalLine <= 2.75));

  const signalsAgree = bodyAgree || goalAgree;
  const vipEligible = signalsAgree && !corrected && draft.confidence >= 85;

  const alignedBodySelection =
    (draft.tipType === 'ASIAN_HANDICAP' || draft.tipType === 'HOME_WIN' || draft.tipType === 'AWAY_WIN' || draft.tipType === 'DRAW') &&
    (side === 'HOME' || side === 'AWAY')
      ? side
      : input.bodySelection;

  const alignedGoalTotalSide =
    (draft.tipType === 'OVER' || draft.tipType === 'UNDER') && (side === 'OVER' || side === 'UNDER')
      ? side
      : input.goalTotalSide;

  return {
    ...draft,
    confidence: clamp(Math.round(draft.confidence), 0, 92),
    analysis: appendNotes(draft.analysis, notes),
    vipEligible,
    aligned: !corrected,
    corrected,
    marketSide: market,
    formSide: form,
    myanmarSide,
    marketTotalSide: marketTotal,
    formTotalSide: formTotal,
    signalsAgree,
    alignmentNotes: notes,
    selectedSide: side,
    bodySelection: alignedBodySelection,
    goalTotalSide: alignedGoalTotalSide,
  };
}
