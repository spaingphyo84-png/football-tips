import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { computeStats } from '../utils/stats';
import { footballDayStart, footballDayEnd } from '../utils/bettingDay';
import { buildDailyThreeFoldCombo, serializeDailyCombo, type SerializedDailyCombo } from './dailyCombo';

export const TELEGRAM_APP_URL = 'https://football-tips-five.vercel.app';
const FAILURE_RETRY_COOLDOWN_MS = 30 * 60 * 1000;

let lastSuccessfulDigestDay: string | null = null;
let lastDigestAttemptAt = 0;

export interface DailyBroadcastResult {
  sent: boolean;
  skipped: boolean;
  reason?: string;
  channelId?: string;
  error?: string;
}

let digestInFlight: Promise<DailyBroadcastResult> | null = null;

export interface DailyDigestFreePick {
  league: string;
  homeTeam: string;
  awayTeam: string;
  tip: string;
  tipType: string;
  confidence: number;
  code?: string | null;
  kickoff?: string | null;
}

export interface DailyDigestMatchup {
  homeTeam: string;
  awayTeam: string;
}

export interface DailyDigestInput {
  dateLabel: string;
  freePicks: DailyDigestFreePick[];
  combo: SerializedDailyCombo;
  comboMatchups?: Array<DailyDigestMatchup | null>;
  overallWinRate: number;
  overallWins: number;
  overallDecisive: number;
  vipWinRate: number;
  vipWins: number;
  vipDecisive: number;
  appUrl: string;
}

function formatRatePct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatKickoffMmt(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Yangon',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return null;
  }
}

function resolveComboMatchup(input: DailyDigestInput, slotIndex: number): DailyDigestMatchup | null {
  const fromMatchups = input.comboMatchups?.[slotIndex];
  if (fromMatchups && fromMatchups.homeTeam && fromMatchups.awayTeam) {
    return fromMatchups;
  }
  const leg = input.combo.legs[slotIndex];
  if (leg && !leg.placeholder && leg.homeTeam && leg.awayTeam) {
    return { homeTeam: leg.homeTeam, awayTeam: leg.awayTeam };
  }
  return null;
}

function formatComboTeaserLine(input: DailyDigestInput, slot: number): string {
  const icon = slot === 1 ? '1️⃣' : slot === 2 ? '2️⃣' : '3️⃣';
  const tag = slot < 3 ? 'Leg 1 & 2: Free on Website' : 'Leg 3: VIP Banker 🔒';
  const matchup = resolveComboMatchup(input, slot - 1);
  if (matchup) {
    return `${icon} ${escapeHtml(matchup.homeTeam)} vs ${escapeHtml(matchup.awayTeam)} — ${tag}`;
  }
  if (slot === 3) {
    return `${icon} ${tag}`;
  }
  return `${icon} ဖြည့်ဆည်းမည် (Coming soon) — ${tag}`;
}

export function getTelegramChannelId(): string {
  return String(env.telegram.channelId || env.telegram.freeChannelId || '').trim();
}

export function isTelegramDigestConfigured(): boolean {
  return Boolean(env.telegram.botToken && getTelegramChannelId());
}

export function buildDailyDigestKeyboard(appUrl: string = TELEGRAM_APP_URL) {
  return {
    inline_keyboard: [
      [{ text: '🔗 အခမဲ့ အပြည့်အစုံ ကြည့်ရှုရန် (Website)', url: appUrl }],
    ],
  };
}

