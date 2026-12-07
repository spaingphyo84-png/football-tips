import { Outlet } from 'react-router-dom';
import { useI18n } from '../contexts/I18nContext';
import { BallIcon } from './icons';
import { Navbar } from './Navbar';

export function Layout() {
  const { t } = useI18n();
  const year = new Date().getFullYear();

  return (
    <div className="flex min-h-screen flex-col">
      <Navbar />
      <main className="flex-1 py-8">
        <Outlet />
      </main>
      <footer className="border-t border-slate-200 bg-white/60 py-8 dark:border-slate-800 dark:bg-slate-950/60">
        <div className="container-page flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <span className="rounded-lg bg-brand-600 p-1 text-white">
              <BallIcon className="h-4 w-4" />
            </span>
            <div>
              <p className="text-sm font-bold">{t('brand.name')}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">{t('brand.tagline')}</p>
            </div>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 sm:text-right">
            <p>{t('footer.disclaimer')}</p>
            <p className="mt-1">
              © {year} {t('brand.name')}. {t('footer.rights')}
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
