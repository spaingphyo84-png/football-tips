import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import type { Prediction, PredictionTeaser, StatsResult } from '../api/types';
import { PredictionCard } from '../components/PredictionCard';
import { ErrorState, Spinner } from '../components/Spinner';
import { StatsPanel } from '../components/StatsPanel';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../contexts/I18nContext';
import { SparklesIcon, TrophyIcon } from '../components/icons';

interface PredictionsResponse {
  canViewFull: boolean;
  predictions: Prediction[];
}

interface TeasersResponse {
  canViewFull: boolean;
  teasers: PredictionTeaser[];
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
  });

  const teasersQuery = useQuery({
    queryKey: ['teasers', scope],
    queryFn: () => api.get<TeasersResponse>('/api/predictions/teasers'),
  });

  const freePicks = (predictionsQuery.data?.predictions ?? []).filter(
    (prediction) => prediction.isFree
  );
  const teasers = teasersQuery.data?.teasers ?? [];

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
        {teasersQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : teasersQuery.isError ? (
          <ErrorState
            message={(teasersQuery.error as Error)?.message ?? t('common.error')}
            onRetry={() => void teasersQuery.refetch()}
          />
        ) : teasers.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('home.vip.empty')}
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {teasers.map((teaser) => (
              <PredictionCard key={teaser.id} prediction={teaser} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
