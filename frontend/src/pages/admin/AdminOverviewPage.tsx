import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { Payment, PaymentAccounts, Plan, StatsResult, User } from '../../api/types';
import { PaymentBadge } from '../../components/Badge';
import { ErrorState, Spinner } from '../../components/Spinner';
import { useI18n } from '../../contexts/I18nContext';
import { formatMMK, formatPercent, formatDateTimeLocal } from '../../utils/format';
import { currentFootballDayWindowLabel } from '../../utils/footballDay';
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
  cycleEnd?: string;
  bettingDay: string;
  footballDayWindow?: string;
}
interface ResultCheckResponse {
  provider?: string;
  providers?: string[];
  usedFallback?: boolean;
  checked: number;
  matched: number;
  settled: number;
  unmatched: number;
  notes?: string;
}
interface ClearPendingResponse {
  deletedMatches?: number;
  deletedPredictions?: number;
}
interface ResetOcrResponse {
  summary?: { resetPredictions: number; resetMatches: number; cycleStart: string; notes?: string };
}
interface Pre2027CleanupResponse {
  summary?: {
    cutoff?: string;
    scope?: 'pre_2027' | 'all_settled';
    dryRun?: boolean;
    matchedPredictions?: number;
    deletedPredictions?: number;
    deletedMatches?: number;
    notes?: string;
  };
}
interface TelegramBroadcastResponse {
  sent?: boolean;
  skipped?: boolean;
  reason?: string;
  channelId?: string | null;
  error?: string | null;
  configured?: boolean;
}
interface SlateResponse {
  summary?: {
    fetched: number;
    alreadyPublished: number;
    analysed: number;
    published: number;
    skipped: number;
    vip: number;
    free: number;
  };
  message?: string;
  fetchedCount?: number;
  filteredCount?: number;
  publishedCount?: number;
  diagnostics?: string[];
  count?: number;
  skippedCount?: number;
  locked?: boolean;
}
interface AutoSyncLastResult {
  fetched: number;
  analysed: number;
  published: number;
  skipped: number;
  vip: number;
  free: number;
  fetchedCount?: number;
  filteredCount?: number;
  publishedCount?: number;
  diagnostics?: string[];
}
interface SystemHealthResponse {
  status: string;
  db: { matches: number; predictions: number; payments: number; users: number };
  storageBytesApprox: number;
  autoSync: {
    running: boolean;
    inFlight: boolean;
    lastRunAt: string | null;
    lastError: string | null;
    lastResult?: AutoSyncLastResult | null;
  };
  dbMaintenance: { lastRunAt: string | null };
  checkedAt?: string;
}

interface PaymentAccountsResponse { accounts: PaymentAccounts }
interface PlansResponse { plans: Plan[] }

type PlanPriceDraft = { originalPrice: string; salePrice: string };

