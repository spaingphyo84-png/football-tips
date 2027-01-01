import { Link } from 'react-router-dom';
import type { DailyCombo, DailyComboLeg } from '../api/types';
import { useI18n } from '../contexts/I18nContext';
import { LockIcon, SparklesIcon, TrophyIcon } from './icons';
import { formatDate } from '../utils/format';

interface DailyComboBannerProps {
  combo?: DailyCombo | null;
}

function buildSlots(combo: DailyCombo): DailyComboLeg[] {
  const slots: DailyComboLeg[] = [];
  for (let index = 1; index <= 3; index += 1) {
    const existing = combo.legs.find((leg) => leg.index === index);
    if (existing) {
      slots.push(existing);
    } else {
      slots.push({
        index,
        locked: false,
        placeholder: true,
        predictionId: null,
        isFree: null,
        league: null,
        homeTeam: null,
        awayTeam: null,
        kickoff: null,
        market: null,
        code: null,
        tipType: null,
        decimalOdds: null,
        probability: null,
        pickLabel: null,
      });
    }
  }
  return slots;
}

export function DailyComboBanner({ combo }: DailyComboBannerProps) {
  const { t } = useI18n();
  if (!combo) return null;

  const slots = buildSlots(combo);

  return (
    <section
      aria-label={t('home.combo.title')}
      data-testid="daily-combo-banner"
      className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-emerald-950 via-emerald-900 to-slate-950 p-5 text-white shadow-xl ring-1 ring-emerald-400/20 sm:p-7"
    >
      <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl" />
      <div className="relative space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 px-3 py-1 text-xs font-bold tracking-wide text-amber-300 ring-1 ring-amber-300/30">
              <TrophyIcon className="h-3.5 w-3.5" />
              {t('home.combo.badge')}
            </span>
            <h2 className="text-xl font-extrabold tracking-tight sm:text-2xl">
              {t('home.combo.title')}
            </h2>
            <p className="text-xs text-emerald-100/75 sm:text-sm">{t('home.combo.subtitle')}</p>
          </div>
          {combo.combinedOdds != null && (
            <div className="flex shrink-0 items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 ring-1 ring-white/15">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-100/80">
                  {t('home.combo.combinedOdds')}
                </p>
                <p className="text-3xl font-black leading-tight text-amber-300">
                  {combo.combinedOdds.toFixed(2)}
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          {slots.map((leg) => {
            const legLabel = t('home.combo.leg', { n: leg.index });

            if (leg.locked) {
              return (
                <div
                  key={leg.index}
                  data-testid={`daily-combo-leg-${leg.index}`}
                  data-locked="true"
                  className="flex flex-col justify-between space-y-3 rounded-2xl border border-amber-400/40 bg-gradient-to-b from-amber-500/15 to-amber-500/5 p-4 shadow-inner"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold text-amber-200">
                      <span>
                        {legLabel} · {t('home.combo.vipBanker')}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200 ring-1 ring-amber-300/30">
                        <LockIcon className="h-3 w-3" />
                        VIP
                      </span>
                    </div>

                    <div
                      data-testid="daily-combo-leg-3-blurred"
                      className="relative flex min-h-[124px] flex-col items-center justify-center overflow-hidden rounded-xl bg-slate-950/60 px-3 py-5 ring-1 ring-amber-400/15"
                    >
                      <div
                        aria-hidden="true"
                        className="pointer-events-none flex select-none flex-col items-center gap-2.5 blur-md"
                      >
                        <div className="h-3.5 w-36 rounded-full bg-emerald-200/40" />
                        <div className="h-2.5 w-24 rounded-full bg-emerald-100/25" />
                        <div className="mt-1 h-8 w-44 rounded-lg bg-amber-300/40" />
                      </div>
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/20">
                        <span className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-amber-400/20 text-amber-300 shadow-lg ring-1 ring-amber-300/50 backdrop-blur-sm">
                          <LockIcon className="h-5 w-5" />
                        </span>
                      </div>
                    </div>

                    <p className="text-[11px] leading-relaxed text-amber-100/80">
                      {t('home.combo.lockedHint')}
                    </p>
                  </div>
                  <Link
                    to="/subscribe"
                    data-testid="daily-combo-unlock-cta"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-3 py-2.5 text-sm font-extrabold text-slate-950 shadow-lg shadow-amber-500/10 transition hover:bg-amber-300"
                  >
                    <LockIcon className="h-4 w-4" />
                    {t('home.combo.unlockLeg3')}
                  </Link>
                </div>
              );
            }

            if (leg.placeholder || !leg.homeTeam || !leg.awayTeam) {
              return (
                <div
                  key={leg.index}
                  data-testid={`daily-combo-leg-${leg.index}`}
                  className="flex flex-col justify-between space-y-2 rounded-2xl border border-dashed border-white/20 bg-white/5 p-4"
                >
                  <p className="text-xs font-semibold text-emerald-200/80">{legLabel}</p>
                  <p className="py-4 text-center text-sm text-emerald-100/60">
                    {t('home.combo.missingLeg')}
                  </p>
                </div>
              );
            }

            const marketLabel =
              leg.code === '1'
                ? t('tipType.HOME_WIN')
                : leg.code === '2'
                  ? t('tipType.AWAY_WIN')
                  : t('home.combo.dcLabel');

            return (
              <div
                key={leg.index}
                data-testid={`daily-combo-leg-${leg.index}`}
                className="flex flex-col justify-between space-y-3 rounded-2xl border border-emerald-300/20 bg-white/10 p-4 backdrop-blur-sm"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-emerald-200">
                    <span>{legLabel}</span>
                    {leg.kickoff && (
                      <span className="text-[11px] font-normal text-emerald-100/60">
                        {formatDate(leg.kickoff)}
                      </span>
                    )}
                  </div>
                  {leg.league && (
                    <p className="truncate text-[11px] text-emerald-100/60">{leg.league}</p>
                  )}
                  <p className="text-sm font-bold leading-snug text-white">
                    {leg.homeTeam} <span className="text-emerald-300/70">vs</span> {leg.awayTeam}
                  </p>
                </div>

                <div className="flex items-center justify-between rounded-xl bg-emerald-950/60 px-3 py-2.5 ring-1 ring-emerald-400/20">
                  <div className="flex items-center gap-2">
                    <span className="rounded-lg bg-emerald-400 px-2 py-1 text-sm font-black text-slate-950">
                      {leg.code}
                    </span>
                    <span className="text-xs font-semibold text-emerald-50">{marketLabel}</span>
                  </div>
                  <span className="text-sm font-extrabold text-amber-300">
                    {leg.decimalOdds != null ? leg.decimalOdds.toFixed(2) : '-'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-100/75">
          <span className="inline-flex items-center gap-1.5">
            <SparklesIcon className="h-3.5 w-3.5 text-emerald-300" />
            {combo.combinedProbability != null
              ? t('home.combo.hitChance', {
                  rate: Math.round(combo.combinedProbability * 100),
                })
              : t('home.combo.subtitle')}
          </span>
          {combo.combinedOdds != null && (
            <span className="font-semibold text-amber-200 sm:hidden">
              {t('home.combo.combinedOdds')}: {combo.combinedOdds.toFixed(2)}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
