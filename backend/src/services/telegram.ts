import fs from 'fs';
import path from 'path';
import { env } from '../config/env';
import { reviewPayment } from './paymentReview';

const POLL_TIMEOUT = 25;

interface TgResponse<T = any> {
  ok: boolean;
  result?: T;
  description?: string;
}

function enabled(): boolean {
  return Boolean(env.telegram.botToken && env.telegram.adminChatId);
}

function botApi(method: string): string {
  return `https://api.telegram.org/bot${env.telegram.botToken}/${method}`;
}

async function tgCall<T = any>(method: string, body?: unknown): Promise<T | null> {
  if (!env.telegram.botToken) return null;
  try {
    const res = await fetch(botApi(method), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(35000),
    });
    const data = (await res.json().catch(() => null)) as TgResponse<T> | null;
    if (!res.ok || !data?.ok) {
      console.error(`[telegram] ${method} failed:`, data?.description ?? res.status);
      return null;
    }
    return data.result ?? null;
  } catch (err) {
    console.error(`[telegram] ${method} error:`, (err as Error).message);
    return null;
  }
}

function captionFor(payment: {
  id: string;
  amountMMK: number;
  method: string;
  transactionRef: string;
  user?: { email: string } | null;
  plan?: { name: string; durationDays: number } | null;
}, statusLine?: string): string {
  const lines = [
    '🧾 VIP Payment Request',
    `User: ${payment.user?.email ?? '-'}`,
    `Plan: ${payment.plan?.name ?? '-'} (${payment.plan?.durationDays ?? '-'} days)`,
    `Amount: ${payment.amountMMK.toLocaleString('en-US')} MMK`,
    `Method: ${payment.method}`,
    `Txn Ref: ${payment.transactionRef}`,
    `Payment ID: ${payment.id}`,
  ];
  if (statusLine) lines.push('', statusLine);
  return lines.join('\n');
}

function reviewKeyboard(paymentId: string) {
  return {
    inline_keyboard: [[
      { text: '✅ Approve VIP', callback_data: `approve_${paymentId}` },
      { text: '❌ Reject', callback_data: `reject_${paymentId}` },
    ]],
  };
}

export async function notifyAdminNewPayment(payment: any): Promise<void> {
  if (!enabled()) return;

  const caption = captionFor(payment);
  const reply_markup = reviewKeyboard(payment.id);
  const chat_id = env.telegram.adminChatId;
  const receiptPath = typeof payment.receiptPath === 'string' ? payment.receiptPath : null;
  const absolute = receiptPath ? path.resolve(process.cwd(), receiptPath) : null;

  if (absolute && fs.existsSync(absolute)) {
    const form = new FormData();
    form.append('chat_id', chat_id);
    form.append('caption', caption.slice(0, 1024));
    form.append('reply_markup', JSON.stringify(reply_markup));
    const buf = fs.readFileSync(absolute);
    const ext = path.extname(absolute).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    form.append('photo', new Blob([buf], { type: mime }), path.basename(absolute));
    try {
      const res = await fetch(botApi('sendPhoto'), {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(35000),
      });
      const data = (await res.json().catch(() => null)) as TgResponse | null;
      if (res.ok && data?.ok) return;
      console.error('[telegram] sendPhoto failed, falling back to text:', data?.description ?? res.status);
    } catch (err) {
      console.error('[telegram] sendPhoto error:', (err as Error).message);
    }
  }

  await tgCall('sendMessage', { chat_id, text: caption, reply_markup });
}

export async function notifyAdminAutoSettlement(summary: {
  settled: number;
  providers: string[];
  matches: { fixture: string; finalScore: string; settled: number }[];
}): Promise<void> {
  if (!enabled() || summary.settled <= 0 || env.nodeEnv === 'test') return;

  const lines = [
    '✅ Auto-settlement complete',
    `Settled ${summary.settled} prediction(s) across ${summary.matches.length} match(es).`,
    summary.providers.length ? `Providers: ${summary.providers.join(', ')}` : '',
    '',
  ].filter(Boolean);

  for (const match of summary.matches.slice(0, 10)) {
    lines.push(`• ${match.fixture} — ${match.finalScore} (${match.settled} pick${match.settled === 1 ? '' : 's'})`);
  }
  if (summary.matches.length > 10) {
    lines.push(`…and ${summary.matches.length - 10} more match(es).`);
  }

  await tgCall('sendMessage', {
    chat_id: env.telegram.adminChatId,
    text: lines.join('\n').slice(0, 4096),
  });
}

async function answerCallback(callbackQueryId: string, text: string): Promise<void> {
  await tgCall('answerCallbackQuery', { callback_query_id: callbackQueryId, text, show_alert: false });
}