export function buildDailyDigestMessage(input: DailyDigestInput): string {
  const siteUrl = input.appUrl || TELEGRAM_APP_URL;
  const lines: string[] = [];
  lines.push(`📅 <b>နေ့စဉ် ဘောလုံး အကြံပြုချက် (${escapeHtml(input.dateLabel)})</b>`);
  lines.push('');
  lines.push('🔓 <b>အခမဲ့ (FREE) အကြံပြုချက်များ</b>');
  if (input.freePicks.length) {
    for (const pick of input.freePicks.slice(0, 3)) {
      lines.push(
        `⚽ <b>${escapeHtml(pick.homeTeam)} vs ${escapeHtml(pick.awayTeam)}</b> (${escapeHtml(pick.league)}) — ယုံကြည်မှု ${pick.confidence}%`
      );
      const kickoffMmt = formatKickoffMmt(pick.kickoff);
      if (kickoffMmt) {
        lines.push(`   ⏰ Kickoff: ${kickoffMmt} MMT`);
      }
    }
    lines.push('👉 Free အကြံပြုချက် အပြည့်အစုံအတွက် Website တွင် ဝင်ကြည့်ပါ။');
  } else {
    lines.push('• ယနေ့ Free အကြံပြုချက် ပြင်ဆင်နေဆဲပါ။');
  }

  lines.push('');
  const oddsPart =
    input.combo.combinedOdds != null ? ` — စုစုပေါင်း Odds: <b>${input.combo.combinedOdds}</b>` : '';
  lines.push(`🎯 <b>အပိုင် ၃ ပွဲတွဲ မောင်း (3-Fold Safe Combo)</b>${oddsPart}`);
  lines.push(formatComboTeaserLine(input, 1));
  lines.push(formatComboTeaserLine(input, 2));
  lines.push(formatComboTeaserLine(input, 3));

  const showOverallRate = input.overallWinRate >= 0.6;
  const showVipRate = input.vipWinRate >= 0.6;
  if (showOverallRate || showVipRate) {
    lines.push('');
    lines.push('📊 <b>တိုက်ရိုက်အနိုင်အနှုန်း (Live Track Record)</b>');
    if (showOverallRate) {
      lines.push(
        `• အခြေခံ/ယေဘုယျ: <b>${formatRatePct(input.overallWinRate)}</b> (${input.overallWins}/${input.overallDecisive})`
      );
    }
    if (showVipRate) {
      lines.push(
        `• VIP အကြံပြုချက်: <b>${formatRatePct(input.vipWinRate)}</b> (${input.vipWins}/${input.vipDecisive})`
      );
    }
  }

  lines.push('');
  lines.push(`🔗 <b>အခမဲ့ အပြည့်အစုံ ကြည့်ရှုရန်</b> (Website တွင် နှိပ်ကြည့်ပါ):`);
  lines.push(`🌐 ${escapeHtml(siteUrl)}`);

  return lines.join('\n');
}

async function sendTelegramChannelMessageDetailed(
  message: string,
  keyboard?: ReturnType<typeof buildDailyDigestKeyboard>
): Promise<{ ok: boolean; error?: string }> {
  const token = env.telegram.botToken;
  const chatId = getTelegramChannelId();
  if (!token || !chatId) {
    return {
      ok: false,
      error: 'TELEGRAM_BOT_TOKEN or TELEGRAM_CHANNEL_ID is not configured on the server.',
    };
  }

  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(keyboard ? { reply_markup: keyboard } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return { ok: true };

    let description: string | undefined;
    try {
      const payload = (await response.json()) as { description?: string } | null;
      if (payload && typeof payload.description === 'string' && payload.description.trim()) {
        description = payload.description.trim();
      }
    } catch {
      description = undefined;
    }
    const status = typeof response.status === 'number' ? response.status : 0;
    return {
      ok: false,
      error: description || (status ? `Telegram HTTP ${status}` : 'Telegram API request failed'),
    };
  } catch (err) {
    return {
      ok: false,
      error: `Telegram request error: ${(err as Error)?.message || 'network_error'}`,
    };
  }
}

export async function sendTelegramChannelMessage(
  message: string,
  keyboard?: ReturnType<typeof buildDailyDigestKeyboard>
): Promise<boolean> {
  const result = await sendTelegramChannelMessageDetailed(message, keyboard);
  return result.ok;
}

