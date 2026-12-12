import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../contexts/I18nContext';

interface LoginForm {
  email: string;
  password: string;
}

export function LoginPage() {
  const { t } = useI18n();
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginForm>();

  const from = (location.state as { from?: string } | null)?.from;

  const onSubmit = async (data: LoginForm) => {
    setError(null);
    try {
      const user = await login(data.email, data.password);
      navigate(user.role === 'ADMIN' ? '/admin' : from ?? '/', { replace: true });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="container-page flex justify-center">
      <div className="card w-full max-w-md p-6 sm:p-8">
        <h1 className="text-2xl font-extrabold tracking-tight">{t('auth.login.title')}</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {t('auth.login.subtitle')}
        </p>

        <form className="mt-6 space-y-4" onSubmit={handleSubmit(onSubmit)}>
          <div>
            <label className="label" htmlFor="email">
              {t('auth.email')}
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              placeholder={t('auth.emailPlaceholder')}
              className="input"
              {...register('email', { required: true })}
            />
            {errors.email && <p className="field-error">{t('auth.email')}</p>}
          </div>

          <div>
            <label className="label" htmlFor="password">
              {t('auth.password')}
            </label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              placeholder={t('auth.passwordPlaceholder')}
              className="input"
              {...register('password', { required: true })}
            />
            {errors.password && <p className="field-error">{t('auth.password')}</p>}
          </div>

          {error && <p className="field-error">{error}</p>}

          <button type="submit" className="btn btn-primary min-h-[44px] w-full" disabled={isSubmitting}>
            {isSubmitting ? t('common.loading') : t('auth.loginButton')}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-slate-500 dark:text-slate-400">
          {t('auth.noAccount')}{' '}
          <Link to="/register" className="font-semibold text-brand-600 dark:text-brand-400">
            {t('nav.register')}
          </Link>
        </p>
      </div>
    </div>
  );
}
