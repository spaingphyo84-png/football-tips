import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../../api/client';
import type { ImportedDraftMatch, ImportExtractionResult, Prediction } from '../../api/types';
import { Spinner } from '../../components/Spinner';
import { SparklesIcon } from '../../components/icons';
import { useI18n } from '../../contexts/I18nContext';

interface AutoPublishResponse {
  count: number;
  predictions: Prediction[];
}

const ACCEPTED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];

function isAcceptedFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return ACCEPTED_EXTENSIONS.some((extension) => name.endsWith(extension));
}

export function QuickImportUpload() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<'image' | 'text'>('image');
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [autoPublish, setAutoPublish] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [published, setPublished] = useState<Prediction[]>([]);
  const [drafts, setDrafts] = useState<ImportedDraftMatch[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['predictions'] });
    void queryClient.invalidateQueries({ queryKey: ['teasers'] });
    void queryClient.invalidateQueries({ queryKey: ['adminPredictions'] });
    void queryClient.invalidateQueries({ queryKey: ['adminMatches'] });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
    void queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const resetInputs = () => {
    setFile(null);
    setText('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (mode === 'image' && !file) throw new Error(t('admin.upload.needFile'));
      if (mode === 'text' && !text.trim()) throw new Error(t('admin.upload.needText'));

      const form = new FormData();
      if (mode === 'image' && file) form.append('image', file);
      if (mode === 'text' && text.trim()) form.append('text', text);

      const extracted = await api.postForm<ImportExtractionResult>(
        '/api/predictions/import/extract',
        form
      );
      if (!extracted.matches.length) throw new Error(t('import.bulk.empty'));
      if (!autoPublish) return { extracted, published: [] as Prediction[] };

      const result = await api.post<AutoPublishResponse>(
        '/api/predictions/import/auto-publish',
        {
          allowMissingOdds: true,
          items: extracted.matches.map((match) => ({
            league: match.league,
            homeTeam: match.homeTeam,
            awayTeam: match.awayTeam,
            kickoff: match.kickoff,
            bodyOddsRaw: match.bodyOddsRaw ?? '',
            bodySelection: match.bodySelection ?? '',
            goalTotalRaw: match.goalTotalRaw ?? '',
            goalTotalSide: match.goalTotalSide ?? '',
          })),
        }
      );
      return { extracted, published: result.predictions };
    },
    onSuccess: ({ extracted, published: created }) => {
      setError(null);
      if (autoPublish) {
        setPublished(created);
        setDrafts([]);
        setMessage(
          t('admin.upload.published', {
            free: created.filter((prediction) => prediction.isFree).length,
            vip: created.filter((prediction) => !prediction.isFree).length,
          })
        );
        resetInputs();
        invalidate();
      } else {
        setDrafts(extracted.matches);
        setPublished([]);
        setMessage(t('admin.upload.drafted', { count: extracted.matches.length }));
      }
    },
    onError: (err) => {
      setError((err as Error).message);
      setMessage(null);
    },
  });

  const pickFile = (next: File | null) => {
    setMessage(null);
    setError(null);
    if (!next) {
      setFile(null);
      return;
    }
    if (!isAcceptedFile(next)) {
      setError(t('admin.upload.invalidFile'));
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setMode('image');
    setFile(next);
  };

  const pending = uploadMutation.isPending;
  const tabClass = (active: boolean) =>
    `rounded-xl px-4 py-2 text-sm font-semibold transition ${
      active
        ? 'bg-brand-600 text-white shadow-sm'
        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
    }`;

  return (
    <section className="space-y-4">
      <div className="card space-y-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-extrabold tracking-tight">
              {t('admin.upload.title')}
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {t('admin.upload.subtitle')}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={tabClass(mode === 'image')}
              onClick={() => setMode('image')}
            >
              {t('admin.upload.imageTab')}
            </button>
            <button
              type="button"
              className={tabClass(mode === 'text')}
              onClick={() => setMode('text')}
            >
              {t('admin.upload.textTab')}
            </button>
          </div>
        </div>

        {mode === 'image' ? (
          <div
            role="button"
            tabIndex={0}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') fileInputRef.current?.click();
            }}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              pickFile(event.dataTransfer.files?.[0] ?? null);
            }}
            className={`flex min-h-[190px] cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-8 text-center transition ${
              dragging
                ? 'border-brand-500 bg-brand-50 dark:bg-brand-900/20'
                : 'border-slate-300 bg-slate-50 hover:border-brand-400 hover:bg-brand-50/50 dark:border-slate-700 dark:bg-slate-950/50 dark:hover:bg-slate-900'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(event) => pickFile(event.target.files?.[0] ?? null)}
            />
            <SparklesIcon className="h-8 w-8 text-brand-600 dark:text-brand-400" />
            <div>
              <p className="text-base font-bold">{t('admin.upload.dropTitle')}</p>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                {file ? file.name : t('admin.upload.dropHint')}
              </p>
            </div>
            {file && (
              <p className="rounded-full bg-brand-100 px-3 py-1 text-xs font-semibold text-brand-700 dark:bg-brand-900/40 dark:text-brand-300">
                {t('admin.upload.fileSelected')}
              </p>
            )}
          </div>
        ) : (
          <div>
            <label className="label" htmlFor="quick-import-text">
              {t('admin.upload.textLabel')}
            </label>
            <textarea
              id="quick-import-text"
              rows={5}
              className="input font-mono text-xs"
              placeholder={t('import.bulk.placeholder')}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setMode('text');
              }}
            />
          </div>
        )}

        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={autoPublish}
              onChange={(event) => setAutoPublish(event.target.checked)}
            />
            {t('admin.upload.autoPublish')}
          </label>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => uploadMutation.mutate()}
            disabled={pending}
          >
            {pending ? <Spinner className="h-4 w-4 text-white" /> : <SparklesIcon className="h-4 w-4" />}
            {pending
              ? t('admin.upload.processing')
              : autoPublish
                ? t('admin.upload.action')
                : t('admin.upload.draftAction')}
          </button>
        </div>

        {pending && (
          <div className="flex items-center gap-3 rounded-xl bg-brand-50 p-3 text-sm font-medium text-brand-700 dark:bg-brand-900/30 dark:text-brand-300">
            <Spinner className="h-5 w-5" />
            {t('admin.upload.loading')}
          </div>
        )}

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
      </div>

      {published.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-lg font-bold">{t('admin.upload.publishedTitle')}</h3>
            <div className="flex gap-2 text-xs font-semibold">
              <span className="rounded-full bg-brand-100 px-2.5 py-1 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300">
                {t('admin.upload.freeCount', {
                  count: published.filter((prediction) => prediction.isFree).length,
                })}
              </span>
              <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                {t('admin.upload.vipCount', {
                  count: published.filter((prediction) => !prediction.isFree).length,
                })}
              </span>
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {published.map((prediction) => (
              <article key={prediction.id} className="card space-y-3 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold">
                      {prediction.match.homeTeam}{' '}
                      <span className="font-normal text-slate-400">vs</span>{' '}
                      {prediction.match.awayTeam}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {prediction.match.league}
                    </p>
                  </div>
                  <span
                    className={`badge shrink-0 ${
                      prediction.isFree
                        ? 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300'
                        : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                    }`}
                  >
                    {prediction.isFree ? t('prediction.free') : t('prediction.vip')}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <p className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      {t('prediction.tip')}
                    </p>
                    <p className="font-semibold">{prediction.tip}</p>
                  </div>
                  <div>
                    <p className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      {t('prediction.predictedScore')}
                    </p>
                    <p className="font-semibold">{prediction.predictedScore ?? '—'}</p>
                  </div>
                </div>
                {prediction.recommendedPick && (
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    {prediction.recommendedPick}
                  </p>
                )}
                {prediction.analysis && (
                  <p className="line-clamp-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                    {prediction.analysis}
                  </p>
                )}
              </article>
            ))}
          </div>
        </div>
      )}

      {drafts.length > 0 && (
        <div className="card space-y-2 p-4">
          <h3 className="text-sm font-bold">{t('admin.upload.draftsTitle')}</h3>
          {drafts.map((match, index) => (
            <div
              key={`${match.homeTeam}-${match.awayTeam}-${index}`}
              className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 py-2 text-sm first:border-0 dark:border-slate-800"
            >
              <span className="font-medium">
                {match.homeTeam} vs {match.awayTeam}
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {match.tip} · {match.predictedScore ?? '—'}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
