import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../../api/client';
import type { ResultImportResponse } from '../../api/types';
import { Spinner } from '../../components/Spinner';
import { SparklesIcon, TrophyIcon } from '../../components/icons';
import { useI18n } from '../../contexts/I18nContext';

const ACCEPTED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];

function isAcceptedFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return ACCEPTED_EXTENSIONS.some((extension) => name.endsWith(extension));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function ResultUpload() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [result, setResult] = useState<ResultImportResponse | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['predictions'] });
    void queryClient.invalidateQueries({ queryKey: ['teasers'] });
    void queryClient.invalidateQueries({ queryKey: ['adminPredictions'] });
    void queryClient.invalidateQueries({ queryKey: ['adminMatches'] });
    void queryClient.invalidateQueries({ queryKey: ['adminSkipped'] });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
    void queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const addFiles = (incoming: FileList | File[] | null) => {
    setMessage(null);
    setError(null);
    const list = Array.from(incoming ?? []);
    if (!list.length) return;
    if (list.some((file) => !isAcceptedFile(file))) {
      setError(t('admin.results.invalidFile'));
      return;
    }
    setFiles((current) => {
      const seen = new Set(current.map((file) => `${file.name}:${file.size}`));
      const next = [...current];
      for (const file of list) {
        const key = `${file.name}:${file.size}`;
        if (!seen.has(key)) {
          seen.add(key);
          next.push(file);
        }
      }
      return next.slice(0, 10);
    });
  };

  const settleMutation = useMutation({
    mutationFn: async () => {
      if (!files.length) throw new Error(t('admin.results.needFiles'));

      let merged: ResultImportResponse = {
        provider: 'groq',
        uploaded: 0,
        extracted: 0,
        matched: 0,
        settled: 0,
        skipped: 0,
        unmatched: 0,
        matches: [],
        unmatchedResults: [],
      };

      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        setProgress(t('admin.results.progress', { current: index + 1, total: files.length }));
        const form = new FormData();
        form.append('images', file);

        const data = await api.postForm<ResultImportResponse>(
          '/api/predictions/import/results',
          form
        );

        merged = {
          provider: data.provider,
          uploaded: merged.uploaded + data.uploaded,
          extracted: merged.extracted + data.extracted,
          matched: merged.matched + data.matched,
          settled: merged.settled + data.settled,
          skipped: merged.skipped + data.skipped,
          unmatched: merged.unmatched + data.unmatched,
          matches: [...merged.matches, ...data.matches],
          unmatchedResults: [...merged.unmatchedResults, ...data.unmatchedResults],
        };

        // Respect Groq free-tier limits between screenshots.
        if (index < files.length - 1) await sleep(3000);
      }

      return merged;
    },
    onSuccess: (data) => {
      setResult(data);
      setError(null);
      setProgress(null);
      setFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (data.extracted === 0) {
        setMessage(t('admin.results.none'));
      } else {
        setMessage(
          t('admin.results.done', {
            matched: data.matched,
            settled: data.settled,
            skipped: data.skipped,
            unmatched: data.unmatched,
          })
        );
      }
      invalidate();
    },
    onError: (err) => {
      setResult(null);
      setMessage(null);
      setProgress(null);
      setError(t('admin.results.failed', { message: (err as Error).message }));
    },
  });

  const pending = settleMutation.isPending;

  return (
    <section className="space-y-4">
      <div className="card space-y-5 p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <div className="rounded-2xl bg-amber-100 p-2 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
            <TrophyIcon className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-xl font-extrabold tracking-tight">{t('admin.results.title')}</h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {t('admin.results.subtitle')}
            </p>
          </div>
        </div>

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
            addFiles(event.dataTransfer.files);
          }}
          className={`flex min-h-[170px] cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-8 text-center transition ${
            dragging
              ? 'border-amber-500 bg-amber-50 dark:bg-amber-900/20'
              : 'border-slate-300 bg-slate-50 hover:border-amber-400 hover:bg-amber-50/50 dark:border-slate-700 dark:bg-slate-950/50 dark:hover:bg-slate-900'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(event) => addFiles(event.target.files)}
          />
          <SparklesIcon className="h-8 w-8 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="text-base font-bold">{t('admin.results.dropTitle')}</p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {t('admin.results.dropHint')}
            </p>
          </div>
          {files.length > 0 && (
            <p className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
              {t('admin.results.selectedCount', { count: files.length })}
            </p>
          )}
        </div>

        {files.length > 0 && (
          <ul className="space-y-1 text-sm">
            {files.map((file) => (
              <li
                key={`${file.name}:${file.size}`}
                className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 dark:bg-slate-900"
              >
                <span className="truncate">{file.name}</span>
                <button
                  type="button"
                  className="text-xs font-semibold text-rose-600 hover:underline dark:text-rose-400"
                  onClick={() =>
                    setFiles((current) =>
                      current.filter((item) => item !== file)
                    )
                  }
                >
                  {t('admin.results.clear')}
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => settleMutation.mutate()}
            disabled={pending || files.length === 0}
          >
            {pending ? (
              <Spinner className="h-4 w-4 text-white" />
            ) : (
              <SparklesIcon className="h-4 w-4" />
            )}
            {pending ? t('admin.results.processing') : t('admin.results.action')}
          </button>
          {files.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setFiles([]);
                setMessage(null);
                setError(null);
                if (fileInputRef.current) fileInputRef.current.value = '';
              }}
              disabled={pending}
            >
              {t('admin.results.clear')}
            </button>
          )}
        </div>

        {pending && (
          <div className="flex items-center gap-3 rounded-xl bg-amber-50 p-3 text-sm font-medium text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
            <Spinner className="h-5 w-5" />
            {progress ?? t('admin.results.processing')}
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

      {result && result.matches.length > 0 && (
        <div className="card space-y-2 p-4">
          <h3 className="text-sm font-bold">{t('admin.results.matchedTitle')}</h3>
          {result.matches.map((match) => (
            <div
              key={`${match.matchId}-${match.finalScore}`}
              className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 py-2 text-sm first:border-0 dark:border-slate-800"
            >
              <span className="font-medium">{match.fixture}</span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {t('admin.results.score')}: {match.finalScore} · {t('admin.results.matched')}{' '}
                {match.settled}
              </span>
            </div>
          ))}
        </div>
      )}

      {result && result.unmatchedResults.length > 0 && (
        <div className="card space-y-2 p-4">
          <h3 className="text-sm font-bold">{t('admin.results.unmatchedTitle')}</h3>
          {result.unmatchedResults.map((match, index) => (
            <div
              key={`${match.homeTeam}-${match.awayTeam}-${index}`}
              className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 py-2 text-sm first:border-0 dark:border-slate-800"
            >
              <span className="font-medium">
                {match.homeTeam} vs {match.awayTeam}
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {t('admin.results.score')}: {match.finalScore}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
