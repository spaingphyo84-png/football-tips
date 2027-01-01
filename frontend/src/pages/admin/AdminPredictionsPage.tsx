import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { api } from '../../api/client';
import type { AiDraft, Prediction, TipType } from '../../api/types';
import { ResultBadge } from '../../components/Badge';
import { SparklesIcon } from '../../components/icons';
import { ErrorState, Spinner } from '../../components/Spinner';
import { useI18n } from '../../contexts/I18nContext';
import { formatDate, formatDateTimeLocal } from '../../utils/format';
import { normalizeMyanmarOddsRaw } from '../../utils/myanmarOdds';

const TIP_TYPES: TipType[] = [
  'HOME_WIN',
  'DRAW',
  'AWAY_WIN',
  'OVER',
  'UNDER',
  'BTTS_YES',
  'BTTS_NO',
  'ASIAN_HANDICAP',
  'DOUBLE_CHANCE',
];

interface FormValues {
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  tipType: TipType;
  tip: string;
  confidence: number;
  analysis: string;
  predictedScore: string;
  recommendedPick: string;
  isFree: boolean;
  bodyOddsRaw: string;
  bodySelection: '' | 'HOME' | 'AWAY';
  goalTotalRaw: string;
  goalTotalSide: '' | 'OVER' | 'UNDER';
  homeStats: string;
  awayStats: string;
}

function emptyValues(): FormValues {
  return {
    league: '',
    homeTeam: '',
    awayTeam: '',
    kickoff: formatDateTimeLocal(new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()),
    tipType: 'HOME_WIN',
    tip: '',
    confidence: 70,
    analysis: '',
    predictedScore: '',
    recommendedPick: '',
    isFree: false,
    bodyOddsRaw: '',
    bodySelection: '',
    goalTotalRaw: '',
    goalTotalSide: '',
    homeStats: '',
    awayStats: '',
  };
}

interface PredictionsResponse {
  predictions: Prediction[];
}