async function handleCallbackQuery(update: any): Promise<void> {
  const cq = update?.callback_query;
  if (!cq) return;
  const fromId = String(cq.from?.id ?? '');
  const data = String(cq.data ?? '');
  const msg = cq.message;
  const chatId = String(msg?.chat?.id ?? '');

  if (chatId !== String(env.telegram.adminChatId) || fromId !== String(env.telegram.adminChatId)) {
    await answerCallback(cq.id, 'Unauthorized');
    return;
  }

  const approveMatch = /^approve_(.+)$/.exec(data);
  const rejectMatch = /^reject_(.+)$/.exec(data);
  if (!approveMatch && !rejectMatch) {
    await answerCallback(cq.id, 'Unknown action');
    return;
  }

  const paymentId = (approveMatch?.[1] ?? rejectMatch?.[1] ?? '').trim();
  const result = approveMatch
    ? await reviewPayment({ paymentId, decision: 'APPROVED', reviewerId: null })
    : await reviewPayment({ paymentId, decision: 'REJECTED', reviewerId: null, reason: 'Rejected via Telegram' });

  await answerCallback(cq.id, result.message.slice(0, 180));

  const originalCaption = typeof msg?.caption === 'string' ? msg.caption : (typeof msg?.text === 'string' ? msg.text : '');
  const newCaption = `${originalCaption}\n\n${result.message}`.slice(0, 1024);

  if (msg?.message_id) {
    if (typeof msg.caption === 'string') {
      await tgCall('editMessageCaption', {
        chat_id: chatId,
        message_id: msg.message_id,
        caption: newCaption,
        reply_markup: { inline_keyboard: [] },
      });
    } else {
      await tgCall('editMessageText', {
        chat_id: chatId,
        message_id: msg.message_id,
        text: newCaption,
        reply_markup: { inline_keyboard: [] },
      });
    }
  }
}

// ---- Long polling ----

let polling = false;
let offset = 0;

async function pollOnce(): Promise<void> {
  const res = await fetch(botApi('getUpdates'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ timeout: POLL_TIMEOUT, offset, allowed_updates: ['callback_query'] }),
    signal: AbortSignal.timeout((POLL_TIMEOUT + 10) * 1000),
  });
  const data = (await res.json().catch(() => null)) as TgResponse<any[]> | null;
  if (!res.ok || !data?.ok || !Array.isArray(data.result)) return;

  for (const update of data.result) {
    if (typeof update?.update_id === 'number') offset = update.update_id + 1;
    if (update?.callback_query) {
      await handleCallbackQuery(update);
    }
  }
}

async function pollLoop(): Promise<void> {
  while (polling) {
    try {
      await pollOnce();
    } catch (err) {
      console.error('[telegram] poll error:', (err as Error).message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

export function startTelegramPolling(): void {
  if (!env.telegram.botToken) return;
  if (polling) return;
  polling = true;
  // Drop pending updates on startup to avoid replaying stale callbacks.
  void (async () => {
    try {
      const res = await fetch(botApi('getUpdates'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timeout: 0, offset: -1, allowed_updates: ['callback_query'] }),
        signal: AbortSignal.timeout(10000),
      });
      const data = (await res.json().catch(() => null)) as TgResponse<any[]> | null;
      if (data?.ok && Array.isArray(data.result) && data.result.length > 0) {
        const last = data.result[data.result.length - 1];
        if (typeof last?.update_id === 'number') offset = last.update_id + 1;
      }
    } catch {
      // ignore; polling will still work
    }
    void pollLoop();
  })();
  console.log('[telegram] polling started');
}

export function stopTelegramPolling(): void {
  polling = false;
}

// ---- Optional: broadcast free picks to channel ----

export async function broadcastFreePicks(predictions: any[]): Promise<void> {
  const channel = env.telegram.freeChannelId;
  if (!env.telegram.botToken || !channel) return;
  const free = predictions.filter((p) => p && p.isFree && !p.isSkipped).slice(0, 3);
  if (free.length === 0) return;

  const lines = ['⚽ Free Picks (Today)', ''];
  for (const p of free) {
    const m = p.match ?? {};
    const fixture = `${m.homeTeam ?? '?'} vs ${m.awayTeam ?? '?'}`;
    const tip = p.recommendedPick ?? p.tip ?? p.tipType ?? '-';
    lines.push(`• ${fixture}`);
    lines.push(`  ${tip}`);
  }
  lines.push('', 'Full VIP analysis: open the app.');

  await tgCall('sendMessage', { chat_id: channel, text: lines.join('\n') });
}
