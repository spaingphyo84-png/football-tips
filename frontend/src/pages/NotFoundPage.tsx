import { Link } from 'react-router-dom';
import { useI18n } from '../contexts/I18nContext';

export function NotFoundPage() {
  const { t } = useI18n();

  return (
    <div className="container-page py-20 text-center">
      <p className="text-6xl font-extrabold tracking-tight text-brand-600 dark:text-brand-400">404</p>
      <h1 className="mt-4 text-2xl font-bold">{t('notfound.title')}</h1>
      <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{t('notfound.subtitle')}</p>
      <Link to="/" className="btn btn-primary mt-6">
        {t('notfound.cta')}
      </Link>
    </div>
  );
}
