import { Link, Outlet } from 'react-router-dom';
import { useI18n } from '../contexts/I18nContext';
import { useAuth } from '../contexts/AuthContext';
import { BallIcon } from './icons';
import { Navbar } from './Navbar';

function VipExpiryBanner() {
  const { user } = useAuth();
  const { t } = useI18n();
  if (!user || !user.vipActive || !user.vipExpiresAt) return null;
  const msLeft = new Date(user.vipExpiresAt).getTime() - Date.now();
  if (msLeft <= 0 || msLeft > 48 * 60 * 60 * 1000) return null;
  const hoursLeft = Math.max(1, Math.ceil(msLeft / (60 * 60 * 1000)));
  return (
    <div className="border-b border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
      <div className="container-page flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
        <p>{t('vip.expiringSoon', { hours: hoursLeft })}</p>
        <Link to="/subscribe" className="font-semibold underline underline-offset-2">
          {t('vip.renewNow')}
        </Link>
      </div>
    </div>
  );
}

export function Layout() {
  const { t } = useI18n();
  const year = new Date().getFullYear();

  return (
    <div className="flex min-h-screen flex-col overflow-x-hidden">
      <Navbar />
      <VipExpiryBanner />
      <main className="flex-1 overflow-x-hidden py-6 sm:py-8">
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
