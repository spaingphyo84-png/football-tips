import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import type { Prediction, StatsResult } from '../api/types';
import { PredictionCard } from '../components/PredictionCard';
import { ErrorState, Spinner } from '../components/Spinner';
import { StatsPanel } from '../components/StatsPanel';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../contexts/I18nContext';
import { SparklesIcon, TrophyIcon } from '../components/icons';
import {
  currentFootballDayWindowLabel,
  formatFootballDayWindow,
} from '../utils/footballDay';

interface PredictionsResponse {
  canViewFull: boolean;
  bettingDay?: string;
  footballDayWindow?: string;
  cycleStart?: string;
  cycleEnd?: string;
  predictions: Prediction[];
}

export function HomePage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const scope = user?.id ?? 'guest';

  const statsQuery = useQuery({
    queryKey: ['stats'],
    queryFn: () => api.get<StatsResult>('/api/predictions/stats'),
  });

  const predictionsQuery = useQuery({
    queryKey: ['predictions', scope],
    queryFn: () => api.get<PredictionsResponse>('/api/predictions'),
    refetchInterval: 5 * 60 * 1000,
  });

  const allPredictions = predictionsQuery.data?.predictions ?? [];
  const footballDayWindow =
    predictionsQuery.data?.footballDayWindow ||
    formatFootballDayWindow(
      predictionsQuery.data?.cycleStart,
      predictionsQuery.data?.cycleEnd
    ) ||
    currentFootballDayWindowLabel();
  const bankerFirst = (a: Prediction, b: Prediction) =>
    Number(b.isBanker) - Number(a.isBanker);
  const freePicks = allPredictions
    .filter((prediction) => prediction.isFree)
    .sort(bankerFirst);
  const vipPicks = allPredictions
    .filter((prediction) => !prediction.isFree)
    .sort(bankerFirst);

  return (
    <div className="container-page space-y-14">
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-brand-600 via-brand-700 to-emerald-900 px-6 py-12 text-white shadow-soft sm:px-10 sm:py-16">
        <div className="absolute -right-16 -top-16 h-56 w-56 rounded-full bg-white/10 blur-2xl" />
        <div className="absolute -bottom-24 left-10 h-64 w-64 rounded-full bg-brand-300/20 blur-3xl" />
        <div className="relative max-w-2xl space-y-5">
          <span className="badge bg-white/15 text-white backdrop-blur">
            <SparklesIcon className="h-4 w-4" />
            {t('home.hero.badge')}
          </span>
          <h1 className="text-3xl font-extrabold leading-tight tracking-tight sm:text-5xl">
            {t('home.hero.title')}
          </h1>
          <p className="text-base text-white/85 sm:text-lg">{t('home.hero.subtitle')}</p>
          <div className="flex flex-wrap gap-3 pt-1">
            <Link to="/subscribe" className="btn bg-white text-brand-700 hover:bg-brand-50">
              {t('home.hero.cta')}
            </Link>
            <Link
              to="/history"
              className="btn border border-white/30 bg-white/10 text-white backdrop-blur hover:bg-white/20"
            >
              <TrophyIcon className="h-4 w-4" />
              {t('home.hero.secondary')}
            </Link>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight sm:text-2xl">{t('home.stats.title')}</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">{t('home.stats.subtitle')}</p>
        </div>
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
      </section>

      <section className="space-y-4">
        <div className="flex items-end justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold tracking-tight sm:text-2xl">
              {t('home.free.title')}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {t('home.free.subtitle')}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t('home.cycle.window', { window: footballDayWindow })}
            </p>
            <p className="mt-1 text-xs font-medium text-brand-600 dark:text-brand-400">
              {t('home.cycle.note')}
            </p>
          </div>
        </div>
        {predictionsQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : predictionsQuery.isError ? (
          <ErrorState
            message={(predictionsQuery.error as Error)?.message ?? t('common.error')}
            onRetry={() => void predictionsQuery.refetch()}
          />
        ) : freePicks.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('home.free.empty')}
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {freePicks.map((prediction) => (
              <PredictionCard key={prediction.id} prediction={prediction} />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold tracking-tight sm:text-2xl">
              {t('home.vip.title')}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {t('home.vip.subtitle')}
            </p>
          </div>
          <Link to="/subscribe" className="btn btn-primary">
            {t('home.vip.unlock')}
          </Link>
        </div>
        {predictionsQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : predictionsQuery.isError ? (
          <ErrorState
            message={(predictionsQuery.error as Error)?.message ?? t('common.error')}
            onRetry={() => void predictionsQuery.refetch()}
          />
        ) : vipPicks.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('home.vip.empty')}
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {vipPicks.map((prediction) => (
              <PredictionCard key={prediction.id} prediction={prediction} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
