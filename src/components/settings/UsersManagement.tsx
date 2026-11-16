import { LockedBadge } from './LockedBadge';
import React, { useEffect, useMemo, useState } from 'react';
import { Ban, KeyRound, LogOut, Pencil, RotateCcw, Search, ShieldCheck, ShieldOff, Smartphone, UserX } from 'lucide-react';
import { cn } from '../../lib/utils';
import { toast } from 'sonner';
import { SidePanel } from '../ui/SidePanel';
import { ConfirmModal } from '../ui/ConfirmModal';
import { AppSelect } from '../ui/AppSelect';
import { DataTableControls } from '../ui/DataTableControls';
import { Skeleton, TableSkeleton } from '../ui/Skeleton';
import { EmptyState } from '../ui/EmptyState';
import { RowActionsMenu, type RowActionItem } from '../ui/RowActionsMenu';
import { useSessionStorageCachedResource } from '../../hooks/useSessionStorageCachedResource';
import { RolesPanel } from './RolesPanel';
import { DepartmentsPanel } from './DepartmentsPanel';
import { formalName, staffLabel } from '../../lib/staffName';
import { UserAvatar } from '../ui/UserAvatar';
import { roleDisplayName } from '../../lib/roleDisplay';
import { useControlPanelAccess } from '../../context/ControlPanelAccessContext';

const MENU_KEY = 'settings:users';

type Role = {
  id: number;
  name: string;
  description?: string | null;
  is_active?: number;
  /** Role reaches the Evaluation Queue — its users get an Assessment level. */
  has_assessment_queue?: boolean;
  /** Role reaches the Approval Queue (Account Officer) — it has Level 1 / Level 2 too. */
  has_approval_queue?: boolean;
};

type AccountStatus = 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';

type UserRow = {
  id: number;
  username: string;
  email: string | null;
  /** Staff: the "AO - Jane_IP" label (see lib/staffName.ts). */
  full_name: string | null;
  first_name?: string | null;
  middle_name?: string | null;
  last_name?: string | null;
  /** "Jane I. Pineda" */
  formal_name?: string | null;
  avatar_version?: string | null;
  is_active: number;
  status?: AccountStatus;
  is_locked?: boolean;
  locked_until?: string | null;
  totp_enabled?: number;
  created_at?: string | null;
  updated_at?: string | null;
  roles: { id: number; name: string; description?: string | null }[];
  /** 1 = Level 1 (manager), 2 = Level 2 (evaluator). */
  assessment_level?: number;
  /** File Maintenance → Departments (dbo.department). */
  department_id?: number | null;
  department_name?: string | null;
};

type Department = { id: number; code: string | null; name: string };

type UsersRolesData = {
  users: UserRow[];
  roles: Role[];
  departments: Department[];
};

function api(path: string) {
  return path;
}

// Locator accounts get their own page (LocatorUsersManagement) with its own
// table — this page is for staff (Admin/Officer/other) accounts only, so
// Locator-role users and the Locator role option are filtered out here.
function isLocatorRoleName(name: string) {
  return String(name || '').trim().toUpperCase() === 'PROPONENT';
}

