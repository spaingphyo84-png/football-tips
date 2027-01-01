import { Link } from 'react-router-dom';
import type { Prediction, PredictionTeaser } from '../api/types';
import { useI18n } from '../contexts/I18nContext';
import { formatDate, formatUnits } from '../utils/format';
import { ResultBadge } from './Badge';
import { KickoffStatusPill } from './KickoffStatusPill';
import { LockIcon } from './icons';

function pickSide(prediction: Prediction | PredictionTeaser): 'HOME' | 'AWAY' | 'OVER' | 'UNDER' | 'DRAW' | null {
  if (prediction.tipType === 'DOUBLE_CHANCE') return null;
  if (prediction.tipType === 'OVER' || prediction.goalTotalSide === 'OVER') return 'OVER';
  if (prediction.tipType === 'UNDER' || prediction.goalTotalSide === 'UNDER') return 'UNDER';
  if (prediction.tipType === 'DRAW') return 'DRAW';
  if (prediction.tipType === 'AWAY_WIN') return 'AWAY';
  if (prediction.tipType === 'HOME_WIN') return 'HOME';
  if (prediction.tipType === 'ASIAN_HANDICAP' || prediction.tipType === 'BTTS_YES' || prediction.tipType === 'BTTS_NO') {
    if (prediction.bodySelection === 'AWAY') return 'AWAY';
    if (prediction.bodySelection === 'HOME') return 'HOME';
  }
  return null;
}

type SpecialBest = 'DOUBLE_CHANCE' | 'BTTS' | 'HT_FT';
function parseScore(score: unknown): { home: number; away: number } | null {
  const m = String(score ?? '').trim().match(/(\d+)\s*[-:]\s*(\d+)/);
  if (!m) return null;
  return { home: Number(m[1]), away: Number(m[2]) };
}
function normDc(v: unknown): '1X' | 'X2' | '12' | null {
  const s = String(v ?? '').toUpperCase();
  if (/\b1\s*X\b/.test(s) || s.includes('HOME OR DRAW')) return '1X';
  if (/\bX\s*2\b/.test(s) || s.includes('DRAW OR AWAY')) return 'X2';
  if (/\b12\b/.test(s) || s.includes('HOME OR AWAY')) return '12';
  return null;
}
function normBtts(v: unknown): 'Yes' | 'No' | null {
  const s = String(v ?? '').toUpperCase();
  if (/\bYES\b/.test(s) || /\bGG\b/.test(s)) return 'Yes';
  if (/\bNO\b/.test(s) || /\bNG\b/.test(s)) return 'No';
  return null;
}
function normHt(v: unknown): string | null {
  const s = String(v ?? '').toUpperCase().replace(/\s+/g, '');
  const m = s.match(/([12X])\/([12X])/);
  return m ? `${m[1]}/${m[2]}` : null;
}
function reconcileSpecialMarkets(prediction: any) {
  const score = parseScore(prediction.predictedScore);
  const fav = prediction.bodySelection === 'AWAY' ? 'AWAY' : 'HOME';
  let dc = normDc(prediction.specialDoubleChance) ?? normDc(prediction.bestSpecialMarketPick) ?? (fav === 'AWAY' ? 'X2' : '1X');
  let btts = normBtts(prediction.specialBtts) ?? normBtts(prediction.bestSpecialMarketPick) ?? 'No';
  let htft = normHt(prediction.specialHtFt) ?? normHt(prediction.bestSpecialMarketPick) ?? (fav === 'AWAY' ? 'X/2' : '1/1');
  let best: SpecialBest = (prediction.bestSpecialMarketType === 'BTTS' || prediction.bestSpecialMarketType === 'HT_FT' || prediction.bestSpecialMarketType === 'DOUBLE_CHANCE')
    ? prediction.bestSpecialMarketType
    : 'DOUBLE_CHANCE';

  if (score) {
    const { home, away } = score;
    btts = home > 0 && away > 0 ? 'Yes' : 'No';
    if (home > away) dc = '1X';
    else if (away > home) dc = 'X2';
    else dc = fav === 'AWAY' ? 'X2' : '1X';

    if (home > away) htft = home >= 2 && away === 0 ? '1/1' : 'X/1';
    else if (away > home) htft = away >= 2 && home === 0 ? '2/2' : 'X/2';
    else htft = home === 0 && away === 0 ? 'X/X' : '1/X';

    const goalDiff = Math.abs(home - away);
    const total = home + away;
    const dominant = goalDiff >= 2 && Math.min(home, away) === 0 && (Math.max(home, away) === 2 || Math.max(home, away) === 3);
    if (best === 'HT_FT' && dominant && Number(prediction.confidence ?? 0) >= 90) best = 'HT_FT';
    else if (goalDiff === 0) best = btts === 'Yes' ? 'BTTS' : 'DOUBLE_CHANCE';
    else if (goalDiff >= 2) best = 'DOUBLE_CHANCE';
    else if (total >= 3 && btts === 'Yes') best = 'BTTS';
    else best = 'DOUBLE_CHANCE';
  }
  return { dc, btts, htft, best };
}

