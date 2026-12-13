import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { api, receiptUrl } from '../api/client';
import type { Payment } from '../api/types';
import { PaymentBadge, RoleBadge } from '../components/Badge';
import { ErrorState, Spinner } from '../components/Spinner';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../contexts/I18nContext';
import { formatDate, formatMMK } from '../utils/format';

interface MyPaymentsResponse {
  payments: Payment[];
}

export function AccountPage() {
  const { t } = useI18n();
  const { user, refresh } = useAuth();

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const paymentsQuery = useQuery({
    queryKey: ['myPayments'],
    queryFn: () => api.get<MyPaymentsResponse>('/api/payments/mine'),
  });

  const payments = paymentsQuery.data?.payments ?? [];

  return (
    <div className="container-page space-y-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          {t('account.title')}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{user?.email}</p>
      </header>

      <section className="grid gap-4 sm:grid-cols-2">
        <div className="card space-y-3 p-5">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {t('account.role')}
            </p>
            {user && <RoleBadge role={user.role} />}
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300">{user?.email}</p>
        </div>

        <div className="card space-y-3 p-5">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {t('account.subscription')}
          </p>
          {user?.vipActive && user.vipExpiresAt ? (
            <div className="space-y-2">
              <span className="badge bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300">
                {t('account.vipActiveBadge')}
              </span>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {t('account.expires')}: {formatDate(user.vipExpiresAt)}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {t('account.noSubscription')}
              </p>
              <Link to="/subscribe" className="btn btn-primary min-h-[44px] w-full sm:w-auto">
                {t('account.becomeVip')}
              </Link>
            </div>
          )}
          {user?.vipActive && (
            <Link to="/subscribe" className="btn btn-secondary min-h-[44px] w-full sm:w-auto">
              {t('account.renewVip')}
            </Link>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-bold tracking-tight">{t('account.payments')}</h2>

        {paymentsQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : paymentsQuery.isError ? (
          <ErrorState
            message={(paymentsQuery.error as Error)?.message ?? t('common.error')}
            onRetry={() => void paymentsQuery.refetch()}
          />
        ) : payments.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('account.noPayments')}
          </p>
        ) : (
          <div className="card overflow-x-auto md:overflow-visible">
            <table className="table-stack w-full text-sm">
              <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-semibold">{t('payment.plan')}</th>
                  <th className="px-4 py-3 font-semibold">{t('payment.amount')}</th>
                  <th className="px-4 py-3 font-semibold">{t('payment.txnRef')}</th>
                  <th className="px-4 py-3 font-semibold">{t('common.status')}</th>
                  <th className="px-4 py-3 font-semibold">{t('payment.date')}</th>
                  <th className="px-4 py-3 font-semibold">{t('payment.receipt')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {payments.map((payment) => {
                  const url = receiptUrl(payment.id, payment.receiptPath);
                  return (
                    <tr key={payment.id}>
                      <td data-label={t('payment.plan')} className="whitespace-nowrap px-4 py-3 font-medium">
                        {payment.plan.name}
                      </td>
                      <td data-label={t('payment.amount')} className="whitespace-nowrap px-4 py-3">
                        {formatMMK(payment.amountMMK)} {t('subscribe.mmk')}
                      </td>
                      <td data-label={t('payment.txnRef')} className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">
                        {payment.transactionRef}
                      </td>
                      <td data-label={t('common.status')} className="whitespace-nowrap px-4 py-3">
                        <PaymentBadge status={payment.status} />
                        {payment.status === 'REJECTED' && payment.rejectionReason && (
                          <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                            {payment.rejectionReason}
                          </p>
                        )}
                      </td>
                      <td data-label={t('payment.date')} className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">
                        {formatDate(payment.createdAt)}
                      </td>
                      <td data-label={t('payment.receipt')} className="whitespace-nowrap px-4 py-3">
                        {url ? (
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium text-brand-600 dark:text-brand-400"
                          >
                            {t('payment.viewReceipt')}
                          </a>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
