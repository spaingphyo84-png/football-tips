import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { Payment, StatsResult, User } from '../../api/types';
import { PaymentBadge } from '../../components/Badge';
import { ErrorState, Spinner } from '../../components/Spinner';
import { useI18n } from '../../contexts/I18nContext';
import { formatMMK, formatPercent } from '../../utils/format';

interface UsersResponse {
  users: User[];
}
interface PaymentsResponse {
  payments: Payment[];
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
      <div className="flex justify-center py-16">
        <Spinner className="h-8 w-8" />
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
      <ErrorState
        message={error.message ?? t('common.error')}
        onRetry={() => {
          void statsQuery.refetch();
          void usersQuery.refetch();
          void paymentsQuery.refetch();
        }}
      />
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
