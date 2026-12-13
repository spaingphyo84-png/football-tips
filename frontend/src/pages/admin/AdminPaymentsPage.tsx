import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { api, receiptUrl } from '../../api/client';
import type { Payment, PaymentStatus } from '../../api/types';
import { PaymentBadge } from '../../components/Badge';
import { ErrorState, Spinner } from '../../components/Spinner';
import { useI18n } from '../../contexts/I18nContext';
import { formatDate, formatMMK } from '../../utils/format';

interface PaymentsResponse {
  payments: Payment[];
}

type Filter = '' | PaymentStatus;

function RejectReasonForm({
  onSubmit,
  onCancel,
  busy,
}: {
  onSubmit: (reason: string) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const { t } = useI18n();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<{ reason: string }>({ defaultValues: { reason: '' } });

  return (
    <form
      className="mt-2 flex flex-wrap items-center gap-2"
      onSubmit={handleSubmit((data) => onSubmit(data.reason))}
    >
      <input
        className="input max-w-[12rem] py-1.5 text-xs"
        placeholder={t('admin.payments.rejectPlaceholder')}
        {...register('reason', { required: true })}
      />
      <button type="submit" className="btn btn-danger px-3 py-1.5 text-xs" disabled={busy}>
        {t('admin.payments.reject')}
      </button>
      <button type="button" className="btn btn-ghost px-3 py-1.5 text-xs" onClick={onCancel}>
        {t('common.cancel')}
      </button>
      {errors.reason && <span className="field-error">{t('common.error')}</span>}
    </form>
  );
}

export function AdminPaymentsPage() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>('');
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const paymentsQuery = useQuery({
    queryKey: ['adminPayments', filter],
    queryFn: () =>
      api.get<PaymentsResponse>(`/api/payments${filter ? `?status=${filter}` : ''}`),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['adminPayments'] });
    void queryClient.invalidateQueries({ queryKey: ['myPayments'] });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
  };

  const approveMutation = useMutation({
    mutationFn: (id: string) => api.post(`/api/payments/${id}/approve`),
    onSuccess: () => {
      setMessage(t('admin.payments.approved'));
      setError(null);
      setRejectingId(null);
      invalidate();
    },
    onError: (err) => setError((err as Error).message),
  });

  const rejectMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api.post(`/api/payments/${id}/reject`, { reason }),
    onSuccess: () => {
      setMessage(t('admin.payments.rejected'));
      setError(null);
      setRejectingId(null);
      invalidate();
    },
    onError: (err) => setError((err as Error).message),
  });

  const payments = paymentsQuery.data?.payments ?? [];
  const busy = approveMutation.isPending || rejectMutation.isPending;

  const filters: { value: Filter; label: string }[] = [
    { value: '', label: t('common.all') },
    { value: 'PENDING', label: t('payment.PENDING') },
    { value: 'APPROVED', label: t('payment.APPROVED') },
    { value: 'REJECTED', label: t('payment.REJECTED') },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-lg font-bold">{t('admin.payments')}</h2>
        <div>
          <label className="label text-xs">{t('admin.payments.filter')}</label>
          <select
            className="input py-1.5 text-sm"
            value={filter}
            onChange={(event) => setFilter(event.target.value as Filter)}
          >
            {filters.map((option) => (
              <option key={option.value || 'all'} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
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

      {paymentsQuery.isLoading ? (
        <div className="flex justify-center py-10">
          <Spinner className="h-8 w-8" />
        </div>
      ) : paymentsQuery.isError ? (
        <ErrorState
          message={(paymentsQuery.error as Error)?.message ?? t('common.error')}
          onRetry={() => void paymentsQuery.refetch()}
        />
      ) : payments.length === 0 ? (
        <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          {t('admin.payments.empty')}
        </p>
      ) : (
        <div className="card overflow-x-auto md:overflow-visible">
          <table className="table-stack w-full text-sm">
            <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3 font-semibold">{t('admin.payments.user')}</th>
                <th className="px-4 py-3 font-semibold">{t('payment.plan')}</th>
                <th className="px-4 py-3 font-semibold">{t('payment.amount')}</th>
                <th className="px-4 py-3 font-semibold">{t('payment.txnRef')}</th>
                <th className="px-4 py-3 font-semibold">{t('common.status')}</th>
                <th className="px-4 py-3 font-semibold">{t('payment.receipt')}</th>
                <th className="px-4 py-3 font-semibold">{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {payments.map((payment) => {
                const url = receiptUrl(payment.id, payment.receiptPath);
                return (
                  <tr key={payment.id} className="align-top">
                    <td data-label={t('admin.payments.user')} className="px-4 py-3">
                      <p className="font-medium">{payment.user?.email ?? payment.userId}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {formatDate(payment.createdAt)}
                      </p>
                    </td>
                    <td data-label={t('payment.plan')} className="whitespace-nowrap px-4 py-3">{payment.plan.name}</td>
                    <td data-label={t('payment.amount')} className="whitespace-nowrap px-4 py-3">
                      {formatMMK(payment.amountMMK)} {t('subscribe.mmk')}
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {t(`payment.method.${payment.method}`)}
                      </p>
                    </td>
                    <td data-label={t('payment.txnRef')} className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">
                      {payment.transactionRef}
                    </td>
                    <td data-label={t('common.status')} className="whitespace-nowrap px-4 py-3">
                      <PaymentBadge status={payment.status} />
                      {payment.status === 'REJECTED' && payment.rejectionReason && (
                        <p className="mt-1 max-w-[10rem] text-xs text-rose-600 dark:text-rose-400">
                          {payment.rejectionReason}
                        </p>
                      )}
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
                    <td data-label={t('common.actions')} className="px-4 py-3">
                      {payment.status === 'PENDING' ? (
                        <>
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              className="btn btn-primary px-2.5 py-1.5 text-xs"
                              disabled={busy}
                              onClick={() => approveMutation.mutate(payment.id)}
                            >
                              {t('admin.payments.approve')}
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger px-2.5 py-1.5 text-xs"
                              disabled={busy}
                              onClick={() =>
                                setRejectingId((current) =>
                                  current === payment.id ? null : payment.id
                                )
                              }
                            >
                              {t('admin.payments.reject')}
                            </button>
                          </div>
                          {rejectingId === payment.id && (
                            <RejectReasonForm
                              busy={busy}
                              onCancel={() => setRejectingId(null)}
                              onSubmit={(reason) =>
                                rejectMutation.mutate({ id: payment.id, reason })
                              }
                            />
                          )}
                        </>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
