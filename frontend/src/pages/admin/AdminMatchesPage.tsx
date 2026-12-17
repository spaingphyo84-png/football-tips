import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import type { Match, ResultStatus, TipType } from '../../api/types';
import { ResultBadge } from '../../components/Badge';
import { ErrorState, Spinner } from '../../components/Spinner';
import { useI18n } from '../../contexts/I18nContext';
import { formatDate } from '../../utils/format';

interface AdminMatch extends Match {
  predictions: {
    id: string;
    tip: string;
    tipType: TipType;
    resultStatus: ResultStatus;
    profitUnits: number | null;
  }[];
}

interface MatchesResponse {
  matches: AdminMatch[];
}

function statusClasses(status: Match['status']): string {
  switch (status) {
    case 'FINISHED':
      return 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300';
    case 'VOID':
      return 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300';
    default:
      return 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300';
  }
}

function MatchRow({
  match,
  onSettle,
  onVoid,
  pending,
}: {
  match: AdminMatch;
  onSettle: (id: string, homeScore: number, awayScore: number) => void;
  onVoid: (id: string) => void;
  pending: boolean;
}) {
  const { t } = useI18n();
  const [home, setHome] = useState(match.homeScore != null ? String(match.homeScore) : '');
  const [away, setAway] = useState(match.awayScore != null ? String(match.awayScore) : '');
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = () => {
    if (home === '' || away === '') {
      setLocalError(t('admin.matches.scoreRequired'));
      return;
    }
    setLocalError(null);
    onSettle(match.id, Number(home), Number(away));
  };

  return (
    <div className="card space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {match.league} · {formatDate(match.kickoff)}
          </p>
          <h3 className="mt-1 text-lg font-bold">
            {match.homeTeam} <span className="font-normal text-slate-400">vs</span>{' '}
            {match.awayTeam}
          </h3>
        </div>
        <span className={`badge ${statusClasses(match.status)}`}>{match.status}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {match.homeScore != null && match.awayScore != null && (
          <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-bold dark:bg-slate-800">
            {match.homeScore} - {match.awayScore}
          </span>
        )}
        <span className="text-slate-500 dark:text-slate-400">
          {match.predictions.length} {t('admin.matches.predictionCount')}
        </span>
        {match.predictions.slice(0, 4).map((prediction) => (
          <ResultBadge key={prediction.id} status={prediction.resultStatus} />
        ))}
      </div>

      {match.status !== 'VOID' && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-20">
            <label className="label text-xs">{t('admin.matches.home')}</label>
            <input
              type="number"
              min={0}
              className="input"
              value={home}
              onChange={(event) => setHome(event.target.value)}
            />
          </div>
          <div className="w-20">
            <label className="label text-xs">{t('admin.matches.away')}</label>
            <input
              type="number"
              min={0}
              className="input"
              value={away}
              onChange={(event) => setAway(event.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={submit}
            disabled={pending}
          >
            {t('admin.matches.settle')}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => onVoid(match.id)}
            disabled={pending}
          >
            {t('admin.matches.void')}
          </button>
        </div>
      )}

      {localError && <p className="field-error">{localError}</p>}
    </div>
  );
}

export function AdminMatchesPage() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const matchesQuery = useQuery({
    queryKey: ['adminMatches'],
    queryFn: () => api.get<MatchesResponse>('/api/matches'),
  });

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['adminMatches'] });
    void queryClient.invalidateQueries({ queryKey: ['predictions'] });
    void queryClient.invalidateQueries({ queryKey: ['teasers'] });
    void queryClient.invalidateQueries({ queryKey: ['adminPredictions'] });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
    void queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const settleMutation = useMutation({
    mutationFn: ({
      id,
      homeScore,
      awayScore,
    }: {
      id: string;
      homeScore: number;
      awayScore: number;
    }) => api.patch(`/api/matches/${id}/result`, { homeScore, awayScore }),
    onSuccess: () => {
      setMessage(t('admin.matches.saved'));
      setError(null);
      invalidateAll();
    },
    onError: (err) => setError((err as Error).message),
  });

  const voidMutation = useMutation({
    mutationFn: (id: string) => api.patch(`/api/matches/${id}/result`, { status: 'VOID' }),
    onSuccess: () => {
      setMessage(t('admin.matches.voided'));
      setError(null);
      invalidateAll();
    },
    onError: (err) => setError((err as Error).message),
  });

  const clearPendingMutation = useMutation({
    mutationFn: () => api.post<{ deletedMatches: number; deletedPredictions: number }>('/api/matches/clear-pending'),
    onSuccess: (data) => {
      setMessage(`🗑️ Cleared ${data.deletedMatches} pending matches (${data.deletedPredictions} picks).`);
      setError(null);
      invalidateAll();
    },
    onError: (err) => setError((err as Error).message),
  });

  const matches = matchesQuery.data?.matches ?? [];
  const pending = settleMutation.isPending || voidMutation.isPending || clearPendingMutation.isPending;

  const handleVoid = (id: string) => {
    if (window.confirm(t('admin.matches.void'))) voidMutation.mutate(id);
  };

  const handleClearPending = () => {
    if (window.confirm('Delete all pending (unstarted) matches for today so you can re-publish? Settled matches will be kept.')) {
      clearPendingMutation.mutate();
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">{t('admin.matches.title')}</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t('admin.matches.subtitle')}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-danger"
          onClick={handleClearPending}
          disabled={pending}
        >
          {clearPendingMutation.isPending ? 'Clearing...' : '🗑️ Clear Pending Matches'}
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

      {matchesQuery.isLoading ? (
        <div className="flex justify-center py-10">
          <Spinner className="h-8 w-8" />
        </div>
      ) : matchesQuery.isError ? (
        <ErrorState
          message={(matchesQuery.error as Error)?.message ?? t('common.error')}
          onRetry={() => void matchesQuery.refetch()}
        />
      ) : matches.length === 0 ? (
        <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          {t('admin.matches.empty')}
        </p>
      ) : (
        <div className="space-y-3">
          {matches.map((match) => (
            <MatchRow
              key={match.id}
              match={match}
              pending={pending}
              onSettle={(id, homeScore, awayScore) =>
                settleMutation.mutate({ id, homeScore, awayScore })
              }
              onVoid={handleVoid}
            />
          ))}
        </div>
      )}
    </div>
  );
}
