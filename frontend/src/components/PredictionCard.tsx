import { Link } from 'react-router-dom';
import type { Prediction, PredictionTeaser } from '../api/types';
import { useI18n } from '../contexts/I18nContext';
import { formatDate, formatUnits } from '../utils/format';
import { ResultBadge } from './Badge';
import { LockIcon } from './icons';

export function PredictionCard({
  prediction,
}: {
  prediction: Prediction | PredictionTeaser;
}) {
  const { t } = useI18n();
  const { match } = prediction;
  const locked = prediction.locked;
  const hasResult = 'resultStatus' in prediction;
  const isFree = 'isFree' in prediction ? prediction.isFree : false;

  return (
    <article className="card flex flex-col gap-4 p-5 transition hover:-translate-y-0.5 hover:shadow-lg">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <span className="rounded-md bg-slate-100 px-2 py-0.5 dark:bg-slate-800">
              {match.league}
            </span>
            <span>{formatDate(match.kickoff)}</span>
          </div>
          <h3 className="mt-2 truncate text-lg font-bold tracking-tight">
            {match.homeTeam} <span className="font-normal text-slate-400">vs</span>{' '}
            {match.awayTeam}
          </h3>
        </div>
        <span
          className={`badge shrink-0 ${
            isFree
              ? 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300'
              : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
          }`}
        >
          {isFree ? t('prediction.free') : t('prediction.vip')}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="badge bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          {t(`tipType.${prediction.tipType}`)}
        </span>
        {prediction.bodyOddsRaw && (
          <span className="badge bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
            {t('prediction.bodyOdds')}: {prediction.bodyOddsRaw}
            {prediction.bodySelection ? ` (${prediction.bodySelection})` : ''}
          </span>
        )}
        {prediction.goalTotalRaw && (
          <span className="badge bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300">
            {t('prediction.goalTotal')}: {prediction.goalTotalRaw}
            {prediction.goalTotalSide ? ` (${prediction.goalTotalSide})` : ''}
          </span>
        )}
        {hasResult && <ResultBadge status={prediction.resultStatus} />}
      </div>

      <div>
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium text-slate-600 dark:text-slate-300">
            {t('prediction.confidence')}
          </span>
          <span className="font-semibold">
            {prediction.confidence != null ? `${prediction.confidence}%` : t('prediction.vip')}
          </span>
        </div>
        <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div
            className={`h-full rounded-full bg-brand-500 ${locked ? 'blur-sm' : ''}`}
            style={{
              width: `${Math.max(0, Math.min(100, prediction.confidence ?? 65))}%`,
            }}
          />
        </div>
      </div>

      <div
        className={`rounded-xl bg-slate-50 p-4 dark:bg-slate-950/60 ${
          locked ? 'select-none blur-[2px]' : ''
        }`}
      >
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          {t('prediction.tip')}
        </p>
        {locked ? (
          <p className="mt-1 flex items-center gap-2 text-sm font-semibold text-slate-400">
            <LockIcon className="h-4 w-4" />
            {t('prediction.locked')}
          </p>
        ) : (
          <>
            <p className="mt-1 text-base font-bold text-brand-700 dark:text-brand-400">
              {prediction.tip}
            </p>
            {'recommendedPick' in prediction && prediction.recommendedPick && (
              <p className="mt-1 text-sm font-medium text-slate-600 dark:text-slate-300">
                {prediction.recommendedPick}
              </p>
            )}
            {'predictedScore' in prediction && prediction.predictedScore && (
              <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {t('prediction.predictedScore')}:{' '}
                <span className="text-sm font-bold text-slate-700 dark:text-slate-200">
                  {prediction.predictedScore}
                </span>
              </p>
            )}
          </>
        )}
      </div>

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          {t('prediction.analysis')}
        </p>
        {locked ? (
          <p className="mt-1 text-sm text-slate-400">{t('prediction.lockedAnalysis')}</p>
        ) : (
          <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            {prediction.analysis}
          </p>
        )}
      </div>

      {hasResult && prediction.profitUnits != null && (
        <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-sm dark:border-slate-800">
          <span className="text-slate-500 dark:text-slate-400">{t('prediction.profit')}</span>
          <span className="font-semibold">{formatUnits(prediction.profitUnits)}</span>
        </div>
      )}

      {locked && (
        <Link to="/subscribe" className="btn btn-primary w-full">
          <LockIcon className="h-4 w-4" />
          {t('home.vip.locked')}
        </Link>
      )}
    </article>
  );
}
