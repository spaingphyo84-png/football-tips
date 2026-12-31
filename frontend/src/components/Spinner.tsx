import { useEffect, useState } from 'react';
import { isUsingCachedData, onConnectivityFallback } from '../api/client';
import { useI18n } from '../contexts/I18nContext';

export function Spinner({ className = 'h-6 w-6' }: { className?: string }) {
  return (
    <svg
      className={`animate-spin text-brand-600 dark:text-brand-400 ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      role="status"
      aria-label="Loading"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-90"
        fill="currentColor"
        d="M4 12a8 8 0 0 1 8-8V0C5.373 0 0 5.373 0 12h4Z"
      />
    </svg>
  );
}

export function FullPageLoader() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-slate-500 dark:text-slate-400">
      <Spinner className="h-8 w-8" />
      <p className="text-sm">{t('common.loading')}</p>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useI18n();
  const isConnectivity = /network|connection|unstable|fetch|timeout/i.test(message);
  return (
    <div className="card flex flex-col items-center gap-3 p-8 text-center">
      <p
        className={`text-sm font-medium ${
          isConnectivity
            ? 'text-amber-700 dark:text-amber-300'
            : 'text-rose-600 dark:text-rose-400'
        }`}
      >
        {isConnectivity ? t('home.connectivity.offline') : message}
      </p>
      {onRetry && (
        <button type="button" className="btn btn-secondary" onClick={onRetry}>
          {t('common.retry')}
        </button>
      )}
    </div>
  );
}

export function ConnectivityNotice() {
  const { t } = useI18n();
  const [fallback, setFallback] = useState(() => isUsingCachedData());

  useEffect(() => onConnectivityFallback(() => setFallback(true)), []);
  useEffect(() => {
    if (!fallback) return;
    const timer = setInterval(() => setFallback(isUsingCachedData()), 10_000);
    return () => clearInterval(timer);
  }, [fallback]);

  if (!fallback) return null;
  return (
    <div
      role="status"
      className="rounded-xl border border-amber-200/80 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-800 dark:border-amber-800/40 dark:bg-amber-950/30 dark:text-amber-300"
    >
      {t('home.connectivity.cached')}
    </div>
  );
}