export function AdminPredictionsPage() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    getValues,
    formState: { errors },
  } = useForm<FormValues>({ defaultValues: emptyValues() });

  const listQuery = useQuery({
    queryKey: ['adminPredictions'],
    queryFn: () => api.get<PredictionsResponse>('/api/predictions?includeArchived=true'),
  });

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['predictions'] });
    void queryClient.invalidateQueries({ queryKey: ['teasers'] });
    void queryClient.invalidateQueries({ queryKey: ['adminPredictions'] });
    void queryClient.invalidateQueries({ queryKey: ['adminMatches'] });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
    void queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const saveMutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const predictionPayload = {
        tipType: values.tipType,
        tip: values.tip,
        confidence: Number(values.confidence),
        analysis: values.analysis,
        predictedScore: values.predictedScore,
        recommendedPick: values.recommendedPick,
        isFree: values.isFree,
        bodyOddsRaw: values.bodyOddsRaw,
        bodySelection: values.bodySelection,
        goalTotalRaw: values.goalTotalRaw,
        goalTotalSide: values.goalTotalSide,
      };

      if (editingId) {
        return api.patch<{ prediction: Prediction }>(
          `/api/predictions/${editingId}`,
          predictionPayload
        );
      }

      return api.post<{ prediction: Prediction }>('/api/predictions', {
        ...predictionPayload,
        league: values.league,
        homeTeam: values.homeTeam,
        awayTeam: values.awayTeam,
        kickoff: new Date(values.kickoff).toISOString(),
      });
    },
    onSuccess: () => {
      setMessage(t('admin.predictions.saved'));
      setError(null);
      setEditingId(null);
      reset(emptyValues());
      invalidateAll();
    },
    onError: (err) => setError((err as Error).message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.del<void>(`/api/predictions/${id}`),
    onSuccess: () => {
      setMessage(t('admin.predictions.deleted'));
      setError(null);
      setEditingId(null);
      reset(emptyValues());
      invalidateAll();
    },
    onError: (err) => setError((err as Error).message),
  });

  const aiMutation = useMutation({
    mutationFn: async () => {
      const values = getValues();
      if (!values.league.trim() || !values.homeTeam.trim() || !values.awayTeam.trim()) {
        throw new Error(t('admin.predictions.matchInfo'));
      }
      const bodyOddsRaw = normalizeMyanmarOddsRaw(values.bodyOddsRaw);
      if (values.bodyOddsRaw.trim() && !bodyOddsRaw) {
        throw new Error(t('admin.predictions.invalidBodyOdds'));
      }
      const goalTotalRaw = normalizeMyanmarOddsRaw(values.goalTotalRaw);
      if (values.goalTotalRaw.trim() && !goalTotalRaw) {
        throw new Error(t('admin.predictions.invalidGoalOdds'));
      }
      return api.post<{ draft: AiDraft }>('/api/predictions/ai-draft', {
        league: values.league,
        homeTeam: values.homeTeam,
        awayTeam: values.awayTeam,
        kickoff: values.kickoff ? new Date(values.kickoff).toISOString() : undefined,
        bodyOddsRaw: bodyOddsRaw || undefined,
        bodySelection: values.bodySelection || undefined,
        goalTotalRaw: goalTotalRaw || undefined,
        goalTotalSide: values.goalTotalSide || undefined,
        homeStats: values.homeStats || undefined,
        awayStats: values.awayStats || undefined,
      });
    },
    onSuccess: ({ draft }) => {
      setValue('tipType', draft.tipType);
      setValue('tip', draft.tip);
      setValue('confidence', draft.confidence);
      setValue('analysis', draft.analysis);
      setValue('predictedScore', draft.predictedScore);
      setValue('recommendedPick', draft.recommendedPick);
      setMessage(t('admin.predictions.aiDone'));
      setError(null);
    },
    onError: (err) => setError((err as Error).message),
  });

  const startEdit = (prediction: Prediction) => {
    setEditingId(prediction.id);
    setMessage(null);
    setError(null);
    reset({
      league: prediction.match.league,
      homeTeam: prediction.match.homeTeam,
      awayTeam: prediction.match.awayTeam,
      kickoff: formatDateTimeLocal(prediction.match.kickoff),
      tipType: prediction.tipType,
      tip: prediction.tip ?? '',
      confidence: prediction.confidence ?? 70,
      analysis: prediction.analysis ?? '',
      predictedScore: prediction.predictedScore ?? '',
      recommendedPick: prediction.recommendedPick ?? '',
      isFree: prediction.isFree,
      bodyOddsRaw: prediction.bodyOddsRaw ?? '',
      bodySelection: (prediction.bodySelection ?? '') as '' | 'HOME' | 'AWAY',
      goalTotalRaw: prediction.goalTotalRaw ?? '',
      goalTotalSide: (prediction.goalTotalSide ?? '') as '' | 'OVER' | 'UNDER',
      homeStats: '',
      awayStats: '',
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setMessage(null);
    setError(null);
    reset(emptyValues());
  };

  const handleDelete = (id: string) => {
    if (window.confirm(t('admin.predictions.confirmDelete'))) {
      deleteMutation.mutate(id);
    }
  };

  const onSubmit = handleSubmit((values) => {
    const bodyOddsRaw = normalizeMyanmarOddsRaw(values.bodyOddsRaw);
    if (values.bodyOddsRaw.trim() && !bodyOddsRaw) {
      setError(t('admin.predictions.invalidBodyOdds'));
      return;
    }
    const goalTotalRaw = normalizeMyanmarOddsRaw(values.goalTotalRaw);
    if (values.goalTotalRaw.trim() && !goalTotalRaw) {
      setError(t('admin.predictions.invalidGoalOdds'));
      return;
    }
    setError(null);
    saveMutation.mutate({
      ...values,
      bodyOddsRaw: bodyOddsRaw ?? '',
      goalTotalRaw: goalTotalRaw ?? '',
    });
  });

  const predictions = listQuery.data?.predictions ?? [];
  const isEditing = Boolean(editingId);

  return (
    <div className="space-y-8">
      <form className="card space-y-5 p-5 sm:p-6" onSubmit={onSubmit}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold">
            {isEditing ? t('admin.predictions.edit') : t('admin.predictions.new')}
          </h2>
          {isEditing && (
            <button type="button" className="btn btn-ghost" onClick={cancelEdit}>
              {t('common.cancel')}
            </button>
          )}
        </div>

        <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-500 dark:bg-slate-950/60 dark:text-slate-400">
          {t('admin.predictions.aiHint')}
        </p>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">{t('admin.predictions.league')}</label>
            <input className="input" disabled={isEditing} {...register('league')} />
          </div>
          <div>
            <label className="label">{t('admin.predictions.kickoff')}</label>
            <input
              type="datetime-local"
              className="input"
              disabled={isEditing}
              {...register('kickoff')}
            />
          </div>
          <div>
            <label className="label">{t('admin.predictions.homeTeam')}</label>
            <input className="input" disabled={isEditing} {...register('homeTeam')} />
          </div>
          <div>
            <label className="label">{t('admin.predictions.awayTeam')}</label>
            <input className="input" disabled={isEditing} {...register('awayTeam')} />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">{t('admin.predictions.tipType')}</label>
            <select className="input" {...register('tipType')}>
              {TIP_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`tipType.${type}`)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">{t('admin.predictions.confidence')}</label>
            <input
              type="number"
              min={0}
              max={100}
              className="input"
              {...register('confidence', { valueAsNumber: true })}
            />
            {errors.confidence && <p className="field-error">{t('common.error')}</p>}
          </div>
          <div className="sm:col-span-2">
            <label className="label">{t('admin.predictions.tip')}</label>
            <input className="input" {...register('tip')} />
          </div>
          <div>
            <label className="label">{t('admin.predictions.predictedScore')}</label>
            <input className="input" placeholder="2 - 1" {...register('predictedScore')} />
          </div>
          <div>
            <label className="label">{t('admin.predictions.recommendedPick')}</label>
            <input className="input" {...register('recommendedPick')} />
          </div>
          <div className="sm:col-span-2">
            <label className="label">{t('admin.predictions.analysis')}</label>
            <textarea rows={4} className="input" {...register('analysis')} />
          </div>
          <label className="flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-300">
            <input type="checkbox" className="h-4 w-4" {...register('isFree')} />
            {t('admin.predictions.isFree')}
          </label>
        </div>

        <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
          <h3 className="text-sm font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {t('admin.predictions.myanmarOdds')}
          </h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">{t('admin.predictions.bodyOddsRaw')}</label>
              <input
                className="input"
                placeholder="1 -80"
                {...register('bodyOddsRaw')}
              />
            </div>
            <div>
              <label className="label">{t('admin.predictions.bodySelection')}</label>
              <select className="input" {...register('bodySelection')}>
                <option value="">—</option>
                <option value="HOME">HOME</option>
                <option value="AWAY">AWAY</option>
              </select>
            </div>
            <div>
              <label className="label">{t('admin.predictions.goalTotalRaw')}</label>
              <input
                className="input"
                placeholder="2 +95"
                {...register('goalTotalRaw')}
              />
            </div>
            <div>
              <label className="label">{t('admin.predictions.goalTotalSide')}</label>
              <select className="input" {...register('goalTotalSide')}>
                <option value="">—</option>
                <option value="OVER">OVER</option>
                <option value="UNDER">UNDER</option>
              </select>
            </div>
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
          <h3 className="text-sm font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {t('admin.predictions.statsForAI')}
          </h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">{t('admin.predictions.homeStats')}</label>
              <textarea rows={2} className="input" {...register('homeStats')} />
            </div>
            <div>
              <label className="label">{t('admin.predictions.awayStats')}</label>
              <textarea rows={2} className="input" {...register('awayStats')} />
            </div>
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

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => aiMutation.mutate()}
            disabled={aiMutation.isPending}
          >
            <SparklesIcon className="h-4 w-4" />
            {aiMutation.isPending
              ? t('admin.predictions.generating')
              : t('admin.predictions.generateAI')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={saveMutation.isPending}>
            {saveMutation.isPending ? t('common.loading') : t('admin.predictions.save')}
          </button>
        </div>
      </form>

      <section className="space-y-3">
        <h2 className="text-lg font-bold">{t('admin.predictions.list')}</h2>

        {listQuery.isLoading ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : listQuery.isError ? (
          <ErrorState
            message={(listQuery.error as Error)?.message ?? t('common.error')}
            onRetry={() => void listQuery.refetch()}
          />
        ) : predictions.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('admin.predictions.empty')}
          </p>
        ) : (
          <div className="card overflow-x-auto md:overflow-visible">
            <table className="table-stack w-full text-sm">
              <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-semibold">Match</th>
                  <th className="px-4 py-3 font-semibold">{t('admin.predictions.tipType')}</th>
                  <th className="px-4 py-3 font-semibold">{t('admin.predictions.tip')}</th>
                  <th className="px-4 py-3 font-semibold">{t('admin.predictions.predictedScore')}</th>
                  <th className="px-4 py-3 font-semibold">{t('admin.predictions.myanmarOdds')}</th>
                  <th className="px-4 py-3 font-semibold">{t('prediction.confidence')}</th>
                  <th className="px-4 py-3 font-semibold">{t('prediction.result')}</th>
                  <th className="px-4 py-3 font-semibold">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {predictions.map((prediction) => (
                  <tr key={prediction.id}>
                    <td data-label="Match" className="px-4 py-3">
                      <p className="font-medium">
                        {prediction.match.homeTeam} vs {prediction.match.awayTeam}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {prediction.match.league} · {formatDate(prediction.match.kickoff)}
                      </p>
                    </td>
                    <td data-label={t('admin.predictions.tipType')} className="px-4 py-3">{t(`tipType.${prediction.tipType}`)}</td>
                    <td data-label={t('admin.predictions.tip')} className="px-4 py-3">
                      <div>{prediction.tip}</div>
                      {prediction.recommendedPick && (
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {prediction.recommendedPick}
                        </div>
                      )}
                      {prediction.isFree && (
                        <span className="ml-2 rounded bg-brand-100 px-1.5 py-0.5 text-xs font-semibold text-brand-700 dark:bg-brand-900/40 dark:text-brand-300">
                          {t('prediction.free')}
                        </span>
                      )}
                    </td>
                    <td data-label={t('admin.predictions.predictedScore')} className="px-4 py-3 font-semibold">{prediction.predictedScore ?? '—'}</td>
                    <td data-label={t('admin.predictions.myanmarOdds')} className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                      {prediction.bodyOddsRaw ? (
                        <div>
                          {t('prediction.bodyOdds')}: {prediction.bodyOddsRaw}
                        </div>
                      ) : null}
                      {prediction.goalTotalRaw ? (
                        <div>
                          {t('prediction.goalTotal')}: {prediction.goalTotalRaw}
                        </div>
                      ) : null}
                      {!prediction.bodyOddsRaw && !prediction.goalTotalRaw ? '—' : null}
                    </td>
                    <td data-label={t('prediction.confidence')} className="px-4 py-3">{prediction.confidence}%</td>
                    <td data-label={t('prediction.result')} className="px-4 py-3">
                      <ResultBadge status={prediction.resultStatus} />
                    </td>
                    <td data-label={t('common.actions')} className="whitespace-nowrap px-4 py-3">
                      <div className="flex gap-1">
                        <button
                          type="button"
                          className="btn btn-secondary px-2.5 py-1.5 text-xs"
                          onClick={() => startEdit(prediction)}
                        >
                          {t('common.edit')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger px-2.5 py-1.5 text-xs"
                          onClick={() => handleDelete(prediction.id)}
                          disabled={deleteMutation.isPending}
                        >
                          {t('common.delete')}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