export function PredictionCard({
  prediction,
}: {
  prediction: Prediction | PredictionTeaser;
}) {
  const { t } = useI18n();
  const { match } = prediction;
  const locked = prediction.locked;
  const hasResult = 'resultStatus' in prediction;
  const isFree = 'isFree' in prediction ? prediction.isFree : false;
  const isBanker =
    !isFree &&
    (('isBanker' in prediction && prediction.isBanker === true) ||
      ('isSuperBanker' in prediction && prediction.isSuperBanker === true));
  const side = pickSide(prediction);
  const finalScore =
    match.status === 'FINISHED'
      ? match.finalScore?.trim() ||
        (match.homeScore != null && match.awayScore != null
          ? `${match.homeScore} - ${match.awayScore}`
          : null)
      : null;

  return (
    <article
      className={`card flex min-w-0 flex-col gap-4 p-4 transition hover:-translate-y-0.5 hover:shadow-lg sm:p-5 ${
        isBanker ? 'banker-card' : ''
      }`}
    >
      {isBanker && <div className="banker-badge">{t('prediction.banker')}</div>}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <span className="max-w-full truncate rounded-md bg-slate-100 px-2 py-0.5 dark:bg-slate-800">
              {match.league}
            </span>
            <span className="whitespace-nowrap">{formatDate(match.kickoff)}</span>
            <KickoffStatusPill
              kickoff={match.kickoff}
              status={match.status}
              resultStatus={'resultStatus' in prediction ? prediction.resultStatus : undefined}
            />
          </div>
          <h3 className="mt-2 text-base font-bold leading-snug tracking-tight sm:text-lg">
            <span className="break-words">{match.homeTeam}</span>{' '}
            <span className="font-normal text-slate-400">vs</span>{' '}
            <span className="break-words">{match.awayTeam}</span>
            {finalScore && (
              <span className="ml-2 rounded-md bg-slate-900 px-2 py-0.5 text-sm font-extrabold text-white dark:bg-white dark:text-slate-900">
                {finalScore}
              </span>
            )}
          </h3>
        </div>
        <span
          className={`badge shrink-0 ${
            isFree
              ? 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300'
              : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
          }`}
        >
          {isFree ? t('prediction.free') : t('prediction.vip')}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {!locked && side && (
          <span
            className={`badge font-bold ${
              side === 'HOME'
                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                : side === 'AWAY'
                  ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300'
                  : side === 'OVER'
                    ? 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300'
                    : side === 'UNDER'
                      ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300'
                      : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
            }`}
          >
            {t(`pick.${side}`)}
          </span>
        )}
        <span className="badge bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          {t(`tipType.${prediction.tipType}`)}
        </span>
        {locked && typeof prediction.confidence === 'number' && (
          <span className="badge bg-amber-100 font-bold text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
            {prediction.confidence}% Confidence 🔥
          </span>
        )}
        {!locked && prediction.bodyOddsRaw && (
          <span className="badge bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
            {t('prediction.bodyOdds')}: {prediction.bodyOddsRaw}
            {prediction.bodySelection ? ` (${t(`pick.${prediction.bodySelection}`)})` : ''}
          </span>
        )}
        {!locked && prediction.goalTotalRaw && (
          <span className="badge bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300">
            {t('prediction.goalTotal')}: {prediction.goalTotalRaw}
            {prediction.goalTotalSide ? ` (${t(`pick.${prediction.goalTotalSide}`)})` : ''}
          </span>
        )}
        {hasResult && <ResultBadge status={prediction.resultStatus} />}
      </div>

      {(() => {
        const special = reconcileSpecialMarkets(prediction as any);
        const items = [
          { key: 'DOUBLE_CHANCE' as const, label: 'Double Chance', value: special.dc },
          { key: 'BTTS' as const, label: 'BTTS', value: special.btts },
          { key: 'HT_FT' as const, label: 'HT / FT', value: special.htft },
        ];

        return (
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Special Markets
            </p>
            <div className="grid grid-cols-3 gap-2">
              {items.map((item) => {
                const isBest = special.best === item.key;
                return (
                  <div
                    key={item.key}
                    className={`relative rounded-lg border px-2 py-2 text-center ${
                      isBest
                        ? 'border-amber-400/80 bg-amber-50 shadow-[0_0_0_1px_rgba(251,191,36,0.35),0_8px_20px_-12px_rgba(245,158,11,0.9)] dark:border-amber-500/60 dark:bg-amber-950/20'
                        : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/60'
                    }`}
                  >
                    {isBest && (
                      <span className="absolute -top-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-amber-500 px-1.5 py-0.5 text-[9px] font-bold text-white shadow">
                        ★ BEST
                      </span>
                    )}
                    <p className="text-[10px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      {item.label}
                    </p>
                    <p className={`mt-1 text-sm font-bold ${locked ? 'select-none blur-sm filter text-slate-500' : isBest ? 'text-amber-700 dark:text-amber-300' : 'text-slate-800 dark:text-slate-100'}`}>
                      {locked ? (item.key === 'DOUBLE_CHANCE' ? '1X' : item.key === 'BTTS' ? 'Yes' : '1/1') : item.value}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      <div>
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium text-slate-600 dark:text-slate-300">
            {t('prediction.confidence')}
          </span>
          <span className="font-semibold">
            {prediction.confidence != null ? `${prediction.confidence}%` : t('prediction.vip')}
          </span>
        </div>
        <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div
            className="h-full rounded-full bg-gradient-to-r from-amber-400 to-brand-500"
            style={{
              width: `${Math.max(0, Math.min(100, prediction.confidence ?? 65))}%`,
            }}
          />
        </div>
      </div>

      <div className="relative overflow-hidden rounded-xl bg-slate-50 p-4 dark:bg-slate-950/60">
        <div className={locked ? 'select-none blur-md filter' : ''}>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {t('prediction.tip')}
          </p>
          {locked ? (
            <>
              <p className="mt-1 text-base font-bold text-slate-700 dark:text-slate-200">Home Team -1.0</p>
              <p className="mt-1 text-sm font-medium text-slate-500">Recommended: Home handicap pick</p>
              <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {t('prediction.predictedScore')}: <span className="text-sm font-bold text-slate-700 dark:text-slate-200">2 - 0</span>
              </p>
            </>
          ) : (
            <>
              <p className="mt-1 text-base font-bold text-brand-700 dark:text-brand-400">
                {prediction.tip}
              </p>
              {'recommendedPick' in prediction && prediction.recommendedPick && (
                <p className="mt-1 text-sm font-medium text-slate-600 dark:text-slate-300">
                  {prediction.recommendedPick}
                </p>
              )}
              {'predictedScore' in prediction && prediction.predictedScore && (
                <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  {t('prediction.predictedScore')}:{' '}
                  <span className="text-sm font-bold text-slate-700 dark:text-slate-200">
                    {prediction.predictedScore}
                  </span>
                </p>
              )}
            </>
          )}
        </div>
        {locked && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/30 px-4 text-center backdrop-blur-[2px] dark:bg-slate-950/30">
            <div className="rounded-full bg-amber-500/90 p-2 text-white shadow">
              <LockIcon className="h-4 w-4" />
            </div>
            <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
              {t('vip.card.lockedTitle')}
            </p>
          </div>
        )}
      </div>

      <div className="relative overflow-hidden rounded-xl">
        <div className={locked ? 'select-none blur-md filter' : ''}>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {t('prediction.analysis')}
          </p>
          {locked ? (
            <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              ဤပွဲအတွက် အိမ်ရှင်အသင်းသည် ပိုမိုအားသာပြီး ဂိုးပိုင်းခြားနိုင်ခြေ မြင့်မားပါသည်။ မြန်မာ odds အရ တန်ဖိုးရှိသော ရွေးချယ်မှုဖြစ်သည်။
            </p>
          ) : (
            <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              {prediction.analysis}
            </p>
          )}
        </div>
        {locked && (
          <div className="absolute inset-x-0 bottom-0 top-5 rounded-xl bg-gradient-to-t from-white/70 to-transparent dark:from-slate-900/60" />
        )}
      </div>

      {hasResult && prediction.profitUnits != null && (
        <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-sm dark:border-slate-800">
          <span className="text-slate-500 dark:text-slate-400">{t('prediction.profit')}</span>
          <span className="font-semibold">{formatUnits(prediction.profitUnits)}</span>
        </div>
      )}

      {locked && (
        <Link to="/subscribe" className="btn btn-primary w-full">
          <LockIcon className="h-4 w-4" />
          {t('vip.card.lockedCta')}
        </Link>
      )}
    </article>
  );
}
