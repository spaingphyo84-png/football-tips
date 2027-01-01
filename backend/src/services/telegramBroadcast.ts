import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { computeStats } from '../utils/stats';
import { footballDayStart, footballDayEnd } from '../utils/bettingDay';
import { buildDailyThreeFoldCombo, serializeDailyCombo, type SerializedDailyCombo, type SerializedDailyComboLeg } from './dailyCombo';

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
}

export interface DailyDigestInput {
  dateLabel: string;
  freePicks: DailyDigestFreePick[];
  combo: SerializedDailyCombo;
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

function formatMarketLabel(tipType: string, code: string | null | undefined, fallback: string): string {
  if (tipType === 'DOUBLE_CHANCE') {
    const dc = code === 'X2' ? 'X2' : '1X';
    return dc === '1X' ? '1X (အိမ်ကွင်း သို့မဟုတ် သရေ)' : 'X2 (သရေ သို့မဟုတ် အဝေးကွင်း)';
  }
  if (tipType === 'HOME_WIN' || code === '1') return '1 (အိမ်ကွင်း အနိုင်ရ)';
  if (tipType === 'AWAY_WIN' || code === '2') return '2 (အဝေးကွင်း အနိုင်ရ)';
  return escapeHtml(fallback);
}

function formatComboLegLine(leg: SerializedDailyComboLeg | undefined, slot: number): string {
  const icon = slot === 1 ? '1️⃣' : slot === 2 ? '2️⃣' : '3️⃣';
  if (!leg || leg.placeholder) {
    return `${icon} ဖြည့်ဆည်းမည် (Coming soon)`;
  }
  if (leg.locked) {
    return `${icon} 🔒 VIP Banker Leg — VIP အဖွဲ့ဝင်များသာ ကြည့်နိုင်ပါသည်`;
  }
  const matchLabel = escapeHtml(`${leg.homeTeam ?? ''} vs ${leg.awayTeam ?? ''}`);
  const pickLabel = formatMarketLabel(String(leg.tipType ?? ''), leg.code, String(leg.pickLabel ?? ''));
  return `${icon} ${matchLabel}\n     ➜ <b>${pickLabel}</b> @ ${leg.decimalOdds ?? '-'}`;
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
      [{ text: '🔗 အသေးစိတ် အကြံပြုချက် နှင့် VIP ကြည့်ရန်', url: appUrl }],
    ],
  };
}

export function buildDailyDigestMessage(input: DailyDigestInput): string {
  const lines: string[] = [];
  lines.push(`📅 <b>နေ့စဉ် ဘောလုံး အကြံပြုချက် (${escapeHtml(input.dateLabel)})</b>`);
  lines.push('');
  lines.push('🔓 <b>အခမဲ့ (FREE) အကြံပြုချက်များ</b>');
  if (input.freePicks.length) {
    for (const pick of input.freePicks.slice(0, 3)) {
      lines.push(
        `• <b>${escapeHtml(pick.homeTeam)}</b> vs <b>${escapeHtml(pick.awayTeam)}</b> (${escapeHtml(pick.league)})`
      );
      lines.push(
        `   ✔ ${formatMarketLabel(pick.tipType, pick.code, pick.tip)} — ယုံကြည်မှု ${pick.confidence}%`
      );
    }
  } else {
    lines.push('• ယနေ့ Free အကြံပြုချက် ပြင်ဆင်နေဆဲပါ။');
  }

  lines.push('');
  lines.push('🎯 <b>အပိုင် ၃ ပွဲတွဲ မောင်း (3-Fold Safe Combo)</b>');
  lines.push(formatComboLegLine(input.combo.legs[0], 1));
  lines.push(formatComboLegLine(input.combo.legs[1], 2));
  lines.push(formatComboLegLine(input.combo.legs[2], 3));
  if (input.combo.combinedOdds != null) {
    lines.push(`💰 <b>စုစုပေါင်း Odds:</b> ${input.combo.combinedOdds}`);
  }

  lines.push('');
  lines.push('📊 <b>တိုက်ရိုက်အနိုင်အနှုန်း (Live Track Record)</b>');
  lines.push(
    `• အခြေခံ/ယေဘုယျ: <b>${formatRatePct(input.overallWinRate)}</b> (${input.overallWins}/${input.overallDecisive})`
  );
  lines.push(
    `• VIP အကြံပြုချက်: <b>${formatRatePct(input.vipWinRate)}</b> (${input.vipWins}/${input.vipDecisive})`
  );
  lines.push('');
  lines.push(`🌐 ${escapeHtml(input.appUrl)}`);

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
