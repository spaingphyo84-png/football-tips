import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type {
  HistoryPrediction,
  InternationalOneXTwoOdds,
  MarketWinRates,
  StatsResult,
} from '../api/types';
import { ResultBadge } from '../components/Badge';
import { ErrorState, Spinner } from '../components/Spinner';
import { StatsPanel } from '../components/StatsPanel';
import { useI18n } from '../contexts/I18nContext';
import { formatDateShort, formatPercent, formatUnits } from '../utils/format';

interface HistoryResponse {
  predictions: HistoryPrediction[];
  marketWinRates?: MarketWinRates;
  canViewFull?: boolean;
}

type HistoryFilter = 'all' | 'vip' | 'doubleChance' | 'btts' | 'myanmarOdds';

const FILTERS: Array<{ key: HistoryFilter; labelKey: string }> = [
  { key: 'all', labelKey: 'history.filter.all' },
  { key: 'vip', labelKey: 'history.filter.vip' },
  { key: 'doubleChance', labelKey: 'history.filter.doubleChance' },
  { key: 'btts', labelKey: 'history.filter.btts' },
  { key: 'myanmarOdds', labelKey: 'history.filter.myanmarOdds' },
];

function hasMyanmarOddsMarket(row: HistoryPrediction): boolean {
  return (
    Boolean(row.bodyOddsRaw || row.goalTotalRaw) ||
    row.tipType === 'ASIAN_HANDICAP' ||
    row.tipType === 'OVER' ||
    row.tipType === 'UNDER'
  );
}

function myanmarWinRate(rows: HistoryPrediction[]): number {
  let wins = 0;
  let decisive = 0;
  for (const row of rows) {
    if (row.resultStatus === 'WIN' || row.resultStatus === 'HALF_WIN') {
      wins += 1;
      decisive += 1;
    } else if (row.resultStatus === 'LOSS' || row.resultStatus === 'HALF_LOSS' || row.resultStatus === 'PUSH') {
      decisive += 1;
    }
  }
  return decisive > 0 ? wins / decisive : 0;
}

function computeLocalWinRates(rows: HistoryPrediction[]): MarketWinRates {
  const vipRows = rows.filter((row) => row.isVip || row.isFree === false);
  const dcGraded = rows.filter((row) => typeof row.doubleChanceHit === 'boolean');
  const bttsGraded = rows.filter((row) => typeof row.bttsHit === 'boolean');
  const dcHits = dcGraded.filter((row) => row.doubleChanceHit === true).length;
  const bttsHits = bttsGraded.filter((row) => row.bttsHit === true).length;

  return {
    all: myanmarWinRate(rows),
    vip: myanmarWinRate(vipRows),
    doubleChance: dcGraded.length > 0 ? dcHits / dcGraded.length : 0,
    btts: bttsGraded.length > 0 ? bttsHits / bttsGraded.length : 0,
    myanmarOdds: myanmarWinRate(rows.filter(hasMyanmarOddsMarket)),
  };
}

function shortDoubleChance(value?: string | null): string {
  if (!value) return '';
  const upper = value.toUpperCase().trim();
  if (upper === '1X' || /\b1\s*X\b/.test(upper) || upper.includes('HOME OR DRAW')) return '1X';
  if (upper === 'X2' || /\bX\s*2\b/.test(upper) || upper.includes('DRAW OR AWAY')) return 'X2';
  if (upper === '12' || /\b12\b/.test(upper) || upper.includes('HOME OR AWAY')) return '12';
  return value.trim();
}

function shortBtts(value?: string | null): string {
  if (!value) return '';
  const lower = value.trim().toLowerCase();
  if (lower.startsWith('yes') || lower === 'gg') return 'Yes';
  if (lower.startsWith('no') || lower === 'ng') return 'No';
  return value.trim();
}

function shortHtFt(value?: string | null): string {
  if (!value) return '';
  const match = value.replace(/\s+/g, '').match(/([12X])\/([12X])/i);
  return match ? `${match[1].toUpperCase()}/${match[2].toUpperCase()}` : value.trim();
}

function internationalOddsFor(row: HistoryPrediction): InternationalOneXTwoOdds | null {
  const source = row.internationalOdds ?? row.odds1x2 ?? null;
  const home = source?.home ?? row.homeOdds;
  const draw = source?.draw ?? row.drawOdds;
  const away = source?.away ?? row.awayOdds;
  if (
    typeof home !== 'number' ||
    typeof draw !== 'number' ||
    typeof away !== 'number' ||
    !(home > 1) ||
    !(draw > 1) ||
    !(away > 1)
  ) {
    return null;
  }
  return { home, draw, away };
}

