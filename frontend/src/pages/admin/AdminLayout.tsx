import { NavLink, Outlet } from 'react-router-dom';
import { useI18n } from '../../contexts/I18nContext';

const tabs = [
  { to: '/admin', key: 'admin.overview', end: true },
  { to: '/admin/predictions', key: 'admin.predictions', end: false },
  { to: '/admin/matches', key: 'admin.matches', end: false },
  { to: '/admin/payments', key: 'admin.payments', end: false },
  { to: '/admin/users', key: 'admin.users', end: false },
];

const tabClass = ({ isActive }: { isActive: boolean }) =>
  `whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-semibold transition ${
    isActive
      ? 'bg-brand-600 text-white'
      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
  }`;

export function AdminLayout() {
  const { t } = useI18n();

  return (
    <div className="container-page space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">{t('admin.title')}</h1>
      </header>

      <nav className="flex gap-1 overflow-x-auto pb-1">
        {tabs.map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.end} className={tabClass}>
            {t(tab.key)}
          </NavLink>
        ))}
      </nav>

      <Outlet />
    </div>
  );
}
