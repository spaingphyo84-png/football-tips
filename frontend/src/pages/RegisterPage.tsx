import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../contexts/I18nContext';

interface RegisterForm {
  email: string;
  password: string;
  confirmPassword: string;
}

export function RegisterPage() {
  const { t } = useI18n();
  const { register: signUp } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<RegisterForm>();

  const onSubmit = async (data: RegisterForm) => {
    setError(null);
    try {
      await signUp(data.email, data.password);
      navigate('/', { replace: true });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="container-page flex justify-center">
      <div className="card w-full max-w-md p-6 sm:p-8">
        <h1 className="text-2xl font-extrabold tracking-tight">{t('auth.register.title')}</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {t('auth.register.subtitle')}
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
              autoComplete="new-password"
              placeholder={t('auth.passwordPlaceholder')}
              className="input"
              {...register('password', {
                required: true,
                minLength: 8,
              })}
            />
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {t('auth.passwordHint')}
            </p>
            {errors.password && <p className="field-error">{t('auth.passwordHint')}</p>}
          </div>

          <div>
            <label className="label" htmlFor="confirmPassword">
              {t('auth.password')}
            </label>
            <input
              id="confirmPassword"
              type="password"
              autoComplete="new-password"
              placeholder={t('auth.passwordPlaceholder')}
              className="input"
              {...register('confirmPassword', {
                required: true,
                validate: (value) => value === getValues('password'),
              })}
            />
            {errors.confirmPassword && <p className="field-error">{t('common.error')}</p>}
          </div>

          {error && <p className="field-error">{error}</p>}

          <button type="submit" className="btn btn-primary min-h-[44px] w-full" disabled={isSubmitting}>
            {isSubmitting ? t('common.loading') : t('auth.registerButton')}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-slate-500 dark:text-slate-400">
          {t('auth.haveAccount')}{' '}
          <Link to="/login" className="font-semibold text-brand-600 dark:text-brand-400">
            {t('nav.login')}
          </Link>
        </p>
      </div>
    </div>
  );
}