function SpecialMarketBadge({
  label,
  hit,
  highlighted,
  title,
}: {
  label: string;
  hit?: boolean | null;
  highlighted?: boolean;
  title?: string;
}) {
  const tone =
    hit === true
      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
      : hit === false
        ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
        : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200';

  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold ${tone} ${
        highlighted
          ? 'ring-2 ring-brand-500 dark:ring-brand-400'
          : 'ring-1 ring-inset ring-slate-200/70 dark:ring-slate-700/70'
      }`}
    >
      <span>{label}</span>
      {hit === true && <span aria-label="won">✅</span>}
      {hit === false && <span aria-label="lost">❌</span>}
    </span>
  );
}

export function HistoryPage() {
  const { t } = useI18n();
  const [activeFilter, setActiveFilter] = useState<HistoryFilter>('all');

  const statsQuery = useQuery({
    queryKey: ['stats'],
    queryFn: () => api.get<StatsResult>('/api/predictions/stats'),
  });

  const historyQuery = useQuery({
    queryKey: ['history'],
    queryFn: () => api.get<HistoryResponse>('/api/predictions/history'),
  });

  const allRows = useMemo(() => historyQuery.data?.predictions ?? [], [historyQuery.data?.predictions]);
  const winRates = useMemo(() => computeLocalWinRates(allRows), [allRows]);

  const filteredRows = useMemo(() => {
    switch (activeFilter) {
      case 'vip':
        return allRows.filter((row) => row.isVip || !row.isFree);
      case 'doubleChance':
        return allRows.filter((row) => Boolean(row.doubleChance || row.specialDoubleChance));
      case 'btts':
        return allRows.filter((row) => Boolean(row.btts || row.specialBtts));
      case 'myanmarOdds':
        return allRows.filter(hasMyanmarOddsMarket);
      case 'all':
      default:
        return allRows;
    }
  }, [allRows, activeFilter]);

  const leagueRows = Object.entries(statsQuery.data?.byLeague ?? {}).sort(
    (a, b) => b[1].settled - a[1].settled
  );

  return (
    <div className="container-page space-y-8 sm:space-y-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          {t('history.title')}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t('history.subtitle')}</p>
      </header>

      {statsQuery.isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : statsQuery.isError || !statsQuery.data ? (
        <ErrorState
          message={(statsQuery.error as Error)?.message ?? t('common.error')}
          onRetry={() => void statsQuery.refetch()}
        />
      ) : (
        <StatsPanel stats={statsQuery.data.overall} />
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-bold tracking-tight">{t('history.byLeague')}</h2>
        {leagueRows.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('common.empty')}
          </p>
        ) : (
          <div className="card overflow-x-auto md:overflow-visible">
            <table className="table-stack w-full text-sm">
              <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-semibold">{t('history.league')}</th>
                  <th className="px-4 py-3 font-semibold">{t('stats.settled')}</th>
                  <th className="px-4 py-3 font-semibold">{t('stats.wins')}</th>
                  <th className="px-4 py-3 font-semibold">{t('stats.losses')}</th>
                  <th className="px-4 py-3 font-semibold">{t('stats.winRate')}</th>
                  <th className="px-4 py-3 font-semibold">{t('stats.roi')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {leagueRows.map(([league, bucket]) => (
                  <tr key={league}>
                    <td data-label={t('history.league')} className="px-4 py-3 font-medium">{league}</td>
                    <td data-label={t('stats.settled')} className="px-4 py-3">{bucket.settled}</td>
                    <td data-label={t('stats.wins')} className="px-4 py-3 text-brand-600 dark:text-brand-400">{bucket.wins}</td>
                    <td data-label={t('stats.losses')} className="px-4 py-3 text-rose-600 dark:text-rose-400">{bucket.losses}</td>
                    <td data-label={t('stats.winRate')} className="px-4 py-3">{formatPercent(bucket.winRate)}</td>
                    <td data-label={t('stats.roi')} className="px-4 py-3">{formatPercent(bucket.roi)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold tracking-tight">{t('history.recent')}</h2>
          {!historyQuery.isLoading && allRows.length > 0 && (
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t('stats.winRate')}: {formatPercent(winRates[activeFilter])}
            </span>
          )}
        </div>

        {!historyQuery.isLoading && !historyQuery.isError && allRows.length > 0 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Market filters">
            {FILTERS.map((filter) => {
              const active = activeFilter === filter.key;
              return (
                <button
                  key={filter.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setActiveFilter(filter.key)}
                  className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition sm:text-sm ${
                    active
                      ? 'border-brand-600 bg-brand-600 text-white shadow-sm'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:bg-brand-50/40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-brand-700'
                  }`}
                >
                  <span>{t(filter.labelKey)}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300'
                    }`}
                  >
                    {formatPercent(winRates[filter.key])}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {historyQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : historyQuery.isError ? (
          <ErrorState
            message={(historyQuery.error as Error)?.message ?? t('common.error')}
            onRetry={() => void historyQuery.refetch()}
          />
        ) : allRows.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('history.empty')}
          </p>
        ) : filteredRows.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('history.filterEmpty')}
          </p>
        ) : (
          <div className="card overflow-x-auto md:overflow-visible">
            <table className="table-stack w-full text-sm">
              <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-semibold">{t('history.date')}</th>
                  <th className="px-4 py-3 font-semibold">{t('admin.predictions.league')}</th>
                  <th className="px-4 py-3 font-semibold">{t('history.match')}</th>
                  <th className="px-4 py-3 font-semibold">{t('history.pickMarkets')}</th>
                  <th className="px-4 py-3 font-semibold">{t('history.predictedVsActual')}</th>
                  <th className="px-4 py-3 font-semibold">{t('prediction.result')}</th>
                  <th className="px-4 py-3 font-semibold">{t('prediction.profit')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredRows.map((row) => {
                  const intlOdds = internationalOddsFor(row);
                  const actualHome = row.actualHomeGoals ?? row.match.homeScore;
                  const actualAway = row.actualAwayGoals ?? row.match.awayScore;
                  const hasScore = actualHome != null && actualAway != null;
                  const winner: 'H' | 'D' | 'A' | null = !hasScore
                    ? null
                    : actualHome > actualAway
                      ? 'H'
                      : actualHome < actualAway
                        ? 'A'
                        : 'D';

                  const bestType =
                    row.bestSpecialMarket ?? row.bestSpecialMarketType ?? 'DOUBLE_CHANCE';
                  const dcShort = shortDoubleChance(row.doubleChance || row.specialDoubleChance);
                  const bttsShort = shortBtts(row.btts || row.specialBtts);
                  const htFtShort = shortHtFt(row.htFt || row.specialHtFt);
                  const probs = row.impliedProbabilities;

                  const oddsChips: Array<{ key: 'H' | 'D' | 'A'; label: string; value: number; prob?: number }> = intlOdds
                    ? [
                        { key: 'H', label: '1', value: intlOdds.home, prob: probs?.home },
                        { key: 'D', label: 'X', value: intlOdds.draw, prob: probs?.draw },
                        { key: 'A', label: '2', value: intlOdds.away, prob: probs?.away },
                      ]
                    : [];

                  return (
                    <tr key={row.id}>
                      <td data-label={t('history.date')} className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">
                        {formatDateShort(row.publishedAt)}
                      </td>
                      <td data-label={t('admin.predictions.league')} className="px-4 py-3">{row.match.league}</td>
                      <td data-label={t('history.match')} className="px-4 py-3">
                        <span className="font-medium">{row.match.homeTeam}</span>
                        <span className="text-slate-400"> vs </span>
                        <span className="font-medium">{row.match.awayTeam}</span>
                      </td>
                      <td data-label={t('history.pickMarkets')} className="px-4 py-3 align-top">
                        <div className="flex min-w-0 flex-1 flex-col items-end gap-2.5 text-right md:min-w-[250px] md:items-start md:text-left">
                          <div className="w-full space-y-1">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                              {t('history.myanmarPickLabel')}
                            </div>
                            {row.tip ? (
                              <div className="text-sm font-semibold text-slate-900 dark:text-white">{row.tip}</div>
                            ) : row.locked ? (
                              <div>
                                <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                                  🔒 {t('prediction.locked')} · VIP
                                </span>
                              </div>
                            ) : (
                              <div className="text-sm text-slate-400">—</div>
                            )}

                            {(row.bodyOddsRaw || row.goalTotalRaw) && (
                              <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300 md:justify-start">
                                {row.bodyOddsRaw && (
                                  <span className="inline-flex items-center gap-1">
                                    <span className="font-medium text-slate-500 dark:text-slate-400">
                                      {t('history.bodyLabel')}:
                                    </span>
                                    <span className="font-semibold">{row.bodyOddsRaw}</span>
                                    {row.bodySelection && (
                                      <span className="text-slate-500 dark:text-slate-400">
                                        ({t(`pick.${row.bodySelection}`)})
                                      </span>
                                    )}
                                  </span>
                                )}
                                {row.goalTotalRaw && (
                                  <span className="inline-flex items-center gap-1">
                                    <span className="font-medium text-slate-500 dark:text-slate-400">
                                      {t('history.goalTotalLabel')}:
                                    </span>
                                    <span className="font-semibold">{row.goalTotalRaw}</span>
                                    {row.goalTotalSide && (
                                      <span className="text-slate-500 dark:text-slate-400">
                                        ({t(`pick.${row.goalTotalSide}`)})
                                      </span>
                                    )}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          {intlOdds && (
                            <div className="w-full max-w-[240px] space-y-1">
                              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                                {t('history.intlOdds')}
                              </div>
                              <div className="grid grid-cols-3 gap-1.5">
                                {oddsChips.map((chip) => {
                                  const isWinner = winner === chip.key;
                                  const probText =
                                    typeof chip.prob === 'number' ? formatPercent(chip.prob) : null;
                                  const labelText =
                                    chip.key === 'H' ? t('pick.HOME') : chip.key === 'D' ? t('pick.DRAW') : t('pick.AWAY');
                                  const sourceText = row.internationalOddsSource
                                    ? t(`history.oddsSource.${row.internationalOddsSource}`)
                                    : t('history.intlOdds');
                                  const title = `${labelText}: ${chip.value.toFixed(2)}${
                                    probText ? ` (${probText})` : ''
                                  } · ${sourceText}`;
                                  return (
                                    <div
                                      key={chip.key}
                                      title={title}
                                      className={`flex flex-col items-center rounded-md px-1.5 py-1 leading-tight ${
                                        isWinner
                                          ? 'bg-emerald-100 font-bold text-emerald-800 ring-1 ring-emerald-300 dark:bg-emerald-900/50 dark:text-emerald-200 dark:ring-emerald-700'
                                          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'
                                      }`}
                                    >
                                      <span className="text-[10px] opacity-75">{chip.label}</span>
                                      <span className="text-xs font-semibold tabular-nums">
                                        {chip.value.toFixed(2)}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-end gap-1.5 md:justify-start">
                            {dcShort && (
                              <SpecialMarketBadge
                                label={`DC: ${dcShort}`}
                                hit={row.doubleChanceHit}
                                highlighted={
                                  bestType === 'DOUBLE_CHANCE' || activeFilter === 'doubleChance'
                                }
                              />
                            )}
                            {bttsShort && (
                              <SpecialMarketBadge
                                label={`BTTS: ${bttsShort}`}
                                hit={row.bttsHit}
                                highlighted={bestType === 'BTTS' || activeFilter === 'btts'}
                              />
                            )}
                            {htFtShort && (
                              <SpecialMarketBadge
                                label={`HT/FT: ${htFtShort}`}
                                hit={row.htFtHit}
                                highlighted={bestType === 'HT_FT'}
                                title={
                                  row.halfTimeHomeGoals != null && row.halfTimeAwayGoals != null
                                    ? `HT ${row.halfTimeHomeGoals} - ${row.halfTimeAwayGoals}`
                                    : undefined
                                }
                              />
                            )}
                          </div>
                        </div>
                      </td>
                      <td data-label={t('history.predictedVsActual')} className="px-4 py-3">
                        <div className="font-semibold">{row.predictedScore ?? '—'}</div>
                        {hasScore && (
                          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            {t('history.actual')}: {actualHome} - {actualAway}
                          </div>
                        )}
                      </td>
                      <td data-label={t('prediction.result')} className="px-4 py-3">
                        <ResultBadge status={row.resultStatus} />
                      </td>
                      <td data-label={t('prediction.profit')} className="px-4 py-3 font-semibold">{formatUnits(row.profitUnits)}</td>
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
