import { useI18n } from '../contexts/I18nContext';

export interface LeagueOption {
  name: string;
  count: number;
}

export function LeagueFilterBar({
  leagues,
  totalCount,
  selected,
  onSelect,
}: {
  leagues: LeagueOption[];
  totalCount: number;
  selected: string;
  onSelect: (league: string) => void;
}) {
  const { t } = useI18n();
  if (totalCount === 0) return null;

  const options: LeagueOption[] = [
    { name: 'ALL', count: totalCount },
    ...leagues,
  ];

  return (
    <div className="card space-y-2 p-3 sm:p-4" role="group" aria-label={t('home.leagueFilter.title')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          {t('home.leagueFilter.title')}
        </p>
        <span className="text-xs text-slate-400 dark:text-slate-500">
          {selected === 'ALL' ? t('home.leagueFilter.all') : selected}
        </span>
      </div>
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {options.map((option) => {
          const active = selected === option.name;
          return (
            <button
              key={option.name}
              type="button"
              onClick={() => onSelect(option.name)}
              aria-pressed={active}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                active
                  ? 'border-brand-500 bg-brand-600 text-white shadow-sm'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-brand-300 hover:text-brand-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-brand-500 dark:hover:text-brand-300'
              }`}
            >
              {option.name === 'ALL' ? t('home.leagueFilter.all') : option.name}
              <span className={`ml-1.5 ${active ? 'text-white/80' : 'text-slate-400 dark:text-slate-500'}`}>
                {option.count}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
