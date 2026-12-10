import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { SkippedPredictionsResponse } from '../../api/types';
import { Spinner } from '../../components/Spinner';
import { TrophyIcon } from '../../components/icons';
import { useI18n } from '../../contexts/I18nContext';

export function SkippedGamesPanel() {
  const { t } = useI18n();

  const skippedQuery = useQuery({
    queryKey: ['adminSkipped'],
    queryFn: () => api.get<SkippedPredictionsResponse>('/api/predictions/skipped'),
  });

  const predictions = skippedQuery.data?.predictions ?? [];
  const bettingDay = skippedQuery.data?.bettingDay;

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <span aria-hidden>⚠️</span>
            {t('admin.skipped.title')}
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {t('admin.skipped.subtitle')}
          </p>
          {bettingDay && (
            <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
              {bettingDay}
            </p>
          )}
        </div>
        <span className="rounded-full bg-rose-100 px-3 py-1 text-xs font-bold text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">
          {predictions.length}
        </span>
      </div>

      {skippedQuery.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner className="h-6 w-6" />
        </div>
      ) : skippedQuery.error ? (
        <p className="card p-4 text-sm font-medium text-rose-700 dark:text-rose-300">
          {(skippedQuery.error as Error).message}
        </p>
      ) : predictions.length === 0 ? (
        <p className="card p-6 text-center text-sm text-slate-500 dark:text-slate-400">
          {t('admin.skipped.empty')}
        </p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {predictions.map((prediction) => (
            <article
              key={prediction.id}
              className="card space-y-3 border-rose-200 p-4 dark:border-rose-900/60"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold">
                    {prediction.match.homeTeam}{' '}
                    <span className="font-normal text-slate-400">vs</span>{' '}
                    {prediction.match.awayTeam}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {prediction.match.league}
                  </p>
                </div>
                <TrophyIcon className="h-4 w-4 shrink-0 text-rose-500" />
              </div>

              <div className="grid grid-cols-2 gap-2 text-sm">
                <div>
                  <p className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    {t('prediction.tip')}
                  </p>
                  <p className="font-semibold">{prediction.tip}</p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    {t('admin.skipped.confidence')}
                  </p>
                  <p className="font-semibold text-rose-600 dark:text-rose-400">
                    {prediction.confidence ?? '—'}%
                  </p>
                </div>
              </div>

              <p className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 dark:bg-rose-900/30 dark:text-rose-300">
                {t('admin.skipped.reason')}
              </p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
