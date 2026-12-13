import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import type { Payment, PaymentAccounts, PaymentMethod, Plan } from '../api/types';
import { CheckIcon } from '../components/icons';
import { ErrorState, Spinner } from '../components/Spinner';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../contexts/I18nContext';
import { formatBurmeseNumber, formatMMK } from '../utils/format';

interface PlansResponse {
  plans: Plan[];
}

interface PaymentAccountsResponse {
  accounts: PaymentAccounts;
}

interface PaymentForm {
  method: PaymentMethod;
  transactionRef: string;
  amount: number;
}

function planSalePrice(plan: Plan): number {
  return plan.salePrice > 0 ? plan.salePrice : plan.priceMMK;
}

function AccountRow({ provider, name, number }: { provider: string; name?: string; number?: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const hasNumber = Boolean(number && number.trim());
  const copy = async () => {
    if (!hasNumber || !number) return;
    try {
      await navigator.clipboard.writeText(number);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-950">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{provider}</p>
          <p className="mt-1 truncate text-sm font-medium text-slate-900 dark:text-slate-100">
            {name?.trim() || <span className="text-slate-400">{t('subscribe.accounts.notSet')}</span>}
          </p>
          <p className="mt-0.5 font-mono text-sm text-slate-700 dark:text-slate-200">
            {number?.trim() || <span className="font-sans text-slate-400">{t('subscribe.accounts.notSet')}</span>}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary shrink-0 px-3 py-1.5 text-xs"
          onClick={copy}
          disabled={!hasNumber}
        >
          {copied ? t('subscribe.accounts.copied') : t('subscribe.accounts.copy')}
        </button>
      </div>
    </div>
  );
}

export function SubscribePage() {
  const { t } = useI18n();
  const { user, refresh } = useAuth();
  const queryClient = useQueryClient();
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<File | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const plansQuery = useQuery({
    queryKey: ['plans'],
    queryFn: () => api.get<PlansResponse>('/api/plans'),
  });

  const accountsQuery = useQuery({
    queryKey: ['paymentAccounts'],
    queryFn: () => api.get<PaymentAccountsResponse>('/api/settings/payment-accounts'),
  });
  const accounts = accountsQuery.data?.accounts;

  const plans = plansQuery.data?.plans ?? [];
  const selectedPlan = plans.find((plan) => plan.id === selectedPlanId) ?? null;

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors },
  } = useForm<PaymentForm>({
    defaultValues: { method: 'KBZPAY', transactionRef: '', amount: 0 },
  });

  useEffect(() => {
    if (!selectedPlanId && plans.length > 0) setSelectedPlanId(plans[0].id);
  }, [plans, selectedPlanId]);

  useEffect(() => {
    if (selectedPlan) setValue('amount', planSalePrice(selectedPlan));
  }, [selectedPlan, setValue]);

  const mutation = useMutation({
    mutationFn: async (data: PaymentForm) => {
      if (!selectedPlanId) throw new Error(t('subscribe.selectFirst'));
      if (!receipt) {
        setReceiptError(t('subscribe.receipt'));
        throw new Error(t('subscribe.receipt'));
      }
      const form = new FormData();
      form.append('planId', selectedPlanId);
      form.append('method', data.method);
      form.append('transactionRef', data.transactionRef);
      form.append('amountMMK', String(data.amount));
      form.append('receipt', receipt);
      return api.postForm<{ payment: Payment }>('/api/payments', form);
    },
    onSuccess: () => {
      setSuccess(true);
      setReceipt(null);
      void queryClient.invalidateQueries({ queryKey: ['myPayments'] });
      void refresh();
    },
  });

  const onSubmit = handleSubmit((data) => {
    setReceiptError(null);
    mutation.mutate(data);
  });

  if (success) {
    return (
      <div className="container-page flex justify-center">
        <div className="card w-full max-w-lg p-8 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand-100 text-brand-600 dark:bg-brand-900/40 dark:text-brand-300">
            <CheckIcon className="h-7 w-7" />
          </div>
          <h1 className="mt-4 text-xl font-bold">{t('subscribe.success')}</h1>
          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <Link to="/account" className="btn btn-primary">
              {t('subscribe.viewStatus')}
            </Link>
            <Link to="/" className="btn btn-secondary">
              {t('nav.home')}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="container-page space-y-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          {t('subscribe.title')}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t('subscribe.subtitle')}</p>
      </header>

      {user?.vipActive && user.vipExpiresAt && (
        <div className="card flex flex-col gap-1 border-brand-200 bg-brand-50 p-4 dark:border-brand-800 dark:bg-brand-900/20 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-semibold text-brand-700 dark:text-brand-300">
              {t('subscribe.vipActive')}
            </p>
            <p className="text-sm text-brand-700/80 dark:text-brand-300/80">
              {t('subscribe.vipUntil')}: {new Date(user.vipExpiresAt).toLocaleDateString()}
            </p>
          </div>
          <span className="badge bg-brand-600 text-white">{t('account.vipActiveBadge')}</span>
        </div>
      )}

      {plansQuery.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : plansQuery.isError ? (
        <ErrorState
          message={(plansQuery.error as Error)?.message ?? t('common.error')}
          onRetry={() => void plansQuery.refetch()}
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {plans.map((plan) => {
            const isSelected = plan.id === selectedPlanId;
            const salePrice = planSalePrice(plan);
            const hasDiscount = plan.originalPrice > salePrice;
            const perDayPrice = Math.round(salePrice / Math.max(1, plan.durationDays));
            return (
              <button
                key={plan.id}
                type="button"
                onClick={() => setSelectedPlanId(plan.id)}
                className={`card p-5 text-left transition ${
                  isSelected
                    ? 'ring-2 ring-brand-500'
                    : 'hover:-translate-y-0.5 hover:border-brand-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    {plan.name}
                  </p>
                  <div className="flex flex-col items-end gap-1">
                    {hasDiscount && (
                      <span className="badge bg-gradient-to-r from-rose-500 to-orange-400 text-white shadow-sm">
                        {t('subscribe.discountBadge')}
                      </span>
                    )}
                    {plan.durationDays === 7 && (
                      <span className="badge bg-amber-100 text-amber-800 ring-1 ring-amber-300 dark:bg-amber-900/40 dark:text-amber-200 dark:ring-amber-700">
                        {t('subscribe.bestValue')}
                      </span>
                    )}
                    {isSelected && (
                      <span className="badge bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300">
                        {t('subscribe.selected')}
                      </span>
                    )}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-end gap-x-2 gap-y-1">
                  {hasDiscount && (
                    <span className="text-lg font-bold text-slate-400 line-through decoration-rose-400 decoration-2 dark:text-slate-500">
                      {formatMMK(plan.originalPrice)}
                      <span className="ml-1 text-xs font-medium">{t('subscribe.mmk')}</span>
                    </span>
                  )}
                  <p className="text-3xl font-extrabold tracking-tight text-emerald-600 dark:text-emerald-400">
                    {formatMMK(salePrice)}
                    <span className="ml-1 text-sm font-medium text-slate-500 dark:text-slate-400">
                      {t('subscribe.mmk')}
                    </span>
                  </p>
                </div>
                <p className="mt-1 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                  {t('subscribe.perDayNote', { price: formatBurmeseNumber(perDayPrice) })}
                </p>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  {plan.durationDays}{' '}
                  {plan.durationDays === 1 ? t('subscribe.day') : t('subscribe.days')}
                </p>
              </button>
            );
          })}
        </div>
      )}

      <form className="card w-full max-w-2xl space-y-4 p-4 sm:p-6" onSubmit={onSubmit}>
        <h2 className="text-lg font-bold">{t('subscribe.choosePlan')}</h2>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/40">
          <p className="text-sm font-semibold">{t('subscribe.accounts.title')}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t('subscribe.accounts.subtitle')}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <AccountRow provider="KBZPay" name={accounts?.kpayName} number={accounts?.kpayNumber} />
            <AccountRow provider="WavePay" name={accounts?.wavepayName} number={accounts?.wavepayNumber} />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="method">
              {t('subscribe.method')}
            </label>
            <select id="method" className="input" {...register('method', { required: true })}>
              <option value="KBZPAY">{t('payment.method.KBZPAY')}</option>
              <option value="WAVEPAY">{t('payment.method.WAVEPAY')}</option>
            </select>
          </div>

          <div>
            <label className="label" htmlFor="amount">
              {t('subscribe.amount')}
            </label>
            <input
              id="amount"
              type="number"
              min={1}
              readOnly
              className="input bg-slate-100 dark:bg-slate-900"
              {...register('amount', { required: true, valueAsNumber: true, min: 1 })}
            />
            {errors.amount && <p className="field-error">{t('common.error')}</p>}
          </div>
        </div>

        <div>
          <label className="label" htmlFor="transactionRef">
            {t('subscribe.txnRef')}
          </label>
          <input
            id="transactionRef"
            className="input"
            placeholder={t('subscribe.txnRefPlaceholder')}
            {...register('transactionRef', { required: true })}
          />
          {errors.transactionRef && <p className="field-error">{t('auth.email')}</p>}
        </div>

        <div>
          <label className="label" htmlFor="receipt">
            {t('subscribe.receipt')}
          </label>
          <input
            id="receipt"
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(event) => setReceipt(event.target.files?.[0] ?? null)}
          />
          <label
            htmlFor="receipt"
            className="btn btn-secondary min-h-[44px] w-full cursor-pointer overflow-hidden truncate"
          >
            <span className="truncate">{receipt ? receipt.name : t('subscribe.receipt')}</span>
          </label>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {t('subscribe.receiptHint')}
          </p>
          {receiptError && <p className="field-error">{receiptError}</p>}
        </div>

        {mutation.isError && (
          <p className="field-error">{(mutation.error as Error).message}</p>
        )}

        <button type="submit" className="btn btn-primary min-h-[44px] w-full" disabled={mutation.isPending}>
          {mutation.isPending ? t('common.loading') : t('subscribe.submit')}
        </button>
      </form>
    </div>
  );
}
