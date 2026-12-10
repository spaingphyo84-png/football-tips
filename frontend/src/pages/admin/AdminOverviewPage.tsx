import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { Payment, StatsResult, User } from '../../api/types';
import { PaymentBadge } from '../../components/Badge';
import { ErrorState, Spinner } from '../../components/Spinner';
import { useI18n } from '../../contexts/I18nContext';
import { formatMMK, formatPercent } from '../../utils/format';
import { QuickImportUpload } from './QuickImportUpload';
import { ResultUpload } from './ResultUpload';
import { SkippedGamesPanel } from './SkippedGamesPanel';

interface UsersResponse {
  users: User[];
}
interface PaymentsResponse {
  payments: Payment[];
}
interface ArchiveResponse {
  archived: number;
  cycleStart: string;
  bettingDay: string;
}
interface ResultCheckResponse {
  checked: number;
  matched: number;
  settled: number;
  unmatched: number;
}

function currentBettingDay(): string {
  const offsetMs = (6 * 60 + 30) * 60 * 1000;
  const shifted = new Date(Date.now() + offsetMs);
  if (shifted.getUTCHours() < 12) {
    shifted.setUTCDate(shifted.getUTCDate() - 1);
  }
  return `${shifted.toISOString().slice(0, 10)} 12:00 MMT`;
}

function DailyMaintenancePanel() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['predictions'] });
    void queryClient.invalidateQueries({ queryKey: ['teasers'] });
    void queryClient.invalidateQueries({ queryKey: ['adminPredictions'] });
    void queryClient.invalidateQueries({ queryKey: ['adminMatches'] });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
    void queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const archiveMutation = useMutation({
    mutationFn: () => api.post<ArchiveResponse>('/api/matches/archive'),
    onSuccess: (data) => {
      setError(null);
      setMessage(t('admin.maintenance.clearDone', { count: data.archived }));
      invalidateAll();
    },
    onError: (err) => setError((err as Error).message),
  });

  const checkMutation = useMutation({
    mutationFn: () => api.post<ResultCheckResponse>('/api/matches/auto-check'),
    onSuccess: (data) => {
      setError(null);
      setMessage(
        data.matched > 0
          ? t('admin.maintenance.checkDone', {
              checked: data.checked,
              matched: data.matched,
              settled: data.settled,
            })
          : t('admin.maintenance.checkNone')
      );
      invalidateAll();
    },
    onError: (err) =>
      setError(t('admin.maintenance.checkError', { message: (err as Error).message })),
  });

  const pending = archiveMutation.isPending || checkMutation.isPending;

  return (
    <section className="card space-y-4 p-5">
      <div className="space-y-1">
        <h2 className="text-lg font-bold">{t('admin.maintenance.title')}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {t('admin.maintenance.subtitle')}
        </p>
        <p className="text-xs font-semibold uppercase tracking-wide text-brand-600 dark:text-brand-400">
          {t('admin.maintenance.cycle')}: {currentBettingDay()}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => archiveMutation.mutate()}
          disabled={pending}
        >
          {archiveMutation.isPending
            ? t('admin.maintenance.clearing')
            : t('admin.maintenance.clear')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => checkMutation.mutate()}
          disabled={pending}
        >
          {checkMutation.isPending
            ? t('admin.maintenance.checking')
            : t('admin.maintenance.check')}
        </button>
      </div>

      {message && (
        <p className="rounded-xl bg-brand-50 p-3 text-sm font-medium text-brand-700 dark:bg-brand-900/30 dark:text-brand-300">
          {message}
        </p>
      )}
      {error && (
        <p className="rounded-xl bg-rose-50 p-3 text-sm font-medium text-rose-700 dark:bg-rose-900/30 dark:text-rose-300">
          {error}
        </p>
      )}
    </section>
  );
}

export function AdminOverviewPage() {
  const { t } = useI18n();

  const statsQuery = useQuery({
    queryKey: ['stats'],
    queryFn: () => api.get<StatsResult>('/api/predictions/stats'),
  });
  const usersQuery = useQuery({
    queryKey: ['adminUsers'],
    queryFn: () => api.get<UsersResponse>('/api/users'),
  });
  const paymentsQuery = useQuery({
    queryKey: ['adminPayments', ''],
    queryFn: () => api.get<PaymentsResponse>('/api/payments'),
  });

  if (statsQuery.isLoading || usersQuery.isLoading || paymentsQuery.isLoading) {
    return (
      <div className="space-y-8">
        <QuickImportUpload />
        <div className="flex justify-center py-16">
          <Spinner className="h-8 w-8" />
        </div>
      </div>
    );
  }

  const error =
    (statsQuery.error as Error) ??
    (usersQuery.error as Error) ??
    (paymentsQuery.error as Error) ??
    null;

  if (error) {
    return (
      <div className="space-y-8">
        <QuickImportUpload />
        <ErrorState
          message={error.message ?? t('common.error')}
          onRetry={() => {
            void statsQuery.refetch();
            void usersQuery.refetch();
            void paymentsQuery.refetch();
          }}
        />
      </div>
    );
  }

  const payments = paymentsQuery.data?.payments ?? [];
  const approved = payments.filter((payment) => payment.status === 'APPROVED');
  const revenue = approved.reduce((total, payment) => total + payment.amountMMK, 0);
  const pending = payments.filter((payment) => payment.status === 'PENDING');
  const overall = statsQuery.data?.overall;

  const cards = [
    {
      label: t('admin.overview.users'),
      value: String(usersQuery.data?.users.length ?? 0),
    },
    {
      label: t('admin.overview.revenue'),
      value: `${formatMMK(revenue)} ${t('subscribe.mmk')}`,
    },
    {
      label: t('admin.overview.predictions'),
      value: String(overall?.total ?? 0),
    },
    {
      label: t('admin.overview.pendingPayments'),
      value: String(pending.length),
    },
    {
      label: t('admin.overview.winRate'),
      value: formatPercent(overall?.winRate ?? 0),
    },
    {
      label: t('admin.overview.roi'),
      value: formatPercent(overall?.roi ?? 0),
    },
  ];

  return (
    <div className="space-y-8">
      <QuickImportUpload />

      <ResultUpload />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {cards.map((card) => (
          <div key={card.label} className="card p-4">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {card.label}
            </p>
            <p className="mt-1 text-2xl font-extrabold tracking-tight">{card.value}</p>
          </div>
        ))}
      </div>

      <DailyMaintenancePanel />

      <SkippedGamesPanel />

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">{t('admin.overview.pendingPayments')}</h2>
          <Link to="/admin/payments" className="text-sm font-semibold text-brand-600 dark:text-brand-400">
            {t('admin.payments')}
          </Link>
        </div>
        {pending.length === 0 ? (
          <p className="card p-6 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('admin.payments.empty')}
          </p>
        ) : (
          <div className="card divide-y divide-slate-100 dark:divide-slate-800">
            {pending.slice(0, 5).map((payment) => (
              <div key={payment.id} className="flex items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{payment.user?.email}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {payment.plan.name} · {formatMMK(payment.amountMMK)} {t('subscribe.mmk')}
                  </p>
                </div>
                <PaymentBadge status={payment.status} />
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
