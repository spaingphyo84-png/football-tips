import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import type { Role, User } from '../../api/types';
import { RoleBadge } from '../../components/Badge';
import { ErrorState, Spinner } from '../../components/Spinner';
import { useI18n } from '../../contexts/I18nContext';
import { formatDate } from '../../utils/format';

interface UsersResponse {
  users: User[];
}

const ROLES: Role[] = ['FREE', 'VIP', 'ADMIN'];

function RoleSelect({
  user,
  onChange,
  disabled,
}: {
  user: User;
  onChange: (id: string, role: Role) => void;
  disabled: boolean;
}) {
  const [role, setRole] = useState<Role>(user.role);

  return (
    <select
      className="input py-1.5 text-xs"
      value={role}
      disabled={disabled}
      onChange={(event) => {
        const next = event.target.value as Role;
        setRole(next);
        onChange(user.id, next);
      }}
    >
      {ROLES.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

function ExtendVipControls({
  user,
  onExtend,
  disabled,
}: {
  user: User;
  onExtend: (id: string, days: number) => void;
  disabled: boolean;
}) {
  const [customDays, setCustomDays] = useState('');

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {[1, 3, 7].map((days) => (
        <button
          key={days}
          type="button"
          className="btn btn-secondary !px-2 !py-1 text-xs"
          disabled={disabled}
          onClick={() => onExtend(user.id, days)}
        >
          +{days}d
        </button>
      ))}
      <input
        type="number"
        min={1}
        max={3650}
        className="input w-20 !py-1 text-xs"
        placeholder="Days"
        value={customDays}
        onChange={(e) => setCustomDays(e.target.value)}
      />
      <button
        type="button"
        className="btn btn-primary !px-2 !py-1 text-xs"
        disabled={disabled || !customDays}
        onClick={() => {
          const days = Number(customDays);
          if (Number.isFinite(days) && days > 0) {
            onExtend(user.id, Math.round(days));
            setCustomDays('');
          }
        }}
      >
        Add
      </button>
    </div>
  );
}

export function AdminUsersPage() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const usersQuery = useQuery({
    queryKey: ['adminUsers'],
    queryFn: () => api.get<UsersResponse>('/api/users'),
  });

  const roleMutation = useMutation({
    mutationFn: ({ id, role }: { id: string; role: Role }) =>
      api.patch(`/api/users/${id}/role`, { role }),
    onSuccess: () => {
      setMessage(t('admin.users.updated'));
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['adminUsers'] });
    },
    onError: (err) => setError((err as Error).message),
  });

  const extendMutation = useMutation({
    mutationFn: ({ id, days }: { id: string; days: number }) =>
      api.patch(`/api/users/${id}/vip-extend`, { days }),
    onSuccess: (_data, vars) => {
      setMessage(`VIP extended by ${vars.days} day(s).`);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['adminUsers'] });
    },
    onError: (err) => setError((err as Error).message),
  });

  const users = usersQuery.data?.users ?? [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold">{t('admin.users')}</h2>
        <span className="text-sm text-slate-500 dark:text-slate-400">
          {users.length} {t('admin.overview.users').toLowerCase()}
        </span>
      </div>

      {message && (
        <p className="rounded-xl bg-brand-50 p-3 text-sm font-medium text-brand-700 dark:bg-brand-900/30 dark:text-brand-300">
          {message}
        </p>
      )}
      {error && (
        <p className="rounded-xl bg-rose-50 p-3 text-sm font-medium text-rose-700 dark:bg-rose-900/30 dark:text-rose-300">
          {error}
        </p>
      )}

      {usersQuery.isLoading ? (
        <div className="flex justify-center py-10">
          <Spinner className="h-8 w-8" />
        </div>
      ) : usersQuery.isError ? (
        <ErrorState
          message={(usersQuery.error as Error)?.message ?? t('common.error')}
          onRetry={() => void usersQuery.refetch()}
        />
      ) : users.length === 0 ? (
        <p className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          {t('admin.users.empty')}
        </p>
      ) : (
        <div className="card overflow-x-auto md:overflow-visible">
          <table className="table-stack w-full text-sm">
            <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3 font-semibold">{t('admin.users.email')}</th>
                <th className="px-4 py-3 font-semibold">{t('admin.users.role')}</th>
                <th className="px-4 py-3 font-semibold">{t('admin.users.vipUntil')}</th>
                <th className="px-4 py-3 font-semibold">{t('payment.date')}</th>
                <th className="px-4 py-3 font-semibold">{t('admin.users.changeRole')}</th>
                <th className="px-4 py-3 font-semibold">Extend VIP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {users.map((user) => (
                <tr key={user.id}>
                  <td data-label={t('admin.users.email')} className="px-4 py-3 font-medium">{user.email}</td>
                  <td data-label={t('admin.users.role')} className="px-4 py-3">
                    <RoleBadge role={user.role} />
                  </td>
                  <td data-label={t('admin.users.vipUntil')} className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">
                    {user.vipExpiresAt ? formatDate(user.vipExpiresAt) : '—'}
                  </td>
                  <td data-label={t('payment.date')} className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">
                    {user.createdAt ? formatDate(user.createdAt) : '—'}
                  </td>
                  <td data-label={t('admin.users.changeRole')} className="px-4 py-3">
                    <RoleSelect
                      user={user}
                      disabled={roleMutation.isPending || extendMutation.isPending}
                      onChange={(id, role) => roleMutation.mutate({ id, role })}
                    />
                  </td>
                  <td data-label="Extend VIP" className="px-4 py-3">
                    <ExtendVipControls
                      user={user}
                      disabled={roleMutation.isPending || extendMutation.isPending}
                      onExtend={(id, days) => extendMutation.mutate({ id, days })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
