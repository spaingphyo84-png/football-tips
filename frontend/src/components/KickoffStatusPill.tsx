import { useEffect, useState } from 'react';
import { useI18n } from '../contexts/I18nContext';

const LIVE_WINDOW_MS = 2 * 60 * 60 * 1000;

function formatCountdown(ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function KickoffStatusPill({
  kickoff,
  status,
  resultStatus,
}: {
  kickoff: string;
  status?: string;
  resultStatus?: string;
}) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const finished =
    status === 'FINISHED' ||
    status === 'VOID' ||
    (resultStatus != null && resultStatus !== 'PENDING');
  const kickoffMs = new Date(kickoff).getTime();
  const diff = kickoffMs - now;

  let text: string;
  let tone: string;
  let pulse = false;

  if (finished || (Number.isFinite(kickoffMs) && diff < -LIVE_WINDOW_MS)) {
    text = t('kickoff.finished');
    tone = 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400';
  } else if (Number.isFinite(kickoffMs) && diff <= 0) {
    text = t('kickoff.live');
    tone = 'bg-rose-100 font-bold text-rose-700 dark:bg-rose-900/40 dark:text-rose-300';
    pulse = true;
  } else if (Number.isFinite(kickoffMs)) {
    text = t('kickoff.startsIn', { time: formatCountdown(diff) });
    tone = 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300';
  } else {
    text = t('kickoff.started');
    tone = 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400';
  }

  return (
    <span className={`badge whitespace-nowrap ${tone}`}>
      {pulse && <span className="mr-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-rose-500" />}
      {text}
    </span>
  );
}