export function UsersManagement({
  navigate,
}: {
  /** Optional — passed through to RolesPanel for its "Configure in Control
   * Panel" nudge after creating a role; omitting it just drops that link. */
  navigate?: (to: string, opts?: { replace?: boolean }) => void;
} = {}) {
  const { fullAccess, crudPermissions } = useControlPanelAccess();
  const perm = crudPermissions[MENU_KEY] || { can_add: false, can_edit: false, can_delete: false };
  const canAdd = fullAccess || perm.can_add;
  const canEdit = fullAccess || perm.can_edit;
  const canDelete = fullAccess || perm.can_delete;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [confirmDeactivateId, setConfirmDeactivateId] = useState<number | null>(null);
  const [confirmReactivateId, setConfirmReactivateId] = useState<number | null>(null);
  const [confirmSuspendId, setConfirmSuspendId] = useState<number | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<number | null>(null);
  const [confirmResetPasswordId, setConfirmResetPasswordId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [pageSize, setPageSize] = useState(20);
  const [page, setPage] = useState(1);

  const { data: usersRoles, isLoading, isRevalidating, refresh } = useSessionStorageCachedResource<UsersRolesData>({
    cacheKey: 'ciac.users_roles.v4',
    ttlMs: 5 * 60 * 1000, // 5 minutes
    fetcher: async () => {
      setError(null);
      const [uRes, rRes, dRes] = await Promise.all([
        fetch(api('/api/users'), { credentials: 'include' }),
        fetch(api('/api/roles'), { credentials: 'include' }),
        fetch(api('/api/users/departments'), { credentials: 'include' }),
      ]);
      // Departments only fill a dropdown — the page still works without them.
      const dJson = await dRes.json().catch(() => ({}));

      const uJson = await uRes.json();
      const rJson = await rRes.json();

      if (!uRes.ok) throw new Error(uJson?.message || 'Failed to load users');
      if (!rRes.ok) throw new Error(rJson?.message || 'Failed to load roles');

      return {
        users: (uJson.data || []).map((u: any) => ({
          ...u,
          is_active: Number(u?.is_active) ? 1 : 0,
          totp_enabled: Number(u?.totp_enabled) ? 1 : 0,
        })),
        roles: rJson.data || [],
        departments: dRes.ok && Array.isArray(dJson?.data) ? dJson.data : [],
      };
    },
    onError: (e) => {
      const message = e instanceof Error ? e.message : 'Failed to load data';
      setError(message);
      toast.error(message);
    },
  });

  // Mirrors LocatorUsersManagement's "exactly one role" check: a genuine
  // locator account only ever holds the single Locator role, so that's what
  // "is a locator, not staff" should mean here too. Matching "holds Locator
  // among possibly several roles" would incorrectly hide a multi-role staff
  // account (e.g. admin also holding Proponent, for the dashboard
  // role-preview switcher) from its own User Management list.
  const userRows = (Array.isArray(usersRoles?.users) ? usersRoles.users : []).filter(
    (u) => !((u.roles || []).length === 1 && isLocatorRoleName(u.roles[0].name))
  );
  const roles = (usersRoles?.roles ?? []).filter((r) => !isLocatorRoleName(r.name));

  const [form, setForm] = useState({
    username: '',
    email: '',
    first_name: '',
    middle_name: '',
    last_name: '',
    role_id: '',
    assessment_level: '2',
    department_id: '',
  });

  const stats = useMemo(() => {
    const active = userRows.filter((u) => u.is_active === 1).length;
    const suspended = userRows.filter((u) => u.status === 'SUSPENDED').length;
    const inactive = userRows.filter((u) => u.is_active === 0).length;
    return { active, suspended, inactive, total: userRows.length };
  }, [userRows]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return userRows;
    return userRows.filter((u) => {
      const roleStr = u.roles?.length ? u.roles.map((r) => roleDisplayName(r.name)).join(', ') : '';
      const statusStr = u.status === 'SUSPENDED' ? 'suspended' : u.is_active === 1 ? 'active' : 'deactivated inactive';
      return (
        (u.username || '').toLowerCase().includes(q) ||
        (u.full_name || '').toLowerCase().includes(q) ||
        (u.formal_name || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        roleStr.toLowerCase().includes(q) ||
        statusStr.includes(q)
      );
    });
  }, [userRows, searchQuery]);

  const totalPages = useMemo(() => {
    const count = Math.max(1, Math.ceil(filteredUsers.length / Math.max(1, pageSize)));
    return count;
  }, [filteredUsers.length, pageSize]);

  const pagedUsers = useMemo(() => {
    const safePage = Math.min(Math.max(1, page), totalPages);
    const start = (safePage - 1) * pageSize;
    return filteredUsers.slice(start, start + pageSize);
  }, [filteredUsers, page, pageSize, totalPages]);

  const showingRange = useMemo(() => {
    if (filteredUsers.length === 0) return { from: 0, to: 0 };
    const safePage = Math.min(Math.max(1, page), totalPages);
    const from = (safePage - 1) * pageSize + 1;
    const to = Math.min(filteredUsers.length, safePage * pageSize);
    return { from, to };
  }, [filteredUsers.length, page, pageSize, totalPages]);

  const visiblePageNumbers = useMemo(() => {
    const current = Math.min(Math.max(1, page), totalPages);
    const start = Math.max(1, current - 1);
    const end = Math.min(totalPages, start + 2);
    const adjustedStart = Math.max(1, end - 2);
    return Array.from({ length: end - adjustedStart + 1 }, (_, i) => adjustedStart + i);
  }, [page, totalPages]);

  const roleOptions = useMemo(
    () => roles.map((r) => ({ value: String(r.id), label: roleDisplayName(r.name) })),
    [roles]
  );
  // Level 1 / Level 2 is set per user, for the two departments that have it:
  // BDO (Evaluation Queue) and Account Officer (Approval Queue).
  const roleHasAssessment = (roleId: string) => {
    const role = roles.find((r) => String(r.id) === roleId);
    return Boolean(role?.has_assessment_queue || role?.has_approval_queue);
  };
  const showAssessmentLevel = roleHasAssessment(form.role_id);
  const departmentOptions = useMemo(() => {
    const list = usersRoles?.departments ?? [];
    const opts = list.map((d) => ({ value: String(d.id), label: d.name }));
    // A user still on a department that was deactivated since keeps showing it.
    if (editing?.department_id && !list.some((d) => d.id === editing.department_id)) {
      opts.push({ value: String(editing.department_id), label: editing.department_name || `Department #${editing.department_id}` });
    }
    return opts;
  }, [usersRoles?.departments, editing]);
  // Manager (level 1) or the role itself, e.g. plain "BDO" (level 2).
  const selectedRoleName = roleDisplayName(roles.find((r) => String(r.id) === form.role_id)?.name || '') || 'Officer';
  const levelOptions = [
    { value: '1', label: `${selectedRoleName} - MANAGER (sees all, assigns)` },
    { value: '2', label: `${selectedRoleName} (works on what is assigned to them)` },
  ];

  const canSubmit = useMemo(() => {
    const username = form.username.trim();
    const email = form.email.trim();
    const first = form.first_name.trim();
    const last = form.last_name.trim();
    const roleId = form.role_id;

    if (!username) return false;
    if (!email) return false;
    if (!first || !last) return false;

    // New user: no password here — one is generated and emailed (and
    // Reset password in the row menu sends a new one).
    if (!editing) return Boolean(roleId);

    const originalUsername = (editing.username || '').trim();
    const originalEmail = (editing.email || '').trim();
    const originalParts = [editing.first_name, editing.middle_name, editing.last_name].map((v) => (v || '').trim()).join('|');
    const originalRoleId = editing.roles?.[0]?.id ? String(editing.roles[0].id) : roles[0]?.id ? String(roles[0].id) : '';

    const originalLevel = String(editing.assessment_level === 1 ? 1 : 2);
    const originalDepartment = editing.department_id != null ? String(editing.department_id) : '';

    const hasChanged =
      username !== originalUsername ||
      email !== originalEmail ||
      [first, form.middle_name.trim(), last].join('|') !== originalParts ||
      roleId !== originalRoleId ||
      form.assessment_level !== originalLevel ||
      form.department_id !== originalDepartment;

    return hasChanged;
  }, [editing, form.email, form.first_name, form.middle_name, form.last_name, form.role_id, form.username, form.assessment_level, form.department_id, roles]);

  // Required fields still empty; outlined in red once clicked and left, or all
  // at once when Save is pressed with some missing.
  const stillNeeded = useMemo(() => {
    const need: [string, unknown][] = [
      ['role_id', editing || form.role_id],
      ['username', form.username.trim()],
      ['email', form.email.trim()],
      ['first_name', form.first_name.trim()],
      ['last_name', form.last_name.trim()],
    ];
    return need.filter(([, ok]) => !ok).map(([key]) => key);
  }, [editing, form.role_id, form.username, form.email, form.first_name, form.last_name]);
  const [touchedReq, setTouchedReq] = useState<Record<string, boolean>>({});
  const [showMissing, setShowMissing] = useState(false);
  useEffect(() => {
    if (isCreateOpen) return;
    setTouchedReq({});
    setShowMissing(false);
  }, [isCreateOpen]);
  const reqCtx = useMemo(
    () => ({
      isInvalid: (key: string) => Boolean(showMissing || touchedReq[key]) && stillNeeded.includes(key),
      touch: (key: string) => setTouchedReq((p) => (p[key] ? p : { ...p, [key]: true })),
    }),
    [showMissing, touchedReq, stillNeeded],
  );

  useEffect(() => {
    setPage(1);
  }, [searchQuery, pageSize]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  function openCreate() {
    setEditing(null);
    setForm({
      username: '',
      email: '',
      first_name: '',
      middle_name: '',
      last_name: '',
      role_id: roles[0]?.id ? String(roles[0].id) : '',
      assessment_level: '2',
      department_id: '',
    });
    setIsCreateOpen(true);
  }

  function openEdit(u: UserRow) {
    setIsCreateOpen(true);
    setEditing(u);
    setForm({
      username: u.username || '',
      email: u.email || '',
      first_name: u.first_name || '',
      middle_name: u.middle_name || '',
      last_name: u.last_name || '',
      role_id: u.roles?.[0]?.id ? String(u.roles[0].id) : roles[0]?.id ? String(roles[0].id) : '',
      assessment_level: String(u.assessment_level === 1 ? 1 : 2),
      department_id: u.department_id != null ? String(u.department_id) : '',
    });
  }

  async function save() {
    if (stillNeeded.length) {
      setShowMissing(true);
      const el = document.querySelector<HTMLElement>(`[data-req="${stillNeeded[0]}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
      return;
    }
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      const payload: any = {
        username: form.username.trim(),
        email: form.email.trim(),
        first_name: form.first_name.trim(),
        middle_name: form.middle_name.trim(),
        last_name: form.last_name.trim(),
        role_id: form.role_id ? Number(form.role_id) : null,
        department_id: form.department_id ? Number(form.department_id) : null,
      };
      if (showAssessmentLevel) payload.assessment_level = Number(form.assessment_level);

      if (!payload.username) throw new Error('Username is required');
      if (!payload.email) throw new Error('Email is required');

      const res = await fetch(api(editing ? `/api/users/${editing.id}` : '/api/users'), {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || 'Save failed');

      setIsCreateOpen(false);
      await refresh({ showLoading: false });
      if (editing) toast.success('User updated successfully');
      else if (json?.emailSent) toast.success(json?.message || 'User created — a temporary password was emailed.');
      else toast.warning(json?.message || 'User created, but the email could not be sent.');
    } catch (e: any) {
      const message = e?.message || 'Save failed';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  async function deactivate(id: number) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(api(`/api/users/${id}/deactivate`), {
        method: 'PATCH',
        credentials: 'include',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || 'Deactivate failed');
      await refresh({ showLoading: false });
      toast.success('User deactivated successfully');
      setConfirmDeactivateId(null);
    } catch (e: any) {
      const message = e?.message || 'Deactivate failed';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  async function reactivate(id: number) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(api(`/api/users/${id}/reactivate`), {
        method: 'PATCH',
        credentials: 'include',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || 'Reactivate failed');
      await refresh({ showLoading: false });
      toast.success('User reactivated successfully');
      setConfirmReactivateId(null);
    } catch (e: any) {
      const message = e?.message || 'Reactivate failed';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  /** Distinct from deactivate: an easily-reversed hold, not a long-term
   * closure — both still block login (same status pill treats them
   * differently). */
  async function suspend(id: number) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(api(`/api/users/${id}/suspend`), { method: 'PATCH', credentials: 'include' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || 'Suspend failed');
      await refresh({ showLoading: false });
      toast.success('User suspended');
      setConfirmSuspendId(null);
    } catch (e: any) {
      const message = e?.message || 'Suspend failed';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  async function unsuspend(id: number) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(api(`/api/users/${id}/unsuspend`), { method: 'PATCH', credentials: 'include' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || 'Unsuspend failed');
      await refresh({ showLoading: false });
      toast.success('User reinstated');
    } catch (e: any) {
      const message = e?.message || 'Unsuspend failed';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  /** Forces re-login everywhere without waiting for the JWT's 24h expiry —
   * e.g. after a suspected compromise. */
  async function revokeSessions(id: number) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(api(`/api/users/${id}/revoke-sessions`), { method: 'POST', credentials: 'include' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || 'Failed to revoke sessions');
      toast.success('Active sessions revoked — user must log in again');
      setConfirmRevokeId(null);
    } catch (e: any) {
      const message = e?.message || 'Failed to revoke sessions';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  // A role with the Evaluation Queue (BDO) shows its Managers as such:
  // "BDO - MANAGER" / "BDO", "ACCOUNT OFFICER - MANAGER" / "ACCOUNT OFFICER".
  function userRolesLabel(u: UserRow) {
    if (!u.roles || !u.roles.length) return null;
    const level = u.assessment_level === 1 ? 1 : 2;
    return u.roles
      .map((r) => {
        const name = roleDisplayName(r.name);
        return roleHasAssessment(String(r.id)) && level === 1 ? `${name} - MANAGER` : name;
      })
      .join(', ');
  }

  function renderStatusBadges(u: UserRow) {
    // Locked (wrong passwords) replaces "Active" — one chip.
    if (u.is_locked && u.is_active === 1 && u.status !== 'SUSPENDED') return <LockedBadge until={u.locked_until} />;
    return (
      <>
        <span
          className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold"
          style={
            u.status === 'SUSPENDED'
              ? { backgroundColor: 'rgba(245,158,11,.14)', color: 'rgba(245,158,11,.95)' }
              : u.is_active === 1
                ? { backgroundColor: 'rgba(34,197,94,.14)', color: 'rgba(34,197,94,.95)' }
                : { backgroundColor: 'rgba(148,163,184,.14)', color: 'rgba(148,163,184,.95)' }
          }
        >
          {u.status === 'SUSPENDED' ? 'Suspended' : u.is_active === 1 ? 'Active' : 'Deactivated'}
        </span>
      </>
    );
  }

  // Same "..." menu as Locator Accounts.
  function renderUserActions(u: UserRow) {
    const statusActions: (RowActionItem | null)[] =
      u.is_active === 1
        ? [
            canDelete
              ? { key: 'suspend', label: 'Suspend', icon: Ban, onClick: () => setConfirmSuspendId(u.id), disabled: saving }
              : null,
            canDelete
              ? { key: 'deactivate', label: 'Deactivate', icon: UserX, onClick: () => setConfirmDeactivateId(u.id), disabled: saving, danger: true }
              : null,
            canEdit
              ? { key: 'revoke', label: 'Revoke sessions', icon: LogOut, onClick: () => setConfirmRevokeId(u.id), disabled: saving }
              : null,
          ]
        : u.status === 'SUSPENDED'
          ? [canEdit ? { key: 'unsuspend', label: 'Lift suspension', icon: RotateCcw, onClick: () => void unsuspend(u.id), disabled: saving } : null]
          : [canEdit ? { key: 'reactivate', label: 'Reactivate', icon: RotateCcw, onClick: () => setConfirmReactivateId(u.id), disabled: saving } : null];

    return (
      <RowActionsMenu
        ariaLabel={`Actions for ${u.username}`}
        actions={[
          canEdit ? { key: 'edit', label: 'Edit', icon: Pencil, onClick: () => openEdit(u), disabled: saving } : null,
          canEdit && u.is_active === 1
            ? { key: 'reset-password', label: 'Reset password', icon: KeyRound, onClick: () => setConfirmResetPasswordId(u.id), disabled: saving }
            : null,
          ...statusActions,
        ]}
      />
    );
  }

  async function resetPassword(id: number) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(api(`/api/users/${id}/reset-password`), { method: 'POST', credentials: 'include' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || 'Failed to reset password');
      if (json.emailSent) toast.success(json.message || 'Password reset — a new temporary password was emailed.');
      else toast.warning(json.message || 'Password reset, but the email could not be sent.');
      setConfirmResetPasswordId(null);
    } catch (e: any) {
      const message = e?.message || 'Failed to reset password';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="grid grid-cols-4 gap-2 sm:gap-4 mt-3">
        <StatCard label="Active Users" value={String(stats.active)} />
        <StatCard label="Total Users" value={String(stats.total)} />
        <StatCard label="Suspended" value={String(stats.suspended)} />
        <StatCard label="Deactivated" value={String(stats.inactive)} />
      </div>

      <div
        className="glass-card p-4 sm:p-5 !border-transparent"
        style={{ backgroundColor: 'var(--surface)' }}
      >
        {/* Phones: title on its own line, the two buttons split the row below it. */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-3 gap-2">
          <h3 className="text-sm font-bold tracking-tight" style={{ color: 'var(--text)' }}>
            User Management List
          </h3>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            {/* Control Panel → User Management add/edit/delete decides who can maintain departments. */}
            {canAdd || canEdit || canDelete ? (
              <DepartmentsPanel
                onChanged={() => refresh({ showLoading: false })}
                canAdd={canAdd}
                canEdit={canEdit}
                canDelete={canDelete}
              />
            ) : null}
            {/* Roles are created/changed by administrators only (the API refuses everyone else). */}
            {fullAccess ? <RolesPanel onChanged={() => refresh({ showLoading: false })} navigate={navigate} /> : null}
            {canAdd ? (
              <button
                className="inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-semibold shadow-sm cursor-pointer whitespace-nowrap"
                style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
                onClick={openCreate}
              >
                + New Record
              </button>
            ) : null}
          </div>
        </div>

        {error && (
          <div className="mb-3 rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--border-subtle)', color: '#fca5a5' }}>
            {error}
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
          <div className="relative group w-full sm:w-72">
            <Search
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] group-focus-within:text-[var(--text)] transition-colors pointer-events-none"
              size={14}
            />
            <input
              type="text"
              placeholder="Search users..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-9 rounded-full pl-9 pr-3 text-xs w-full focus:outline-none focus:ring-1 focus:ring-[var(--border)] text-[var(--text)] placeholder:text-[var(--text-muted)] transition-all"
              style={{
                backgroundColor: 'color-mix(in oklab, var(--control-bg) 70%, transparent)',
              }}
            />
          </div>
        </div>

        {isLoading ? (
          <div className="py-2">
            <TableSkeleton columns={6} rows={5} />
          </div>
        ) : filteredUsers.length === 0 ? (
          <EmptyState
            title="No users found"
            description={
              searchQuery 
                ? 'Try adjusting your search filters.' 
                : 'There are no users to show here yet. Create a new user to get started.'
            }
            action={
              !searchQuery && canAdd ? (
                <button
                  className="rounded-lg px-4 py-2 text-sm font-semibold shadow-sm transition-colors"
                  style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
                  onClick={openCreate}
                >
                  Create User
                </button>
              ) : undefined
            }
          />
        ) : (
          <>
          {/* Phones: one card per user instead of a 7-column table */}
          <div className="sm:hidden space-y-2">
            {pagedUsers.map((u) => (
              <div
                key={u.id}
                className="rounded-xl p-3"
                style={{
                  border: '1px solid var(--border-subtle)',
                  backgroundColor: 'color-mix(in oklab, var(--control-bg) 35%, transparent)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <PersonAvatar u={u} className="w-9 h-9 text-[12px] mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-semibold leading-snug break-words" style={{ color: 'var(--text)' }}>
                      {u.formal_name || u.full_name || u.username}
                    </div>
                    <div className="mt-0.5 text-[11px] text-secondary break-all">@{u.username}</div>
                    {u.email ? <div className="text-[11px] text-secondary break-all">{u.email}</div> : null}
                  </div>
                  <div className="shrink-0 flex flex-wrap justify-end gap-1 max-w-[45%]">{renderStatusBadges(u)}</div>
                </div>

                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0 flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-secondary truncate">
                      {userRolesLabel(u) ?? 'No role'}
                    </span>
                    {u.totp_enabled === 1 ? (
                      <span
                        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={{ backgroundColor: 'rgba(34,197,94,.14)', color: 'rgba(34,197,94,.95)' }}
                      >
                        <ShieldCheck size={11} /> 2FA
                      </span>
                    ) : null}
                  </div>
                  <div className="shrink-0 flex items-center gap-0.5 -mr-1.5">{renderUserActions(u)}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-xs table-fixed">
              {/* Even spread over the full width: text left, Actions at the far right. */}
              <colgroup>
                <col style={{ width: '20%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '17%' }} />
                <col style={{ width: '20%' }} />
                <col style={{ width: '14%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '5%' }} />
              </colgroup>
              <thead>
                <tr>
                  {['Full Name', 'Username', 'Department', 'Email', 'Role', '2FA', 'Status', 'Actions'].map((col) => (
                    <th
                      key={col}
                      className={cn(
                        'px-3 py-2 font-semibold text-[10px] uppercase tracking-widest text-secondary border-b',
                        col === 'Actions' && 'text-right pr-2'
                      )}
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pagedUsers.map((u) => (
                  <tr key={u.id} className="border-b last:border-b-0" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="px-3 py-2 text-[11px] text-secondary">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <PersonAvatar u={u} className="w-8 h-8 text-[11px]" />
                        <div className="min-w-0">
                          <div className="font-semibold truncate" style={{ color: 'var(--text)' }}>
                            {u.formal_name || u.full_name || u.username}
                          </div>
                          {u.formal_name && u.full_name && u.formal_name !== u.full_name ? (
                            <div className="text-[10px] truncate">{u.full_name}</div>
                          ) : null}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2 text-[11px]" style={{ color: 'var(--text)' }}>
                      {u.username}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-secondary">
                      <div className="truncate" title={u.department_name || undefined}>
                        {u.department_name || '-'}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-[11px] text-secondary">
                      <div className="truncate" title={u.email || undefined}>{u.email || '-'}</div>
                    </td>
                    <td className="px-3 py-2 text-[11px] text-secondary">
                      {userRolesLabel(u) ?? '-'}
                    </td>
                    <td className="px-3 py-2 text-[11px]">
                      {u.totp_enabled === 1 ? (
                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                          style={{ backgroundColor: 'rgba(34,197,94,.14)', color: 'rgba(34,197,94,.95)' }}
                        >
                          <ShieldCheck size={11} /> On
                        </span>
                      ) : (
                        <span className="text-secondary">-</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-[11px]">
                      {renderStatusBadges(u)}
                    </td>
                    <td className="px-3 py-2 pr-2">
                      <div className="flex items-center justify-end gap-1.5">
                        {renderUserActions(u)}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

            <DataTableControls
              page={page}
              totalPages={totalPages}
              totalItems={filteredUsers.length}
              showingFrom={showingRange.from}
              showingTo={showingRange.to}
              visiblePageNumbers={visiblePageNumbers}
              pageSize={pageSize}
              pageSizeOptions={[20, 50, 100, 200]}
              onPageSizeChange={(value) => setPageSize(value)}
              onPageChange={(p) => setPage(p)}
              loading={isLoading || isRevalidating}
            />
          </>
        )}
      </div>

      <SidePanel
        open={isCreateOpen}
        title={editing ? 'Edit User' : 'New User'}
        subtitle="Users table + role mapping"
        onClose={() => setIsCreateOpen(false)}
        onSave={save}
        saving={saving}
        saveDisabled={editing ? !canSubmit : false}
        footerNote={
          editing ? undefined : (
            <span className="block max-w-[22rem] leading-snug">
              <span className="font-semibold uppercase tracking-widest">Password</span> — a temporary password is generated and emailed with the
              username. They set their own at first sign-in.
            </span>
          )
        }
      >
        <ReqContext.Provider value={reqCtx}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
          <Field label={editing ? 'Role' : 'Role *'} req="role_id" className={showAssessmentLevel ? undefined : 'sm:col-span-2'}>
            <AppSelect
              options={roleOptions}
              value={form.role_id}
              onChange={(value) => setForm((p) => ({ ...p, role_id: value }))}
              placeholder="Select role..."
              isClearable
              isDisabled={saving}
            />
          </Field>
          {showAssessmentLevel ? (
            <Field label="Position">
              <AppSelect
                options={levelOptions}
                value={form.assessment_level}
                onChange={(value) => setForm((p) => ({ ...p, assessment_level: value || '2' }))}
                isDisabled={saving}
              />
            </Field>
          ) : null}
          <Field label="Department" className="sm:col-span-2">
            <AppSelect
              options={departmentOptions}
              value={form.department_id}
              onChange={(value) => setForm((p) => ({ ...p, department_id: value || '' }))}
              placeholder="Select department..."
              isClearable
              isDisabled={saving}
            />
          </Field>
          <Field label="Username *" req="username">
            <input
              className="app-input"
              value={form.username}
              onChange={(e) => setForm((p) => ({ ...p, username: e.target.value }))}
            />
          </Field>
          <Field label="Email *" req="email">
            <input
              type="email"
              required
              className="app-input"
              value={form.email}
              onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
            />
          </Field>
          <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="First name *" req="first_name">
              <input
                className="app-input"
                value={form.first_name}
                onChange={(e) => setForm((p) => ({ ...p, first_name: e.target.value }))}
                placeholder="e.g. Jane"
              />
            </Field>
            <Field label="Middle name">
              <input
                className="app-input"
                value={form.middle_name}
                onChange={(e) => setForm((p) => ({ ...p, middle_name: e.target.value }))}
                placeholder="e.g. Ilagan"
              />
            </Field>
            <Field label="Surname *" req="last_name">
              <input
                className="app-input"
                value={form.last_name}
                onChange={(e) => setForm((p) => ({ ...p, last_name: e.target.value }))}
                placeholder="e.g. Pineda"
              />
            </Field>
          </div>
          <Field label="Shown as" className="sm:col-span-2">
            <NamePreview
              first={form.first_name}
              middle={form.middle_name}
              last={form.last_name}
              roleName={roles.find((r) => String(r.id) === form.role_id)?.name}
            />
          </Field>
        </div>

        {editing ? (
          <TotpSection
            user={editing}
            onChanged={() => refresh({ showLoading: false })}
          />
        ) : null}
        </ReqContext.Provider>
      </SidePanel>

      <ConfirmModal
        open={confirmDeactivateId !== null}
        title="Deactivate user?"
        description="This user will no longer be able to access the system unless reactivated."
        confirmText="Deactivate"
        danger
        loading={saving}
        onCancel={() => setConfirmDeactivateId(null)}
        onConfirm={() => {
          if (confirmDeactivateId !== null) {
            void deactivate(confirmDeactivateId);
          }
        }}
      />

      <ConfirmModal
        open={confirmReactivateId !== null}
        title="Reactivate user?"
        description="This user will regain access to the system."
        confirmText="Reactivate"
        loading={saving}
        onCancel={() => setConfirmReactivateId(null)}
        onConfirm={() => {
          if (confirmReactivateId !== null) {
            void reactivate(confirmReactivateId);
          }
        }}
      />

      <ConfirmModal
        open={confirmSuspendId !== null}
        title="Suspend user?"
        description="A temporary hold — easier to lift than a deactivation. The user can't log in, and any active session ends immediately."
        confirmText="Suspend"
        danger
        loading={saving}
        onCancel={() => setConfirmSuspendId(null)}
        onConfirm={() => {
          if (confirmSuspendId !== null) void suspend(confirmSuspendId);
        }}
      />

      <ConfirmModal
        open={confirmRevokeId !== null}
        title="Revoke active sessions?"
        description="Ends this user's current login everywhere immediately, without waiting for it to expire on its own. They'll need to sign in again."
        confirmText="Revoke"
        danger
        loading={saving}
        onCancel={() => setConfirmRevokeId(null)}
        onConfirm={() => {
          if (confirmRevokeId !== null) void revokeSessions(confirmRevokeId);
        }}
      />
      <ConfirmModal
        open={confirmResetPasswordId !== null}
        title="Reset this user's password?"
        description="A new temporary password is generated and emailed to the user. They'll be required to set their own password the next time they sign in."
        confirmText="Reset & Email"
        danger
        loading={saving}
        onCancel={() => setConfirmResetPasswordId(null)}
        onConfirm={() => {
          if (confirmResetPasswordId !== null) void resetPassword(confirmResetPasswordId);
        }}
      />
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div
      className="rounded-xl px-2 sm:px-3 py-2.5 sm:py-3 flex flex-col justify-between gap-1 shadow-sm min-w-0"
      style={{
        backgroundColor: 'color-mix(in oklab, var(--surface) 94%, white 6%)',
      }}
    >
      <span className="text-[9px] sm:text-[10px] font-semibold text-secondary uppercase tracking-wide sm:tracking-widest leading-tight break-words">
        {label}
      </span>
      <span className="text-lg font-bold leading-tight" style={{ color: 'var(--text)' }}>
        {value}
      </span>
    </div>
  );
}

/** The user's photo, or their initials (from the formal name). */
function PersonAvatar({ u, className }: { u: UserRow; className?: string }) {
  return (
    <UserAvatar
      url={`/api/users/${u.id}/avatar`}
      version={u.avatar_version}
      name={u.formal_name || u.username}
      className={cn('font-bold', className)}
      style={{ backgroundColor: 'var(--control-bg)', color: 'var(--text)', border: '1px solid var(--border-subtle)' }}
    />
  );
}

/** How the new name reads: the "AO - Jane_IP" label everyone sees, and the
 * formal name — a faded example until a first name is typed. */
function NamePreview({ first, middle, last, roleName }: { first: string; middle: string; last: string; roleName?: string }) {
  const filled = Boolean(first.trim());
  const parts = filled ? { first, middle, last } : { first: 'Jane', middle: 'Ilagan', last: 'Pineda' };
  const label = staffLabel(parts, roleName || 'ACCOUNT OFFICER');
  const initials = `${parts.first.trim().charAt(0)}${String(parts.last || '').trim().charAt(0)}`.toUpperCase();
  return (
    <div
      className="flex items-center gap-3 rounded-xl px-3 py-2.5 border"
      style={{
        borderColor: 'var(--border-subtle)',
        borderStyle: filled ? 'solid' : 'dashed',
        backgroundColor: 'color-mix(in oklab, var(--control-bg) 45%, transparent)',
      }}
    >
      <div
        className="w-9 h-9 shrink-0 rounded-full grid place-items-center text-[12px] font-bold"
        style={{
          backgroundColor: filled ? 'var(--nav-active-bg)' : 'var(--input-border)',
          color: filled ? 'var(--nav-active-text)' : 'var(--text-muted)',
        }}
        aria-hidden
      >
        {initials}
      </div>
      <div className={cn('min-w-0 flex-1', !filled && 'opacity-55')}>
        <div className="text-[13px] font-semibold truncate" style={{ color: 'var(--text)' }}>
          {label}
        </div>
        <div className="text-[11px] text-secondary truncate">{formalName(parts)}</div>
      </div>
      <div className="hidden sm:block text-[10px] text-secondary text-right leading-snug max-w-[11rem]">
        {filled ? 'In dropdowns, notifications, toasts and emails' : 'Example — fill in the name'}
      </div>
    </div>
  );
}

/** Which required fields to outline in red (the New / Edit User form). */
const ReqContext = React.createContext<{ isInvalid: (key: string) => boolean; touch: (key: string) => void } | null>(null);

function Field({
  label,
  children,
  className,
  req,
}: {
  /** "Email *" — a trailing " *" shows as a red asterisk (required). */
  label: string;
  children: React.ReactNode;
  className?: string;
  /** Id used to outline it in red while it's empty. */
  req?: string;
}) {
  const required = /\s\*$/.test(label);
  const text = required ? label.replace(/\s\*$/, '') : label;
  const ctx = React.useContext(ReqContext);
  const invalid = Boolean(req && ctx?.isInvalid(req));
  return (
    <div
      className={cn('space-y-1 scroll-mt-4', invalid && 'req-invalid', className)}
      data-req={req}
      onBlur={req && ctx ? () => ctx.touch(req) : undefined}
    >
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-[11px] font-semibold text-secondary uppercase tracking-widest">
          {text}
          {required ? (
            <span className="ml-0.5" style={{ color: '#ef4444' }} aria-label="required">
              *
            </span>
          ) : null}
        </div>
        {invalid ? (
          <span className="shrink-0 text-[10px] font-medium" style={{ color: '#ef4444' }}>
            Required
          </span>
        ) : null}
      </div>
      {children}
    </div>
  );
}

function TotpSection({ user, onChanged }: { user: UserRow; onChanged: () => void }) {
  const [enabled, setEnabled] = useState<boolean>(user.totp_enabled === 1);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const isAdmin = (user.roles || []).some((r) => String(r.name).toLowerCase() === 'admin');

  useEffect(() => {
    setEnabled(user.totp_enabled === 1);
    setConfirming(false);
  }, [user.id, user.totp_enabled]);

  async function reset() {
    setBusy(true);
    try {
      const res = await fetch(api(`/api/users/${user.id}/totp/reset`), {
        method: 'POST',
        credentials: 'include',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || 'Failed to reset authenticator');
      setEnabled(false);
      setConfirming(false);
      toast.success('Authenticator reset — the user sets it up again on next login');
      onChanged();
    } catch (e: any) {
      toast.error(e?.message || 'Failed to reset authenticator');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="mt-5 rounded-lg border p-3 sm:p-4 space-y-3"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'color-mix(in oklab, var(--surface) 94%, white 6%)' }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Smartphone size={15} className="text-secondary" />
          <span className="text-[11px] font-semibold text-secondary uppercase tracking-widest">
            Two-factor authentication
          </span>
        </div>
        <span
          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold"
          style={
            enabled
              ? { backgroundColor: 'rgba(34,197,94,.14)', color: 'rgba(34,197,94,.95)' }
              : { backgroundColor: 'rgba(148,163,184,.14)', color: 'rgba(148,163,184,.95)' }
          }
        >
          {enabled ? <ShieldCheck size={11} /> : <ShieldOff size={11} />}
          {enabled ? 'Enrolled' : isAdmin ? 'Not required' : 'Not enrolled'}
        </span>
      </div>

      {enabled ? (
        <div className="space-y-2">
          <p className="text-[11px] text-secondary">
            This user set up their authenticator and is asked for a 6-digit code at every login. Reset it if they
            lost their device — they will be walked through setup again on their next login.
          </p>
          {confirming ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={reset}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                style={{ backgroundColor: '#dc2626', color: '#fff' }}
              >
                <ShieldOff size={13} />
                {busy ? 'Resetting…' : 'Confirm reset'}
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                disabled={busy}
                className="text-[11px] font-medium text-secondary hover:text-primary cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[11px] font-semibold border cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: '#fca5a5' }}
            >
              <ShieldOff size={13} />
              Reset authenticator
            </button>
          )}
        </div>
      ) : isAdmin ? (
        <p className="text-[11px] text-secondary">
          Admins are exempt from mandatory two-factor — this user signs in with a password only.
        </p>
      ) : (
        <p className="text-[11px] text-secondary">
          This user will set up their authenticator app themselves the next time they log in. Nothing to do here.
        </p>
      )}
    </div>
  );
}

