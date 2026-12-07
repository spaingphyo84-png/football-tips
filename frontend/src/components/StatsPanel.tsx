import type { StatsBucket } from '../api/types';
import { useI18n } from '../contexts/I18nContext';
import { formatPercent, formatUnits } from '../utils/format';

export function StatsPanel({ stats }: { stats: StatsBucket }) {
  const { t } = useI18n();

  const items = [
    { label: t('stats.totalTips'), value: String(stats.total), accent: false },
    { label: t('stats.winRate'), value: formatPercent(stats.winRate), accent: true },
    { label: t('stats.roi'), value: formatPercent(stats.roi), accent: true },
    { label: t('stats.profit'), value: formatUnits(stats.profitUnits), accent: true },
  ];

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="card p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {item.label}
          </p>
          <p
            className={`mt-1 text-2xl font-extrabold tracking-tight ${
              item.accent ? 'text-brand-600 dark:text-brand-400' : 'text-slate-900 dark:text-white'
            }`}
          >
            {item.value}
          </p>
        </div>
      ))}
    </div>
  );
}
