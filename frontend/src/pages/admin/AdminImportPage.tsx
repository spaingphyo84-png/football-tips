import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../../api/client';
import type {
  Fixture,
  FixturesResult,
  ImportExtractionResult,
  ImportedDraftMatch,
  TipType,
} from '../../api/types';
import { SparklesIcon } from '../../components/icons';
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

let rowCounter = 0;
function nextRowId(): string {
  rowCounter += 1;
  return `row-${Date.now()}-${rowCounter}`;
}

type SourceMeta = Pick<ImportExtractionResult, 'provider' | 'usedFallback' | 'notes'>;

function SourceNote({ meta }: { meta: SourceMeta | null }) {
  const { t } = useI18n();
  if (!meta) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-600 dark:bg-slate-950/60 dark:text-slate-400">
      <span className="badge bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
        {t('import.source')}: {meta.provider}
      </span>
      <span>{meta.notes ?? (meta.usedFallback ? t('import.bulk.fallback', { provider: meta.provider }) : '')}</span>
    </div>
  );
}

type BulkRow = ImportedDraftMatch & { id: string; selected: boolean; isFree: boolean };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function BulkImportPanel() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [imageFiles, setImageFiles] = useState<File[]>([]);
  const [text, setText] = useState('');
  const [rows, setRows] = useState<BulkRow[]>([]);
  const [meta, setMeta] = useState<SourceMeta | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['predictions'] });
    void queryClient.invalidateQueries({ queryKey: ['teasers'] });
    void queryClient.invalidateQueries({ queryKey: ['adminPredictions'] });
    void queryClient.invalidateQueries({ queryKey: ['adminMatches'] });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
    void queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const extractMutation = useMutation({
    mutationFn: async () => {
      if (!imageFiles.length && !text.trim()) throw new Error(t('import.bulk.needInput'));
      const allMatches: ImportedDraftMatch[] = [];
      let provider = 'groq';
      let notes: string | undefined;
      if (imageFiles.length) {
        for (let index = 0; index < imageFiles.length; index += 1) {
          setProgress(t('admin.upload.progress', { current: index + 1, total: imageFiles.length }));
          const form = new FormData();
          form.append('images', imageFiles[index]);
          if (index === 0 && text.trim()) form.append('text', text);
          const data = await api.postForm<ImportExtractionResult>('/api/predictions/import/extract', form);
          allMatches.push(...data.matches);
          provider = data.provider;
          notes = data.notes ?? notes;
          if (index < imageFiles.length - 1) await sleep(3000);
        }
      } else {
        const form = new FormData();
        form.append('text', text);
        const data = await api.postForm<ImportExtractionResult>('/api/predictions/import/extract', form);
        allMatches.push(...data.matches);
        provider = data.provider;
        notes = data.notes;
      }
      return { matches: allMatches, provider, usedFallback: false, notes } as ImportExtractionResult;
    },
    onSuccess: (data) => {
      const ranked = [...data.matches]
        .map((match, index) => ({ match, index }))
        .sort((a, b) => (b.match.confidence ?? 0) - (a.match.confidence ?? 0));
      const topCount = ranked.length <= 1 ? 1 : Math.min(ranked.length >= 6 ? 3 : 2, ranked.length - 1);
      const vipIndexSet = new Set(ranked.slice(0, topCount).map((entry) => entry.index));
      setRows(
        data.matches.map((match, index) => ({
          ...match,
          id: nextRowId(),
          kickoff: formatDateTimeLocal(match.kickoff),
          selected: true,
          isFree: !vipIndexSet.has(index),
        }))
      );
      setMeta({ provider: data.provider, usedFallback: data.usedFallback, notes: data.notes });
      setMessage(null);
      setError(null);
      setProgress(null);
    },
    onError: (err) => {
      setError((err as Error).message);
      setProgress(null);
    },
  });

  const autoPublishMutation = useMutation({
    mutationFn: async () => {
      if (!imageFiles.length && !text.trim()) throw new Error(t('import.bulk.needInput'));
      const allMatches: ImportedDraftMatch[] = [];
      if (imageFiles.length) {
        for (let index = 0; index < imageFiles.length; index += 1) {
          setProgress(t('admin.upload.progress', { current: index + 1, total: imageFiles.length }));
          const form = new FormData();
          form.append('images', imageFiles[index]);
          if (index === 0 && text.trim()) form.append('text', text);
          const extracted = await api.postForm<ImportExtractionResult>('/api/predictions/import/extract', form);
          allMatches.push(...extracted.matches);
          if (index < imageFiles.length - 1) await sleep(3000);
        }
      } else {
        const form = new FormData();
        form.append('text', text);
        const extracted = await api.postForm<ImportExtractionResult>('/api/predictions/import/extract', form);
        allMatches.push(...extracted.matches);
      }
      if (!allMatches.length) throw new Error(t('import.bulk.empty'));
      setProgress(t('admin.upload.publishingProgress'));
      return api.post<{ count: number; skippedCount?: number }>('/api/predictions/import/auto-publish', {
        allowMissingOdds: true,
        items: allMatches.map((match) => ({
          league: match.league,
          homeTeam: match.homeTeam,
          awayTeam: match.awayTeam,
          kickoff: match.kickoff,
          bodyOddsRaw: match.bodyOddsRaw ?? '',
          favoriteSide: match.favoriteSide ?? '',
          bodySelection: match.bodySelection ?? '',
          goalTotalRaw: match.goalTotalRaw ?? '',
          goalTotalSide: match.goalTotalSide ?? '',
          marketConsensus: match.marketConsensus ?? undefined,
          specialDoubleChance: match.specialDoubleChance ?? undefined,
          specialBtts: match.specialBtts ?? undefined,
          specialHtFt: match.specialHtFt ?? undefined,
        })),
      });
    },
    onSuccess: (data) => {
      const extra = data.skippedCount ? ` ${t('admin.upload.skippedNote', { count: data.skippedCount })}` : '';
      setMessage(`${t('import.bulk.autoPublished', { count: data.count })}${extra}`);
      setError(null);
      setProgress(null);
      setRows([]);
      setMeta(null);
      setText('');
      setImageFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = '';
      invalidate();
    },
    onError: (err) => { setError((err as Error).message); setProgress(null); },
  });

  const publishMutation = useMutation({
    mutationFn: async (selected: BulkRow[]) => {
      if (!selected.length) throw new Error(t('import.bulk.selectOne'));
      const items = selected.map((row) => {
        const bodyOddsRaw = normalizeMyanmarOddsRaw(row.bodyOddsRaw);
        const goalTotalRaw = normalizeMyanmarOddsRaw(row.goalTotalRaw);
        if (row.bodyOddsRaw?.trim() && !bodyOddsRaw) {
          throw new Error(t('import.bulk.invalidOdds', { value: row.bodyOddsRaw }));
        }
        if (row.goalTotalRaw?.trim() && !goalTotalRaw) {
          throw new Error(t('import.bulk.invalidOdds', { value: row.goalTotalRaw }));
        }
        return {
          league: row.league,
          homeTeam: row.homeTeam,
          awayTeam: row.awayTeam,
          kickoff: new Date(row.kickoff).toISOString(),
          tipType: row.tipType,
          tip: row.tip,
          confidence: Number(row.confidence),
          analysis: row.analysis,
          predictedScore: row.predictedScore ?? '',
          recommendedPick: row.recommendedPick ?? '',
          isFree: row.isFree,
          bodyOddsRaw: bodyOddsRaw ?? '',
          bodySelection: bodyOddsRaw ? row.bodySelection ?? '' : '',
          goalTotalRaw: goalTotalRaw ?? '',
          goalTotalSide: goalTotalRaw ? row.goalTotalSide ?? '' : '',
          marketConsensus: row.marketConsensus ?? undefined,
          specialDoubleChance: row.specialDoubleChance ?? undefined,
          specialBtts: row.specialBtts ?? undefined,
          specialHtFt: row.specialHtFt ?? undefined,
          bestSpecialMarketType: row.bestSpecialMarketType ?? undefined,
          bestSpecialMarketPick: row.bestSpecialMarketPick ?? undefined,
        };
      });
      return api.post<{ count: number }>('/api/predictions/import/publish', { items, manualTiering: true });
    },
    onSuccess: (data) => {
      setMessage(t('import.bulk.published', { count: data.count }));
      setError(null);
      setRows([]);
      setMeta(null);
      setText('');
      setImageFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = '';
      invalidate();
    },
    onError: (err) => setError((err as Error).message),
  });

  const updateRow = (id: string, patch: Partial<BulkRow>) => {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const selectedRows = rows.filter((row) => row.selected);
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;

  const clearAll = () => {
    setRows([]);
    setMeta(null);
    setText('');
    setImageFiles([]);
    setMessage(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <div className="space-y-4">
      <div className="card space-y-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold">{t('import.bulk.title')}</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400">{t('import.bulk.hint')}</p>
          </div>
          {(rows.length > 0 || text || imageFiles.length > 0) && (
            <button type="button" className="btn btn-ghost" onClick={clearAll}>
              {t('import.bulk.clear')}
            </button>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">{t('import.bulk.image')}</label>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
              className="input py-2 text-sm"
              onChange={(event) => setImageFiles(Array.from(event.target.files ?? []).slice(0, 10))}
            />
            {imageFiles.length > 0 && (
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {t('admin.upload.selectedCount', { count: imageFiles.length })}
              </p>
            )}
          </div>
          <div>
            <label className="label">{t('import.bulk.text')}</label>
            <textarea
              rows={4}
              className="input font-mono text-xs"
              placeholder={t('import.bulk.placeholder')}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
        </div>

        {progress && (
          <div className="flex items-center gap-2 rounded-xl bg-brand-50 p-3 text-sm font-medium text-brand-700 dark:bg-brand-900/30 dark:text-brand-300">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
            {progress}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => extractMutation.mutate()}
            disabled={extractMutation.isPending || autoPublishMutation.isPending}
          >
            <SparklesIcon className="h-4 w-4" />
            {extractMutation.isPending ? t('import.bulk.extracting') : t('import.bulk.extract')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => autoPublishMutation.mutate()}
            disabled={autoPublishMutation.isPending || extractMutation.isPending}
          >
            <SparklesIcon className="h-4 w-4" />
            {autoPublishMutation.isPending
              ? t('import.bulk.autoPublishing')
              : t('import.bulk.autoPublish')}
          </button>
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

      {rows.length === 0 ? (
        <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          {t('import.bulk.empty')}
        </p>
      ) : (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-lg font-bold">{t('import.bulk.preview')}</h3>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => publishMutation.mutate(selectedRows)}
              disabled={publishMutation.isPending || !selectedRows.length}
            >
              {publishMutation.isPending
                ? t('import.bulk.publishing')
                : t('import.bulk.publish')}
            </button>
          </div>

          <SourceNote meta={meta} />

              <div className="card overflow-x-auto md:overflow-visible">
                <table className="table-stack w-full text-sm">
                  <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-3 font-semibold">
                        <input
                          type="checkbox"
                          className="h-4 w-4"
                          checked={allSelected}
                          onChange={(event) =>
                            setRows((current) =>
                              current.map((row) => ({ ...row, selected: event.target.checked }))
                            )
                          }
                        />
                      </th>
                      <th className="px-3 py-3 font-semibold">League</th>
                      <th className="px-3 py-3 font-semibold">Home</th>
                      <th className="px-3 py-3 font-semibold">Away</th>
                      <th className="px-3 py-3 font-semibold">Kickoff</th>
                      <th className="px-3 py-3 font-semibold">{t('import.fixtures.body')}</th>
                      <th className="px-3 py-3 font-semibold">{t('import.fixtures.goal')}</th>
                      <th className="px-3 py-3 font-semibold">Tip type</th>
                      <th className="px-3 py-3 font-semibold">Tip</th>
                      <th className="px-3 py-3 font-semibold">Tier</th>
                      <th className="px-3 py-3 font-semibold">Score</th>
                      <th className="px-3 py-3 font-semibold">Conf.</th>
                      <th className="px-3 py-3 font-semibold">Analysis</th>
                      <th className="px-3 py-3 font-semibold">Remove</th>
                    </tr>
                  </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((row) => (
                  <tr key={row.id} className="align-top">
                    <td data-label="Select" className="px-3 py-2">
                      <input
                        type="checkbox"
                        className="h-4 w-4"
                        checked={row.selected}
                        onChange={(event) => updateRow(row.id, { selected: event.target.checked })}
                      />
                    </td>
                    <td data-label="League" className="px-3 py-2">
                      <input
                        className="input min-w-[9rem] py-1 text-xs"
                        value={row.league}
                        onChange={(event) => updateRow(row.id, { league: event.target.value })}
                      />
                    </td>
                    <td data-label="Home" className="px-3 py-2">
                      <input
                        className="input min-w-[8rem] py-1 text-xs"
                        value={row.homeTeam}
                        onChange={(event) => updateRow(row.id, { homeTeam: event.target.value })}
                      />
                    </td>
                    <td data-label="Away" className="px-3 py-2">
                      <input
                        className="input min-w-[8rem] py-1 text-xs"
                        value={row.awayTeam}
                        onChange={(event) => updateRow(row.id, { awayTeam: event.target.value })}
                      />
                    </td>
                    <td data-label="Kickoff" className="px-3 py-2">
                      <input
                        type="datetime-local"
                        className="input min-w-[11rem] py-1 text-xs"
                        value={row.kickoff}
                        onChange={(event) => updateRow(row.id, { kickoff: event.target.value })}
                      />
                    </td>
                    <td data-label={t('import.fixtures.body')} className="px-3 py-2">
                      <div className="flex gap-1">
                        <input
                          className="input w-20 py-1 text-xs"
                          placeholder="1 -80"
                          value={row.bodyOddsRaw ?? ''}
                          onChange={(event) =>
                            updateRow(row.id, { bodyOddsRaw: event.target.value || null })
                          }
                        />
                        <select
                          className="input w-20 py-1 text-xs"
                          value={row.bodySelection ?? ''}
                          onChange={(event) =>
                            updateRow(row.id, {
                              bodySelection: (event.target.value || null) as 'HOME' | 'AWAY' | null,
                            })
                          }
                        >
                          <option value="">—</option>
                          <option value="HOME">HOME</option>
                          <option value="AWAY">AWAY</option>
                        </select>
                      </div>
                    </td>
                    <td data-label={t('import.fixtures.goal')} className="px-3 py-2">
                      <div className="flex gap-1">
                        <input
                          className="input w-20 py-1 text-xs"
                          placeholder="2 +95"
                          value={row.goalTotalRaw ?? ''}
                          onChange={(event) =>
                            updateRow(row.id, { goalTotalRaw: event.target.value || null })
                          }
                        />
                        <select
                          className="input w-20 py-1 text-xs"
                          value={row.goalTotalSide ?? ''}
                          onChange={(event) =>
                            updateRow(row.id, {
                              goalTotalSide: (event.target.value || null) as 'OVER' | 'UNDER' | null,
                            })
                          }
                        >
                          <option value="">—</option>
                          <option value="OVER">OVER</option>
                          <option value="UNDER">UNDER</option>
                        </select>
                      </div>
                    </td>
                    <td data-label="Tip type" className="px-3 py-2">
                      <select
                        className="input min-w-[8rem] py-1 text-xs"
                        value={row.tipType}
                        onChange={(event) =>
                          updateRow(row.id, { tipType: event.target.value as TipType })
                        }
                      >
                        {TIP_TYPES.map((type) => (
                          <option key={type} value={type}>
                            {t(`tipType.${type}`)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td data-label="Tip" className="px-3 py-2">
                      <input
                        className="input min-w-[8rem] py-1 text-xs"
                        value={row.tip}
                        onChange={(event) => updateRow(row.id, { tip: event.target.value })}
                      />
                    </td>
                    <td data-label="Tier" className="px-3 py-2">
                      <select
                        className="input min-w-[6rem] py-1 text-xs"
                        value={row.isFree ? 'FREE' : 'VIP'}
                        onChange={(event) => updateRow(row.id, { isFree: event.target.value === 'FREE' })}
                      >
                        <option value="VIP">VIP</option>
                        <option value="FREE">FREE</option>
                      </select>
                    </td>
                    <td data-label="Score" className="px-3 py-2">
                      <input
                        className="input w-20 py-1 text-xs"
                        placeholder="2 - 1"
                        value={row.predictedScore ?? ''}
                        onChange={(event) =>
                          updateRow(row.id, { predictedScore: event.target.value })
                        }
                      />
                    </td>
                    <td data-label="Conf." className="px-3 py-2">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        className="input w-16 py-1 text-xs"
                        value={row.confidence}
                        onChange={(event) =>
                          updateRow(row.id, { confidence: Number(event.target.value) })
                        }
                      />
                    </td>
                    <td data-label="Analysis" className="px-3 py-2">
                      <textarea
                        rows={2}
                        className="input min-w-[14rem] py-1 text-xs"
                        value={row.analysis}
                        onChange={(event) => updateRow(row.id, { analysis: event.target.value })}
                      />
                    </td>
                    <td data-label="Remove" className="px-3 py-2">
                      <button
                        type="button"
                        className="btn btn-ghost min-h-[32px] px-2 py-1 text-xs text-rose-600 dark:text-rose-400"
                        onClick={() => setRows((current) => current.filter((r) => r.id !== row.id))}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

type FixtureRow = Fixture & {
  id: string;
  selected: boolean;
  bodyOddsRaw: string;
  goalTotalRaw: string;
};

function FixturesPanel() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [fixtures, setFixtures] = useState<FixtureRow[]>([]);
  const [meta, setMeta] = useState<SourceMeta | null>(null);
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

  const fetchMutation = useMutation({
    mutationFn: () => api.get<FixturesResult>('/api/matches/today'),
    onSuccess: (data) => {
      setFixtures(
        data.fixtures.map((fixture) => ({
          ...fixture,
          id: nextRowId(),
          selected: false,
          bodyOddsRaw: '',
          goalTotalRaw: '',
        }))
      );
      setMeta({ provider: data.provider, usedFallback: data.usedFallback, notes: data.notes });
      setMessage(null);
      setError(null);
    },
    onError: (err) => setError((err as Error).message),
  });

  const publishMutation = useMutation({
    mutationFn: (items: FixtureRow[]) =>
      api.post<{ count: number }>('/api/predictions/import/auto-publish', {
        items: items.map((fixture) => {
          const bodyOddsRaw = normalizeMyanmarOddsRaw(fixture.bodyOddsRaw);
          const goalTotalRaw = normalizeMyanmarOddsRaw(fixture.goalTotalRaw);
          if (fixture.bodyOddsRaw.trim() && !bodyOddsRaw) {
            throw new Error(t('import.fixtures.invalidOdds', { value: fixture.bodyOddsRaw }));
          }
          if (fixture.goalTotalRaw.trim() && !goalTotalRaw) {
            throw new Error(t('import.fixtures.invalidOdds', { value: fixture.goalTotalRaw }));
          }
          return {
            league: fixture.league,
            homeTeam: fixture.homeTeam,
            awayTeam: fixture.awayTeam,
            kickoff: fixture.kickoff,
            bodyOddsRaw: bodyOddsRaw ?? '',
            goalTotalRaw: goalTotalRaw ?? '',
            bodySelection: 'HOME',
            goalTotalSide: 'OVER',
          };
        }),
      }),
    onSuccess: (data, items) => {
      const published = new Set(items.map((item) => item.id));
      setFixtures((current) =>
        current.map((fixture) =>
          published.has(fixture.id)
            ? { ...fixture, selected: false, bodyOddsRaw: '', goalTotalRaw: '' }
            : fixture
        )
      );
      setMessage(t('import.fixtures.published', { count: data.count }));
      setError(null);
      invalidate();
    },
    onError: (err) => setError((err as Error).message),
  });

  const updateRow = (id: string, patch: Partial<FixtureRow>) => {
    setFixtures((current) =>
      current.map((fixture) => (fixture.id === id ? { ...fixture, ...patch } : fixture))
    );
  };

  const selected = fixtures.filter((fixture) => fixture.selected);
  const selectedWithOdds = selected.filter(
    (fixture) => fixture.bodyOddsRaw.trim() || fixture.goalTotalRaw.trim()
  );
  const allSelected = fixtures.length > 0 && selected.length === fixtures.length;

  const handlePublish = () => {
    if (!selected.length) {
      setError(t('import.fixtures.noSelection'));
      return;
    }
    if (!selectedWithOdds.length) {
      setError(t('import.fixtures.noOdds'));
      return;
    }
    setError(null);
    publishMutation.mutate(selectedWithOdds);
  };

  return (
    <div className="space-y-4">
      <div className="card space-y-3 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold">{t('import.fixtures.title')}</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {t('import.fixtures.subtitle')}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => fetchMutation.mutate()}
            disabled={fetchMutation.isPending}
          >
            {fetchMutation.isPending
              ? t('import.fixtures.fetching')
              : t('import.fixtures.fetch')}
          </button>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {t('import.fixtures.oddsHint')} {t('import.fixtures.sideHint')}
        </p>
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

      {fixtures.length === 0 ? (
        <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          {t('import.fixtures.empty')}
        </p>
      ) : (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-lg font-bold">{t('import.fixtures.match')}</h3>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handlePublish}
              disabled={publishMutation.isPending || !selected.length}
            >
              <SparklesIcon className="h-4 w-4" />
              {publishMutation.isPending
                ? t('import.fixtures.publishing')
                : t('import.fixtures.publish')}
            </button>
          </div>

          <SourceNote meta={meta} />

          <div className="card overflow-x-auto md:overflow-visible">
            <table className="table-stack w-full text-sm">
              <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-semibold">
                    <input
                      type="checkbox"
                      className="h-4 w-4"
                      checked={allSelected}
                      onChange={(event) =>
                        setFixtures((current) =>
                          current.map((fixture) => ({
                            ...fixture,
                            selected: event.target.checked,
                          }))
                        )
                      }
                    />
                  </th>
                  <th className="px-4 py-3 font-semibold">{t('import.fixtures.match')}</th>
                  <th className="px-4 py-3 font-semibold">{t('import.fixtures.kickoff')}</th>
                  <th className="px-4 py-3 font-semibold">{t('import.fixtures.body')}</th>
                  <th className="px-4 py-3 font-semibold">{t('import.fixtures.goal')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {fixtures.map((fixture) => (
                  <tr key={fixture.id}>
                    <td data-label="Select" className="px-4 py-3">
                      <input
                        type="checkbox"
                        className="h-4 w-4"
                        checked={fixture.selected}
                        onChange={(event) =>
                          updateRow(fixture.id, { selected: event.target.checked })
                        }
                      />
                    </td>
                    <td data-label={t('import.fixtures.match')} className="px-4 py-3">
                      <p className="font-medium">
                        {fixture.homeTeam} vs {fixture.awayTeam}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {fixture.league}
                      </p>
                    </td>
                    <td data-label={t('import.fixtures.kickoff')} className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">
                      {formatDate(fixture.kickoff)}
                    </td>
                    <td data-label={t('import.fixtures.body')} className="px-4 py-3">
                      <input
                        className="input w-24 py-1 text-xs"
                        placeholder="1 -80"
                        value={fixture.bodyOddsRaw}
                        onChange={(event) =>
                          updateRow(fixture.id, { bodyOddsRaw: event.target.value })
                        }
                      />
                    </td>
                    <td data-label={t('import.fixtures.goal')} className="px-4 py-3">
                      <input
                        className="input w-24 py-1 text-xs"
                        placeholder="2 +95"
                        value={fixture.goalTotalRaw}
                        onChange={(event) =>
                          updateRow(fixture.id, { goalTotalRaw: event.target.value })
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

export function AdminImportPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'bulk' | 'fixtures'>('bulk');

  const tabClass = (active: boolean) =>
    `whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-semibold transition ${
      active
        ? 'bg-brand-600 text-white'
        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
    }`;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-bold">{t('admin.import')}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t('admin.import.subtitle')}</p>
      </div>

      <div className="flex gap-1 overflow-x-auto pb-1">
        <button type="button" className={tabClass(tab === 'bulk')} onClick={() => setTab('bulk')}>
          {t('admin.import.bulkTab')}
        </button>
        <button
          type="button"
          className={tabClass(tab === 'fixtures')}
          onClick={() => setTab('fixtures')}
        >
          {t('admin.import.fixturesTab')}
        </button>
      </div>

      {tab === 'bulk' ? <BulkImportPanel /> : <FixturesPanel />}
    </div>
  );
}