export async function collectDailyDigestInput(now: Date = new Date()): Promise<DailyDigestInput> {
  const cycleStart = footballDayStart(now);
  const cycleEnd = footballDayEnd(now);
  const lookaheadEnd = new Date(Math.max(cycleEnd.getTime(), now.getTime() + 36 * 60 * 60 * 1000));

  const freeRows = await prisma.prediction.findMany({
    where: {
      isFree: true,
      isSkipped: false,
      resultStatus: 'PENDING',
      match: {
        archivedAt: null,
        status: { notIn: ['FINISHED', 'VOID'] },
        kickoff: { gte: new Date(now.getTime() - 2 * 60 * 60 * 1000), lte: lookaheadEnd },
      },
    },
    include: { match: true },
    orderBy: [{ confidence: 'desc' }, { publishedAt: 'asc' }],
    take: 6,
  });

  const freePicks: DailyDigestFreePick[] = freeRows.slice(0, 3).map((row) => ({
    league: row.match.league,
    homeTeam: row.match.homeTeam,
    awayTeam: row.match.awayTeam,
    kickoff: new Date(row.match.kickoff).toISOString(),
    tip: row.tip,
    tipType: row.tipType,
    confidence: row.confidence,
    code:
      row.tipType === 'DOUBLE_CHANCE'
        ? row.specialDoubleChance ?? (row.bodySelection === 'AWAY' ? 'X2' : '1X')
        : row.tipType === 'HOME_WIN'
          ? '1'
          : row.tipType === 'AWAY_WIN'
            ? '2'
            : null,
  }));

  const comboRaw = await buildDailyThreeFoldCombo(now);
  const combo = serializeDailyCombo(comboRaw, false);

  const settled = await prisma.prediction.findMany({
    where: { isSkipped: false, resultStatus: { not: 'PENDING' } },
    include: { match: true },
  });
  const overall = computeStats(settled).overall;
  const vipRows = settled.filter((row) => !row.isFree);
  const vip = computeStats(vipRows).overall;

  return {
    dateLabel: cycleStart.toISOString().slice(0, 10),
    freePicks,
    combo,
    comboMatchups: [0, 1, 2].map((slotIndex) => {
      const leg = comboRaw.legs[slotIndex];
      return leg ? { homeTeam: leg.homeTeam, awayTeam: leg.awayTeam } : null;
    }),
    overallWinRate: overall.winRate,
    overallWins: overall.wins,
    overallDecisive: overall.wins + overall.losses + overall.pushes,
    vipWinRate: vip.winRate,
    vipWins: vip.wins,
    vipDecisive: vip.wins + vip.losses + vip.pushes,
    appUrl: TELEGRAM_APP_URL,
  };
}

export function resetTelegramBroadcastStateForTests(): void {
  lastSuccessfulDigestDay = null;
  lastDigestAttemptAt = 0;
  digestInFlight = null;
}

export async function broadcastDailySlateDigest(
  options: { now?: Date; force?: boolean } = {}
): Promise<DailyBroadcastResult> {
  if (!isTelegramDigestConfigured()) {
    return {
      sent: false,
      skipped: true,
      reason: 'telegram_not_configured',
      error: 'TELEGRAM_BOT_TOKEN or TELEGRAM_CHANNEL_ID is not configured on the server.',
    };
  }

  const now = options.now ?? new Date();
  const force = options.force === true;
  const dayKey = footballDayStart(now).toISOString();

  if (!force && lastSuccessfulDigestDay === dayKey) {
    return { sent: false, skipped: true, reason: 'already_sent_today' };
  }
  if (!force && Date.now() - lastDigestAttemptAt < FAILURE_RETRY_COOLDOWN_MS) {
    return { sent: false, skipped: true, reason: 'retry_cooldown' };
  }

  if (digestInFlight) {
    return digestInFlight;
  }

  const channelId = getTelegramChannelId();
  lastDigestAttemptAt = Date.now();
  digestInFlight = (async () => {
    try {
      const input = await collectDailyDigestInput(now);
      const delivery = await sendTelegramChannelMessageDetailed(
        buildDailyDigestMessage(input),
        buildDailyDigestKeyboard(input.appUrl)
      );
      if (delivery.ok) {
        lastSuccessfulDigestDay = dayKey;
        return { sent: true, skipped: false, channelId };
      }
      return {
        sent: false,
        skipped: false,
        reason: 'telegram_api_failed',
        channelId,
        error: delivery.error || 'Telegram API request failed',
      };
    } catch (err) {
      const message = (err as Error)?.message || 'broadcast_error';
      return {
        sent: false,
        skipped: false,
        reason: message,
        channelId,
        error: message,
      };
    } finally {
      digestInFlight = null;
    }
  })();

  return digestInFlight;
}