function PlanPricingPanel() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, PlanPriceDraft>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['plans'],
    queryFn: () => api.get<PlansResponse>('/api/plans'),
  });

  useEffect(() => {
    if (!query.data?.plans) return;
    setDrafts(
      Object.fromEntries(
        query.data.plans.map((plan) => [
          plan.id,
          {
            originalPrice: String(plan.originalPrice),
            salePrice: String(plan.salePrice),
          },
        ])
      )
    );
  }, [query.data?.plans]);

  const saveMutation = useMutation({
    mutationFn: ({ id, draft }: { id: string; draft: PlanPriceDraft }) =>
      api.put<{ plan: Plan }>(`/api/plans/${id}`, {
        originalPrice: Number(draft.originalPrice),
        salePrice: Number(draft.salePrice),
      }),
    onSuccess: () => {
      setError(null);
      setMessage(t('admin.pricing.saved'));
      void queryClient.invalidateQueries({ queryKey: ['plans'] });
    },
    onError: (err) => {
      setMessage(null);
      setError((err as Error).message);
    },
  });

  const updateDraft = (id: string, key: keyof PlanPriceDraft, value: string) =>
    setDrafts((current) => ({
      ...current,
      [id]: {
        originalPrice: current[id]?.originalPrice ?? '',
        salePrice: current[id]?.salePrice ?? '',
        [key]: value,
      },
    }));

  return (
    <section className="card space-y-4 p-5">
      <div className="space-y-1">
        <h2 className="text-lg font-bold">{t('admin.pricing.title')}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t('admin.pricing.subtitle')}</p>
      </div>

      {query.isLoading ? (
        <div className="flex justify-center py-6"><Spinner className="h-6 w-6" /></div>
      ) : query.isError ? (
        <ErrorState
          message={(query.error as Error).message ?? t('common.error')}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          {(query.data?.plans ?? []).map((plan) => {
            const draft = drafts[plan.id] ?? {
              originalPrice: String(plan.originalPrice),
              salePrice: String(plan.salePrice),
            };
            return (
              <div key={plan.id} className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
                <div>
                  <p className="font-bold">{plan.name}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {plan.durationDays}{' '}
                    {plan.durationDays === 1 ? t('subscribe.day') : t('subscribe.days')}
                  </p>
                </div>
                <div>
                  <label className="label text-xs">{t('admin.pricing.originalPrice')}</label>
                  <input
                    type="number"
                    min={1}
                    className="input"
                    value={draft.originalPrice}
                    onChange={(event) => updateDraft(plan.id, 'originalPrice', event.target.value)}
                  />
                </div>
                <div>
                  <label className="label text-xs">{t('admin.pricing.salePrice')}</label>
                  <input
                    type="number"
                    min={1}
                    className="input"
                    value={draft.salePrice}
                    onChange={(event) => updateDraft(plan.id, 'salePrice', event.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-primary w-full"
                  disabled={saveMutation.isPending}
                  onClick={() => saveMutation.mutate({ id: plan.id, draft })}
                >
                  {saveMutation.isPending ? t('common.loading') : t('admin.pricing.save')}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {message && <p className="text-sm font-medium text-brand-700 dark:text-brand-300">{message}</p>}
      {error && <p className="text-sm font-medium text-rose-600 dark:text-rose-300">{error}</p>}
    </section>
  );
}

function PaymentAccountsPanel() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<PaymentAccounts>({
    kpayNumber: '', kpayName: '', wavepayNumber: '', wavepayName: '',
  });
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['paymentAccounts'],
    queryFn: () => api.get<PaymentAccountsResponse>('/api/settings/payment-accounts'),
  });

  useEffect(() => {
    if (query.data?.accounts) setForm(query.data.accounts);
  }, [query.data]);

  const saveMutation = useMutation({
    mutationFn: (payload: PaymentAccounts) =>
      api.put<PaymentAccountsResponse>('/api/settings/payment-accounts', payload),
    onSuccess: (data) => {
      setForm(data.accounts);
      setError(null);
      setMessage(t('admin.paymentAccounts.saved'));
      void queryClient.invalidateQueries({ queryKey: ['paymentAccounts'] });
    },
    onError: (err) => { setMessage(null); setError((err as Error).message); },
  });

  const onChange = (key: keyof PaymentAccounts) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <section className="card space-y-4 p-5">
      <div className="space-y-1">
        <h2 className="text-lg font-bold">{t('admin.paymentAccounts.title')}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t('admin.paymentAccounts.subtitle')}</p>
      </div>

      {query.isLoading ? (
        <div className="flex justify-center py-6"><Spinner className="h-6 w-6" /></div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
            <p className="text-sm font-semibold text-blue-700 dark:text-blue-300">KBZPay</p>
            <div>
              <label className="label text-xs">{t('admin.paymentAccounts.phone')}</label>
              <input className="input" value={form.kpayNumber} onChange={onChange('kpayNumber')} placeholder="09xxxxxxxxx" />
            </div>
            <div>
              <label className="label text-xs">{t('admin.paymentAccounts.name')}</label>
              <input className="input" value={form.kpayName} onChange={onChange('kpayName')} placeholder="Account name" />
            </div>
          </div>
          <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
            <p className="text-sm font-semibold text-amber-600 dark:text-amber-300">WavePay</p>
            <div>
              <label className="label text-xs">{t('admin.paymentAccounts.phone')}</label>
              <input className="input" value={form.wavepayNumber} onChange={onChange('wavepayNumber')} placeholder="09xxxxxxxxx" />
            </div>
            <div>
              <label className="label text-xs">{t('admin.paymentAccounts.name')}</label>
              <input className="input" value={form.wavepayName} onChange={onChange('wavepayName')} placeholder="Account name" />
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center gap-3">
        <button type="button" className="btn btn-primary" onClick={() => saveMutation.mutate(form)} disabled={saveMutation.isPending || query.isLoading}>
          {saveMutation.isPending ? t('common.loading') : t('admin.paymentAccounts.save')}
        </button>
        {message && <span className="text-sm font-medium text-brand-700 dark:text-brand-300">{message}</span>}
        {error && <span className="text-sm font-medium text-rose-600 dark:text-rose-300">{error}</span>}
      </div>
    </section>
  );
}

function SystemHealthPanel() {
  const { t } = useI18n();
  const queryClient = useQueryClient();

  const healthQuery = useQuery({
    queryKey: ['systemHealth'],
    queryFn: () => api.get<SystemHealthResponse>('/api/admin/system-health'),
    refetchInterval: 5 * 60 * 1000,
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['systemHealth'] });

  const health = healthQuery.data;
  const inFlight = health?.autoSync?.inFlight ?? false;
  const db = health?.db;

  const Stat = ({ label, value }: { label: string; value: string | number }) => (
    <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {label}
      </p>
      <p className="mt-1 text-lg font-extrabold tracking-tight">{value}</p>
    </div>
  );

  return (
    <section className="card space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-bold">{t('admin.health.title')}</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">{t('admin.health.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`badge ${
              inFlight
                ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
            }`}
          >
            <span
              className={`mr-1.5 inline-block h-2 w-2 rounded-full ${
                inFlight ? 'animate-pulse bg-amber-500' : 'bg-emerald-500'
              }`}
            />
            {inFlight ? t('admin.health.inFlight') : t('admin.health.live')}
          </span>
          <button type="button" className="btn btn-secondary !px-2 !py-1 text-xs" onClick={refresh}>
            ↻
          </button>
        </div>
      </div>

      {healthQuery.isError || !db ? (
        <p className="text-sm text-rose-600 dark:text-rose-300">
          {(healthQuery.error as Error)?.message ?? 'Unavailable'}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label={t('admin.health.matches')} value={db.matches} />
            <Stat label={t('admin.health.predictions')} value={db.predictions} />
            <Stat label={t('admin.health.payments')} value={db.payments} />
            <Stat label={t('admin.health.users')} value={db.users} />
          </div>
          <div className="grid gap-2 text-sm sm:grid-cols-2">
            <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {t('admin.health.lastSync')}
              </p>
              <p className="mt-1 font-medium">
                {health.autoSync?.lastRunAt
                  ? formatDateTimeLocal(health.autoSync.lastRunAt)
                  : t('admin.health.never')}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {t('admin.health.lastCleanup')}
              </p>
              <p className="mt-1 font-medium">
                {health.dbMaintenance?.lastRunAt
                  ? formatDateTimeLocal(health.dbMaintenance.lastRunAt)
                  : t('admin.health.never')}
              </p>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function formatAutoSyncResult(result: AutoSyncLastResult): string {
  const fetched = result.fetchedCount ?? result.fetched;
  const filtered = result.filteredCount ?? 0;
  const published = result.publishedCount ?? result.published;
  const reason = result.diagnostics?.slice(0, 2).join(' ') ?? '';
  return (
    `Fetched ${fetched} fixture(s); filtered ${filtered}; analysed ${result.analysed}; ` +
    `published ${published} (${result.vip} VIP / ${result.free} FREE); skipped ${result.skipped}.` +
    (reason ? ` ${reason}` : '')
  );
}

function DailyMaintenancePanel() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    if (!syncing) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const health = await api.get<SystemHealthResponse>('/api/admin/system-health');
        if (cancelled) return;
        const sync = health.autoSync;
        if (sync?.running) {
          setMessage('Syncing matches in background...');
          return;
        }
        setSyncing(false);
        void queryClient.invalidateQueries({ queryKey: ['predictions'] });
        void queryClient.invalidateQueries({ queryKey: ['teasers'] });
        void queryClient.invalidateQueries({ queryKey: ['adminPredictions'] });
        void queryClient.invalidateQueries({ queryKey: ['adminMatches'] });
        void queryClient.invalidateQueries({ queryKey: ['stats'] });
        void queryClient.invalidateQueries({ queryKey: ['history'] });
        void queryClient.invalidateQueries({ queryKey: ['systemHealth'] });
        if (sync?.lastError) {
          setError(`Auto-sync failed: ${sync.lastError}`);
          setMessage(null);
        } else if (sync?.lastResult) {
          setError(null);
          setMessage(formatAutoSyncResult(sync.lastResult));
        } else {
          setError(null);
          setMessage('Auto-sync finished.');
        }
      } catch (err) {
        if (!cancelled) {
          setSyncing(false);
          setError((err as Error).message);
        }
      }
    };
    const timer = window.setInterval(() => void poll(), 3000);
    void poll();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [syncing, queryClient]);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['predictions'] });
    void queryClient.invalidateQueries({ queryKey: ['teasers'] });
    void queryClient.invalidateQueries({ queryKey: ['adminPredictions'] });
    void queryClient.invalidateQueries({ queryKey: ['adminMatches'] });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
    void queryClient.invalidateQueries({ queryKey: ['history'] });
    void queryClient.invalidateQueries({ queryKey: ['systemHealth'] });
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
    mutationFn: () => api.post<ResultCheckResponse>('/api/matches/auto-sync'),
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

  const slateMutation = useMutation({
    mutationFn: () => api.post<SlateResponse>('/api/predictions/auto-sync'),
    onSuccess: () => {
      setError(null);
      setMessage('Syncing matches in background...');
      setSyncing(true);
      void queryClient.invalidateQueries({ queryKey: ['systemHealth'] });
    },
    onError: (err) =>
      setError(t('admin.maintenance.slateError', { message: (err as Error).message })),
  });

  const broadcastTelegramMutation = useMutation({
    mutationFn: () =>
      api.post<TelegramBroadcastResponse>('/api/predictions/broadcast-telegram', { force: true }),
    onSuccess: (data) => {
      const channel = data.channelId?.trim() || 'Telegram';
      if (data.sent) {
        const text = t('admin.maintenance.broadcastTelegramSent', { channel });
        setError(null);
        setMessage(text);
        window.alert(text);
        return;
      }
      const detail =
        data.error ||
        data.reason ||
        (data.configured === false
          ? 'TELEGRAM_BOT_TOKEN or TELEGRAM_CHANNEL_ID is not configured on the server.'
          : 'Telegram API did not confirm delivery.');
      const text = t('admin.maintenance.broadcastTelegramFailed', {
        channel,
        message: detail,
      });
      setMessage(null);
      setError(text);
      window.alert(text);
    },
    onError: (err) => {
      const detail = (err as Error).message || 'Request failed';
      const text = t('admin.maintenance.broadcastTelegramFailed', {
        channel: 'Telegram',
        message: detail,
      });
      setMessage(null);
      setError(text);
      window.alert(text);
    },
  });

  const clearPendingMutation = useMutation({
    mutationFn: () => api.post<ClearPendingResponse>('/api/matches/clear-pending'),
    onSuccess: (data) => {
      setError(null);
      setMessage(
        (data.deletedMatches ?? 0) > 0
          ? t('admin.maintenance.clearPendingDone', {
              matches: data.deletedMatches ?? 0,
              predictions: data.deletedPredictions ?? 0,
            })
          : t('admin.maintenance.clearPendingNone')
      );
      invalidateAll();
    },
    onError: (err) => setError((err as Error).message),
  });

  const resetOcrMutation = useMutation({
    mutationFn: () => api.post<ResetOcrResponse>('/api/predictions/reset-legacy-ocr'),
    onSuccess: (data) => {
      setError(null);
      const s = data.summary;
      setMessage(
        t('admin.maintenance.resetOcrDone', {
          predictions: s?.resetPredictions ?? 0,
          matches: s?.resetMatches ?? 0,
        })
      );
      invalidateAll();
    },
    onError: (err) => setError((err as Error).message),
  });

  const handleResetOcr = () => {
    const ok = window.confirm(t('admin.maintenance.resetOcrConfirm'));
    if (ok) resetOcrMutation.mutate();
  };

  const purgePre2027Mutation = useMutation({
    mutationFn: () =>
      api.post<Pre2027CleanupResponse>('/api/predictions/cleanup-pre-2027', { dryRun: false }),
    onSuccess: (data) => {
      setError(null);
      const deleted = data.summary?.deletedPredictions ?? 0;
      if (deleted > 0) {
        setMessage(
          t('admin.maintenance.purgePre2027Done', {
            predictions: deleted,
            matches: data.summary?.deletedMatches ?? 0,
          })
        );
      } else {
        setMessage(t('admin.maintenance.purgePre2027None'));
      }
      invalidateAll();
    },
    onError: (err) =>
      setError(t('admin.maintenance.purgePre2027Error', { message: (err as Error).message })),
  });

  const handlePurgePre2027 = () => {
    const ok = window.confirm(t('admin.maintenance.purgePre2027Confirm'));
    if (ok) purgePre2027Mutation.mutate();
  };

  const pending =
    archiveMutation.isPending ||
    checkMutation.isPending ||
    slateMutation.isPending ||
    broadcastTelegramMutation.isPending ||
    clearPendingMutation.isPending ||
    resetOcrMutation.isPending ||
    purgePre2027Mutation.isPending;

  return (
    <section className="card space-y-4 p-5">
      <div className="space-y-1">
        <h2 className="text-lg font-bold">{t('admin.maintenance.title')}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {t('admin.maintenance.subtitle')}
        </p>
        <p className="text-xs font-semibold uppercase tracking-wide text-brand-600 dark:text-brand-400">
          {t('admin.maintenance.cycle')}: {currentFootballDayWindowLabel()}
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
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => slateMutation.mutate()}
          disabled={pending}
        >
          {slateMutation.isPending
            ? t('admin.maintenance.slating')
            : t('admin.maintenance.slate')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => broadcastTelegramMutation.mutate()}
          disabled={pending}
          data-testid="broadcast-telegram-now"
        >
          {broadcastTelegramMutation.isPending
            ? t('admin.maintenance.broadcastTelegramSending')
            : t('admin.maintenance.broadcastTelegram')}
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-ghost border border-rose-200 text-rose-600 dark:border-rose-800/60 dark:text-rose-300"
          onClick={() => clearPendingMutation.mutate()}
          disabled={pending}
        >
          {clearPendingMutation.isPending
            ? t('admin.maintenance.clearingPending')
            : t('admin.maintenance.clearPending')}
        </button>
        <button
          type="button"
          className="btn btn-ghost border border-amber-200 text-amber-700 dark:border-amber-800/60 dark:text-amber-300"
          onClick={handleResetOcr}
          disabled={pending}
        >
          {resetOcrMutation.isPending
            ? t('admin.maintenance.resettingOcr')
            : t('admin.maintenance.resetOcr')}
        </button>
        <button
          type="button"
          className="btn btn-ghost border border-rose-200 text-rose-700 dark:border-rose-800/60 dark:text-rose-300"
          onClick={handlePurgePre2027}
          disabled={pending}
        >
          {purgePre2027Mutation.isPending
            ? t('admin.maintenance.purgingPre2027')
            : t('admin.maintenance.purgePre2027')}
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

      <SystemHealthPanel />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {cards.map((card) => (
          <div key={card.label} className="card p-4">
            <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400 sm:text-xs">
              {card.label}
            </p>
            <p className="mt-1 text-xl font-extrabold tracking-tight sm:text-2xl">{card.value}</p>
          </div>
        ))}
      </div>

      <DailyMaintenancePanel />

      <PlanPricingPanel />

      <PaymentAccountsPanel />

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
