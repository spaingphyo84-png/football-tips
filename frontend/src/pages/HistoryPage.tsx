import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { HistoryPrediction, StatsResult } from '../api/types';
import { ResultBadge } from '../components/Badge';
import { ErrorState, Spinner } from '../components/Spinner';
import { StatsPanel } from '../components/StatsPanel';
import { useI18n } from '../contexts/I18nContext';
import { formatDateShort, formatPercent, formatUnits } from '../utils/format';

interface HistoryResponse {
  predictions: HistoryPrediction[];
}

export function HistoryPage() {
  const { t } = useI18n();

  const statsQuery = useQuery({
    queryKey: ['stats'],
    queryFn: () => api.get<StatsResult>('/api/predictions/stats'),
  });

  const historyQuery = useQuery({
    queryKey: ['history'],
    queryFn: () => api.get<HistoryResponse>('/api/predictions/history'),
  });

  const leagueRows = Object.entries(statsQuery.data?.byLeague ?? {}).sort(
    (a, b) => b[1].settled - a[1].settled
  );

  return (
    <div className="container-page space-y-8 sm:space-y-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          {t('history.title')}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t('history.subtitle')}</p>
      </header>

      {statsQuery.isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : statsQuery.isError || !statsQuery.data ? (
        <ErrorState
          message={(statsQuery.error as Error)?.message ?? t('common.error')}
          onRetry={() => void statsQuery.refetch()}
        />
      ) : (
        <StatsPanel stats={statsQuery.data.overall} />
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-bold tracking-tight">{t('history.byLeague')}</h2>
        {leagueRows.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('common.empty')}
          </p>
        ) : (
          <div className="card overflow-x-auto md:overflow-visible">
            <table className="table-stack w-full text-sm">
              <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-semibold">{t('history.league')}</th>
                  <th className="px-4 py-3 font-semibold">{t('stats.settled')}</th>
                  <th className="px-4 py-3 font-semibold">{t('stats.wins')}</th>
                  <th className="px-4 py-3 font-semibold">{t('stats.losses')}</th>
                  <th className="px-4 py-3 font-semibold">{t('stats.winRate')}</th>
                  <th className="px-4 py-3 font-semibold">{t('stats.roi')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {leagueRows.map(([league, bucket]) => (
                  <tr key={league}>
                    <td data-label={t('history.league')} className="px-4 py-3 font-medium">{league}</td>
                    <td data-label={t('stats.settled')} className="px-4 py-3">{bucket.settled}</td>
                    <td data-label={t('stats.wins')} className="px-4 py-3 text-brand-600 dark:text-brand-400">{bucket.wins}</td>
                    <td data-label={t('stats.losses')} className="px-4 py-3 text-rose-600 dark:text-rose-400">{bucket.losses}</td>
                    <td data-label={t('stats.winRate')} className="px-4 py-3">{formatPercent(bucket.winRate)}</td>
                    <td data-label={t('stats.roi')} className="px-4 py-3">{formatPercent(bucket.roi)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-bold tracking-tight">{t('history.recent')}</h2>
        {historyQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : historyQuery.isError ? (
          <ErrorState
            message={(historyQuery.error as Error)?.message ?? t('common.error')}
            onRetry={() => void historyQuery.refetch()}
          />
        ) : (historyQuery.data?.predictions.length ?? 0) === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('history.empty')}
          </p>
        ) : (
          <div className="card overflow-x-auto md:overflow-visible">
            <table className="table-stack w-full text-sm">
              <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-semibold">{t('history.date')}</th>
                  <th className="px-4 py-3 font-semibold">{t('admin.predictions.league')}</th>
                  <th className="px-4 py-3 font-semibold">Match</th>
                  <th className="px-4 py-3 font-semibold">{t('history.pick')}</th>
                  <th className="px-4 py-3 font-semibold">{t('history.predictedVsActual')}</th>
                  <th className="px-4 py-3 font-semibold">{t('prediction.result')}</th>
                  <th className="px-4 py-3 font-semibold">{t('prediction.profit')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {historyQuery.data?.predictions.map((row) => (
                  <tr key={row.id}>
                    <td data-label={t('history.date')} className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">
                      {formatDateShort(row.publishedAt)}
                    </td>
                    <td data-label={t('admin.predictions.league')} className="px-4 py-3">{row.match.league}</td>
                    <td data-label="Match" className="px-4 py-3">
                      <span className="font-medium">{row.match.homeTeam}</span>
                      <span className="text-slate-400"> vs </span>
                      <span className="font-medium">{row.match.awayTeam}</span>
                    </td>
                    <td data-label={t('history.pick')} className="px-4 py-3">
                      <div className="font-medium">
                        {row.tip ?? (row.locked ? t('prediction.locked') : '—')}
                      </div>
                      {(row.bodyOddsRaw || row.goalTotalRaw) && (
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {row.bodyOddsRaw ? `${t('prediction.bodyOdds')}: ${row.bodyOddsRaw}` : ''}
                          {row.bodyOddsRaw && row.goalTotalRaw ? ' · ' : ''}
                          {row.goalTotalRaw
                            ? `${t('prediction.goalTotal')}: ${row.goalTotalRaw}`
                            : ''}
                        </div>
                      )}
                    </td>
                    <td data-label={t('history.predictedVsActual')} className="px-4 py-3">
                      <div className="font-semibold">{row.predictedScore ?? '—'}</div>
                      {row.match.homeScore != null && row.match.awayScore != null && (
                        <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          {t('history.actual')}: {row.match.homeScore} - {row.match.awayScore}
                        </div>
                      )}
                    </td>
                    <td data-label={t('prediction.result')} className="px-4 py-3">
                      <ResultBadge status={row.resultStatus} />
                    </td>
                    <td data-label={t('prediction.profit')} className="px-4 py-3 font-semibold">{formatUnits(row.profitUnits)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
