import type { PaymentStatus, ResultStatus, Role } from '../api/types';
import { useI18n } from '../contexts/I18nContext';

const resultStyles: Record<ResultStatus, string> = {
  WIN: 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300',
  HALF_WIN: 'bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300',
  LOSS: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  HALF_LOSS: 'bg-rose-50 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300',
  PUSH: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  VOID: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  PENDING: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

export function ResultBadge({ status }: { status: ResultStatus }) {
  const { t } = useI18n();
  return <span className={`badge ${resultStyles[status]}`}>{t(`result.${status}`)}</span>;
}

const paymentStyles: Record<PaymentStatus, string> = {
  APPROVED: 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300',
  REJECTED: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  PENDING: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
};

export function PaymentBadge({ status }: { status: PaymentStatus }) {
  const { t } = useI18n();
  return <span className={`badge ${paymentStyles[status]}`}>{t(`payment.${status}`)}</span>;
}

const roleStyles: Record<Role, string> = {
  ADMIN: 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300',
  VIP: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  FREE: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

export function RoleBadge({ role }: { role: Role }) {
  return <span className={`badge ${roleStyles[role]}`}>{role}</span>;
}
