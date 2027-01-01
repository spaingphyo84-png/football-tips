import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, loadApiCache } from '../api/client';
import type { DailyCombo, Prediction, StatsResult } from '../api/types';
import { DailyComboBanner } from '../components/DailyComboBanner';
import { LeagueFilterBar } from '../components/LeagueFilterBar';
import { PredictionCard } from '../components/PredictionCard';
import { ConnectivityNotice, ErrorState, Spinner } from '../components/Spinner';
import { StatsPanel } from '../components/StatsPanel';
import { VipPromoBanner } from '../components/VipPromoBanner';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../contexts/I18nContext';
import { SparklesIcon, TrophyIcon } from '../components/icons';
import {
  currentFootballDayWindowLabel,
  formatFootballDayWindow,
} from '../utils/footballDay';
import { formatPercent, formatUnits } from '../utils/format';

interface PredictionsResponse {
  canViewFull: boolean;
  bettingDay?: string;
  footballDayWindow?: string;
  cycleStart?: string;
  cycleEnd?: string;
  vipTeaser?: { vipCount: number; superBankerCount: number; maxVipConfidence: number };
  predictions: Prediction[];
  combo?: DailyCombo | null;
}

export function HomePage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const scope = user
    ? `${user.id}:${user.role}:${user.vipActive ?? ''}:${user.vipExpiresAt ?? ''}`
    : 'guest';

  const [selectedLeague, setSelectedLeague] = useState('ALL');

  const statsQuery = useQuery({
    queryKey: ['stats'],
    queryFn: () => api.get<StatsResult>('/api/predictions/stats'),
    placeholderData: () => loadApiCache<StatsResult>('/api/predictions/stats') ?? undefined,
  });

  const predictionsQuery = useQuery({
    queryKey: ['predictions', scope],
    queryFn: () => api.get<PredictionsResponse>('/api/predictions'),
    placeholderData: () => loadApiCache<PredictionsResponse>('/api/predictions') ?? undefined,
    refetchInterval: 5 * 60 * 1000,
  });

  const allPredictions = predictionsQuery.data?.predictions ?? [];
  const availableLeagues = Object.entries(
    allPredictions.reduce<Record<string, number>>((counts, prediction) => {
      const league = prediction.match?.league?.trim();
      if (league) counts[league] = (counts[league] ?? 0) + 1;
      return counts;
    }, {})
  )
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const inSelectedLeague = (prediction: Prediction) =>
    selectedLeague === 'ALL' || prediction.match?.league === selectedLeague;
  const canViewFull = predictionsQuery.data?.canViewFull ?? false;
  const footballDayWindow =
    predictionsQuery.data?.footballDayWindow ||
    formatFootballDayWindow(
      predictionsQuery.data?.cycleStart,
      predictionsQuery.data?.cycleEnd
    ) ||
    currentFootballDayWindowLabel();
  const byKickoffAsc = (a: Prediction, b: Prediction) =>
    new Date(a.match?.kickoff ?? 0).getTime() - new Date(b.match?.kickoff ?? 0).getTime() ||
    (a.displayOrder ?? 0) - (b.displayOrder ?? 0) ||
    new Date(a.publishedAt).getTime() - new Date(b.publishedAt).getTime() ||
    a.id.localeCompare(b.id);
  const freePicks = allPredictions
    .filter((prediction) => prediction.isFree && inSelectedLeague(prediction))
    .sort(byKickoffAsc);
  const vipPicks = allPredictions
    .filter((prediction) => !prediction.isFree && inSelectedLeague(prediction))
    .sort(byKickoffAsc);

  const vipStats = statsQuery.data?.vip;
  const vipStreak = statsQuery.data?.vipStreak;
  const allVipPicks = allPredictions.filter((prediction) => !prediction.isFree);
  const vipTeaser = predictionsQuery.data?.vipTeaser ?? {
    vipCount: allVipPicks.length,
    superBankerCount: allVipPicks.filter((p) => p.isBanker).length,
    maxVipConfidence: allVipPicks.reduce((m, p) => Math.max(m, p.confidence ?? 0), 0),
  };

  return (
    <div className="container-page space-y-14">
      <ConnectivityNotice />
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

      <DailyComboBanner combo={predictionsQuery.data?.combo ?? null} />

      <section className="space-y-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight sm:text-2xl">{t('home.stats.title')}</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">{t('home.stats.subtitle')}</p>
        </div>
        {statsQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : !statsQuery.data ? (
          statsQuery.isError ? (
            <ErrorState
              message={(statsQuery.error as Error)?.message ?? t('common.error')}
              onRetry={() => void statsQuery.refetch()}
            />
          ) : (
            <div className="flex justify-center py-6">
              <Spinner />
            </div>
          )
        ) : (
          <div className="space-y-4">
            <StatsPanel stats={statsQuery.data.overall} />
            {vipStats && (
              <div className="card overflow-hidden border-amber-200/70 bg-gradient-to-r from-amber-50 to-emerald-50 dark:border-amber-800/40 dark:from-amber-950/20 dark:to-emerald-950/20">
                <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                      {t('home.vipTrack.title')}
                    </p>
                    <p className="text-sm text-slate-600 dark:text-slate-300">{t('home.vipTrack.subtitle')}</p>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div>
                      <p className="text-[11px] font-medium uppercase text-slate-500 dark:text-slate-400">{t('home.vipTrack.winRate')}</p>
                      <p className="text-xl font-extrabold text-emerald-600 dark:text-emerald-400">{formatPercent(vipStats.winRate)}</p>
                    </div>
                    <div>
                      <p className="text-[11px] font-medium uppercase text-slate-500 dark:text-slate-400">{t('home.vipTrack.profit')}</p>
                      <p className="text-xl font-extrabold text-amber-600 dark:text-amber-400">{formatUnits(vipStats.profitUnits)}</p>
                    </div>
                    <div>
                      <p className="text-[11px] font-medium uppercase text-slate-500 dark:text-slate-400">{t('home.vipTrack.wins')}</p>
                      <p className="text-xl font-extrabold text-slate-800 dark:text-slate-100">{vipStats.wins}</p>
                    </div>
                    <div>
                      <p className="text-[11px] font-medium uppercase text-slate-500 dark:text-slate-400">{t('home.vipTrack.streak')}</p>
                      <p className="text-xl font-extrabold text-slate-800 dark:text-slate-100">{vipStreak?.winStreak ?? 0}</p>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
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
        <LeagueFilterBar
          leagues={availableLeagues}
          totalCount={allPredictions.length}
          selected={selectedLeague}
          onSelect={setSelectedLeague}
        />
        {predictionsQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : !predictionsQuery.data ? (
          <ErrorState
            message={(predictionsQuery.error as Error)?.message ?? t('common.error')}
            onRetry={() => void predictionsQuery.refetch()}
          />
        ) : freePicks.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {selectedLeague === 'ALL' ? t('home.free.empty') : t('home.leagueFilter.empty')}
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

        <VipPromoBanner
          vipCount={vipTeaser.vipCount}
          superBankerCount={vipTeaser.superBankerCount}
          maxVipConfidence={vipTeaser.maxVipConfidence}
          vipWinRate={vipStats?.winRate}
          vipWinStreak={vipStreak?.winStreak}
          last5Wins={vipStreak?.last5Wins}
          last5Settled={vipStreak?.last5Settled}
          canViewFull={canViewFull}
        />

        {predictionsQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : !predictionsQuery.data ? (
          <ErrorState
            message={(predictionsQuery.error as Error)?.message ?? t('common.error')}
            onRetry={() => void predictionsQuery.refetch()}
          />
        ) : vipPicks.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {selectedLeague === 'ALL' ? t('home.vip.empty') : t('home.leagueFilter.empty')}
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
