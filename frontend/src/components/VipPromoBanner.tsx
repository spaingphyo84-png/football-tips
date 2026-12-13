import { Link } from 'react-router-dom';
import { useI18n } from '../contexts/I18nContext';
import { LockIcon, SparklesIcon } from './icons';

interface Props {
  vipCount: number;
  superBankerCount?: number;
  maxVipConfidence: number;
  vipWinRate?: number;
  vipWinStreak?: number;
  last5Wins?: number;
  last5Settled?: number;
  canViewFull: boolean;
}

export function VipPromoBanner({
  vipCount,
  superBankerCount = 0,
  maxVipConfidence,
  vipWinRate,
  vipWinStreak,
  last5Wins,
  last5Settled,
  canViewFull,
}: Props) {
  const { t } = useI18n();
  if (vipCount <= 0) return null;

  return (
    <div className="relative overflow-hidden rounded-2xl border border-amber-300/60 bg-gradient-to-r from-amber-500 via-yellow-400 to-emerald-500 p-[1px] shadow-lg">
      <div className="relative overflow-hidden rounded-[15px] bg-slate-950/90 px-4 py-5 text-white backdrop-blur sm:px-7">
        <div className="absolute -right-10 -top-10 h-32 w-32 rounded-full bg-amber-400/20 blur-2xl" />
        <div className="absolute -bottom-10 left-10 h-32 w-32 rounded-full bg-emerald-400/20 blur-2xl" />
        <div className="relative flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="inline-flex items-center gap-2 rounded-full bg-amber-400/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-amber-200 sm:text-xs">
              <SparklesIcon className="h-4 w-4" />
              {t('vip.banner.badge')}
            </div>
            <p className="inline-flex rounded-lg bg-rose-500/20 px-3 py-1.5 text-sm font-extrabold text-amber-200 ring-1 ring-rose-400/40">
              {t('vip.banner.discount')}
            </p>
            <h3 className="text-lg font-extrabold leading-snug sm:text-2xl">
              🔥 {t('vip.banner.title', { count: vipCount, superCount: superBankerCount, confidence: Math.round(maxVipConfidence) })}
            </h3>
            <p className="text-sm leading-relaxed text-slate-200/90">{t('vip.banner.subtitle')}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              {typeof vipWinRate === 'number' && vipWinRate > 0 && (
                <span className="badge bg-emerald-400/20 text-emerald-200 ring-1 ring-emerald-400/30">
                  🏆 {t('vip.banner.winRate', { rate: Math.round(vipWinRate * 100) })}
                </span>
              )}
              {typeof vipWinStreak === 'number' && vipWinStreak >= 2 && (
                <span className="badge bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/30">
                  🔥 {t('vip.banner.streak', { count: vipWinStreak })}
                </span>
              )}
              {typeof last5Wins === 'number' && typeof last5Settled === 'number' && last5Settled > 0 && (
                <span className="badge bg-white/10 text-slate-100 ring-1 ring-white/15">
                  🏆 {t('vip.banner.last5', { wins: last5Wins, total: last5Settled })}
                </span>
              )}
              <span className="badge bg-white/10 text-slate-100 ring-1 ring-white/15">
                {t('vip.banner.socialProof')}
              </span>
            </div>
          </div>
          {!canViewFull && (
            <Link
              to="/subscribe"
              className="btn min-h-[44px] w-full shrink-0 bg-gradient-to-r from-amber-400 to-yellow-300 text-slate-950 shadow-lg hover:from-amber-300 hover:to-yellow-200 md:w-auto"
            >
              <LockIcon className="h-4 w-4" />
              {t('vip.banner.cta')}
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
