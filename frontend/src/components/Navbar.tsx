import { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../contexts/I18nContext';
import { useTheme } from '../contexts/ThemeContext';
import { BallIcon, CloseIcon, MenuIcon, MoonIcon, SunIcon } from './icons';

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-lg px-3 py-2 text-sm font-medium transition ${
    isActive
      ? 'text-brand-600 dark:text-brand-400'
      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
  }`;

const adminLinkClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-lg px-3 py-2 text-sm font-bold transition ${
    isActive
      ? 'bg-amber-500 text-white shadow-sm'
      : 'bg-amber-100 text-amber-800 hover:bg-amber-200 dark:bg-amber-900/40 dark:text-amber-300 dark:hover:bg-amber-900/60'
  }`;

export function Navbar() {
  const { t, language, toggleLanguage } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { user, logout, isAdmin } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  const close = () => setOpen(false);

  const links = [
    { to: '/', label: t('nav.home') },
    { to: '/history', label: t('nav.history') },
    { to: '/subscribe', label: t('nav.pricing') },
  ];

  const handleLogout = () => {
    logout();
    close();
    navigate('/');
  };

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/70 bg-white/80 backdrop-blur dark:border-slate-800/70 dark:bg-slate-950/80">
      <div className="container-page flex h-16 items-center justify-between gap-2">
        <Link to="/" className="flex items-center gap-2" onClick={close}>
          <span className="rounded-xl bg-brand-600 p-1.5 text-white">
            <BallIcon className="h-5 w-5" />
          </span>
          <span className="text-lg font-extrabold tracking-tight">{t('brand.name')}</span>
        </Link>

        <nav className="hidden items-center gap-1 md:flex">
          {links.map((link) => (
            <NavLink key={link.to} to={link.to} className={linkClass} end={link.to === '/'}>
              {link.label}
            </NavLink>
          ))}
          {isAdmin && (
            <NavLink to="/admin" className={adminLinkClass}>
              {t('nav.dashboard')}
            </NavLink>
          )}
        </nav>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={toggleLanguage}
            className="btn btn-ghost px-2.5 py-2 text-xs font-bold"
            aria-label="Toggle language"
          >
            {language === 'en' ? 'မြန်မာ' : 'EN'}
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            className="btn btn-ghost p-2"
            aria-label={t('theme.toggle')}
          >
            {theme === 'dark' ? (
              <SunIcon className="h-5 w-5" />
            ) : (
              <MoonIcon className="h-5 w-5" />
            )}
          </button>

          <div className="hidden items-center gap-1 md:flex">
            {user ? (
              <>
                <NavLink to="/account" className={linkClass}>
                  {t('nav.account')}
                </NavLink>
                <button type="button" onClick={handleLogout} className="btn btn-ghost">
                  {t('nav.logout')}
                </button>
              </>
            ) : (
              <>
                <Link to="/login" className="btn btn-ghost">
                  {t('nav.login')}
                </Link>
                <Link to="/register" className="btn btn-primary">
                  {t('nav.register')}
                </Link>
              </>
            )}
          </div>

          <button
            type="button"
            className="btn btn-ghost p-2 md:hidden"
            onClick={() => setOpen((value) => !value)}
            aria-label="Menu"
          >
            {open ? <CloseIcon className="h-5 w-5" /> : <MenuIcon className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {open && (
        <div className="border-t border-slate-200 dark:border-slate-800 md:hidden">
          <div className="container-page flex flex-col gap-1 py-3">
            {links.map((link) => (
              <NavLink
                key={link.to}
                to={link.to}
                className={linkClass}
                end={link.to === '/'}
                onClick={close}
              >
                {link.label}
              </NavLink>
            ))}
            {isAdmin && (
              <NavLink to="/admin" className={adminLinkClass} onClick={close}>
                {t('nav.dashboard')}
              </NavLink>
            )}
            <div className="mt-2 flex flex-col gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
              {user ? (
                <>
                  <NavLink to="/account" className={linkClass} onClick={close}>
                    {t('nav.account')}
                  </NavLink>
                  <button type="button" onClick={handleLogout} className="btn btn-secondary">
                    {t('nav.logout')}
                  </button>
                </>
              ) : (
                <>
                  <Link to="/login" className="btn btn-secondary" onClick={close}>
                    {t('nav.login')}
                  </Link>
                  <Link to="/register" className="btn btn-primary" onClick={close}>
                    {t('nav.register')}
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
