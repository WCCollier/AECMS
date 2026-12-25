'use client';

import { useState, useCallback, useEffect } from 'react';
import Link from 'next/link';
import { ArrowLeft, Search, ChevronLeft, ChevronRight, AlertTriangle, Trash2, Loader2, ShieldCheck } from 'lucide-react';
import { Button, Input } from '@/components/ui';
import adminApi from '@/lib/adminApi';

interface RoleDef {
  name: string;
  label: string;
  protection: 'none' | 'constrained' | 'full';
}

interface UserRow {
  id: string;
  email: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  role: string;
  email_verified: boolean;
  created_at: string;
  // Present only when the viewer holds user.manage_mfa
  totp_enabled?: boolean;
  mfa_exempt?: boolean;
  has_backstage_access?: boolean;
}

interface Page {
  data: UserRow[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

// Fallback colors for known protection levels + generic custom roles
function getRoleColor(role: string, roles: RoleDef[]): string {
  const def = roles.find((r) => r.name === role);
  if (!def || def.protection === 'full') return 'bg-amber-500/15 text-amber-600 border border-amber-500/30';
  if (role === 'admin') return 'bg-blue-500/15 text-blue-600 border border-blue-500/30';
  if (role === 'member') return 'bg-foreground/5 text-foreground/60 border border-border';
  return 'bg-purple-500/15 text-purple-600 border border-purple-500/30';
}

function RoleBadge({ role, roles }: { role: string; roles: RoleDef[] }) {
  const def = roles.find((r) => r.name === role);
  const label = def?.label ?? role;
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${getRoleColor(role, roles)}`}>
      {label}
    </span>
  );
}

interface ConfirmModalProps {
  targetEmail: string;
  fromRole: string;
  toRole: string;
  roles: RoleDef[];
  onConfirm: () => void;
  onCancel: () => void;
}

function ConfirmModal({ targetEmail, fromRole, toRole, roles, onConfirm, onCancel }: ConfirmModalProps) {
  const isOwnerTransfer = toRole === 'owner';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-surface border border-border rounded-xl p-6 max-w-md w-full mx-4 shadow-xl">
        <div className="flex items-start gap-3 mb-4">
          {isOwnerTransfer && <AlertTriangle className="w-5 h-5 text-amber-500 mt-0.5 shrink-0" />}
          <div>
            <h3 className="font-semibold text-lg">
              {isOwnerTransfer ? 'Grant Owner Role' : 'Change Role'}
            </h3>
            <p className="text-sm text-foreground/60 mt-1">
              Change <strong>{targetEmail}</strong> from{' '}
              <RoleBadge role={fromRole} roles={roles} /> to <RoleBadge role={toRole} roles={roles} />?
            </p>
            {isOwnerTransfer && (
              <p className="text-sm text-amber-600 mt-3 p-3 bg-amber-500/10 rounded-lg border border-amber-500/20">
                Owner is additive — your own Owner role is unaffected. This account will gain full
                system access including all settings, secrets, and the ability to manage other owners.
              </p>
            )}
          </div>
        </div>
        <div className="flex gap-3 justify-end">
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button
            onClick={onConfirm}
            className={isOwnerTransfer ? 'bg-amber-500 hover:bg-amber-600 text-white' : ''}
          >
            Confirm
          </Button>
        </div>
      </div>
    </div>
  );
}

function errorMessage(err: unknown, fallback: string): string {
  const msg = (err as { response?: { data?: { message?: string | string[] } } })?.response?.data?.message ?? fallback;
  return Array.isArray(msg) ? msg.join(', ') : msg;
}

function TwoFactorBadge({ user }: { user: UserRow }) {
  if (user.totp_enabled) {
    return <span className="inline-flex px-2 py-0.5 rounded text-xs font-medium bg-green-500/15 text-green-600 border border-green-500/30">Enrolled</span>;
  }
  if (user.mfa_exempt) {
    return <span className="inline-flex px-2 py-0.5 rounded text-xs font-medium bg-foreground/5 text-foreground/60 border border-border">Exempt</span>;
  }
  return <span className="inline-flex px-2 py-0.5 rounded text-xs font-medium bg-amber-500/15 text-amber-600 border border-amber-500/30">Required — not set up</span>;
}

export function UsersClient() {
  const [page, setPage] = useState<Page | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [userCaps, setUserCaps] = useState<string[]>([]);
  const [roles, setRoles] = useState<RoleDef[]>([
    // Fallback defaults while loading
    { name: 'owner', label: 'Owner', protection: 'full' },
    { name: 'admin', label: 'Admin', protection: 'none' },
    { name: 'member', label: 'Member', protection: 'none' },
    { name: 'guest', label: 'Guest', protection: 'constrained' },
  ]);
  const [pending, setPending] = useState<{
    user: UserRow;
    newRole: string;
  } | null>(null);
  const [deletePending, setDeletePending] = useState<UserRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [exemptPending, setExemptPending] = useState<UserRow | null>(null);
  const [exempting, setExempting] = useState(false);
  const [resetPending, setResetPending] = useState<UserRow | null>(null);
  const [resetCode, setResetCode] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  // Resolve current user id + capabilities from sessionStorage / API
  useEffect(() => {
    try {
      const stored = sessionStorage.getItem('admin_user');
      if (stored) {
        const u = JSON.parse(stored);
        const uid = u.id ?? null;
        setCurrentUserId(uid);
        if (uid) {
          adminApi.get(`/capabilities/users/${uid}`)
            .then((res) => setUserCaps((res.data as { name: string }[]).map((c) => c.name)))
            .catch(() => {});
        }
      }
    } catch { /* ignore */ }
  }, []);

  // Load roles catalogue (for dropdown options)
  useEffect(() => {
    adminApi.get('/roles').then((res) => {
      // Filter out 'guest' — it's a virtual role, not assignable to users
      const assignable = (res.data as RoleDef[]).filter((r) => r.name !== 'guest');
      if (assignable.length > 0) setRoles(assignable);
    }).catch(() => { /* keep defaults */ });
  }, []);

  // Debounce search
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(currentPage), limit: '20' });
      if (debouncedSearch) params.set('search', debouncedSearch);
      const res = await adminApi.get(`/users?${params}`);
      setPage(res.data as Page);
    } catch {
      setError('Failed to load users.');
    } finally {
      setLoading(false);
    }
  }, [currentPage, debouncedSearch]);

  useEffect(() => { void load(); }, [load]);

  // Reset to page 1 when search changes
  useEffect(() => { setCurrentPage(1); }, [debouncedSearch]);

  const canManageMfa = userCaps.includes('user.manage_mfa');
  const canDelete = userCaps.includes('account.delete.any') || userCaps.includes('account.delete.limited');

  async function applyDelete(user: UserRow) {
    setDeleting(true);
    try {
      await adminApi.delete(`/users/${user.id}`);
      setDeletePending(null);
      await load();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? 'Delete failed.';
      alert(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setDeleting(false);
    }
  }

  async function applyRoleChange(user: UserRow, newRole: string) {
    try {
      await adminApi.patch(`/users/${user.id}/role`, { role: newRole });
      await load();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? 'Role change failed.';
      alert(Array.isArray(msg) ? msg.join(', ') : msg);
    }
  }

  async function setExempt(user: UserRow, exempt: boolean) {
    setExempting(true);
    try {
      await adminApi.patch(`/users/${user.id}/mfa-exempt`, { exempt });
      setExemptPending(null);
      await load();
    } catch (err: unknown) {
      alert(errorMessage(err, 'Could not change the two-factor requirement.'));
    } finally {
      setExempting(false);
    }
  }

  async function applyReset2fa(user: UserRow) {
    setResetting(true);
    setResetError(null);
    try {
      await adminApi.post(`/users/${user.id}/reset-2fa`, { totp_code: resetCode });
      setResetPending(null);
      setResetCode('');
      await load();
    } catch (err: unknown) {
      setResetError(errorMessage(err, 'Could not reset two-factor.'));
    } finally {
      setResetting(false);
    }
  }

  function handleRoleSelect(user: UserRow, newRole: string) {
    if (newRole === user.role) return;
    setPending({ user, newRole });
  }

  return (
    <div className="p-6">
      <div className="mb-6">
        <Link href="/admin" className="inline-flex items-center text-foreground/60 hover:text-foreground mb-4">
          <ArrowLeft className="w-4 h-4 mr-2" /> Dashboard
        </Link>
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold">Users</h1>
            <p className="text-foreground/60 mt-1">
              {page ? `${page.total} account${page.total !== 1 ? 's' : ''}` : ''}
            </p>
          </div>
          <div className="relative w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-foreground/40" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search email or name…"
              className="pl-9"
            />
          </div>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-sm text-red-500">
          {error}
        </div>
      )}

      <div className="border border-border rounded-xl overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-surface-raised">
            <tr>
              <th className="text-left px-4 py-3 font-medium text-foreground/60">Email</th>
              <th className="text-left px-4 py-3 font-medium text-foreground/60">Name / Username</th>
              <th className="text-left px-4 py-3 font-medium text-foreground/60">Role</th>
              {canManageMfa && <th className="text-left px-4 py-3 font-medium text-foreground/60">Two-factor</th>}
              <th className="text-left px-4 py-3 font-medium text-foreground/60">Joined</th>
              <th className="text-left px-4 py-3 font-medium text-foreground/60">Verified</th>
              {canDelete && <th className="px-4 py-3" />}
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={5 + (canManageMfa ? 1 : 0) + (canDelete ? 1 : 0)} className="px-4 py-12 text-center text-foreground/40">Loading…</td>
              </tr>
            )}
            {!loading && page?.data.length === 0 && (
              <tr>
                <td colSpan={5 + (canManageMfa ? 1 : 0) + (canDelete ? 1 : 0)} className="px-4 py-12 text-center text-foreground/40">No users found.</td>
              </tr>
            )}
            {!loading && page?.data.map((user) => {
              const isSelf = user.id === currentUserId;
              const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ');
              return (
                <tr key={user.id} className="border-t border-border hover:bg-surface-raised/50 transition-colors">
                  <td className="px-4 py-3">
                    <span className="font-medium">{user.email}</span>
                    {isSelf && (
                      <span className="ml-2 text-xs text-foreground/40">(you)</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-foreground/70">
                    {fullName || <span className="text-foreground/30">—</span>}
                    {user.username && (
                      <span className="ml-2 text-foreground/40 text-xs">@{user.username}</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {isSelf ? (
                      <RoleBadge role={user.role} roles={roles} />
                    ) : (
                      <select
                        value={user.role}
                        onChange={(e) => handleRoleSelect(user, e.target.value)}
                        className="text-xs font-medium rounded border border-border bg-surface px-2 py-1 focus:outline-none focus:border-accent cursor-pointer"
                      >
                        {roles.map((r) => (
                          <option key={r.name} value={r.name}>{r.label}</option>
                        ))}
                      </select>
                    )}
                  </td>
                  {canManageMfa && (
                    <td className="px-4 py-3">
                      {user.has_backstage_access ? (
                        <div className="flex flex-col gap-1.5 items-start">
                          <TwoFactorBadge user={user} />
                          <label
                            className={`inline-flex items-center gap-1.5 text-xs ${isSelf || user.role === 'owner' ? 'text-foreground/40' : 'text-foreground/70'}`}
                            title={
                              isSelf ? 'You cannot change your own two-factor requirement'
                              : user.role === 'owner' ? 'The Owner always requires two-factor'
                              : undefined
                            }
                          >
                            <input
                              type="checkbox"
                              checked={!user.mfa_exempt}
                              disabled={isSelf || user.role === 'owner'}
                              onChange={(e) => {
                                if (e.target.checked) void setExempt(user, false);
                                else setExemptPending(user);
                              }}
                            />
                            Require two-factor sign-in
                          </label>
                          {user.totp_enabled && !isSelf && (
                            <button
                              type="button"
                              onClick={() => { setResetPending(user); setResetCode(''); setResetError(null); }}
                              className="text-xs text-red-600 hover:underline"
                            >
                              Reset 2FA
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-foreground/30">—</span>
                      )}
                    </td>
                  )}
                  <td className="px-4 py-3 text-foreground/60">
                    {new Date(user.created_at).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3">
                    <span className={user.email_verified ? 'text-green-600' : 'text-foreground/30'}>
                      {user.email_verified ? '✓' : '—'}
                    </span>
                  </td>
                  {canDelete && (
                    <td className="px-4 py-3 text-right">
                      {!isSelf && (
                        <button
                          onClick={() => setDeletePending(user)}
                          title="Delete account"
                          className="text-foreground/30 hover:text-red-500 transition-colors p-1 rounded"
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {page && page.pages > 1 && (
        <div className="flex items-center justify-between mt-4">
          <p className="text-sm text-foreground/60">
            Page {page.page} of {page.pages}
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage(p => p - 1)}
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage >= page.pages}
              onClick={() => setCurrentPage(p => p + 1)}
            >
              <ChevronRight className="w-4 h-4" />
            </Button>
          </div>
        </div>
      )}

      {deletePending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-surface border border-border rounded-xl p-6 max-w-md w-full mx-4 shadow-xl">
            <div className="flex items-start gap-3 mb-4">
              <AlertTriangle className="w-5 h-5 text-red-500 mt-0.5 shrink-0" />
              <div>
                <h3 className="font-semibold text-lg">Delete Account</h3>
                <p className="text-sm text-foreground/60 mt-1">
                  Permanently delete <strong>{deletePending.email}</strong>? This soft-deletes the account — the email address can be re-registered.
                </p>
              </div>
            </div>
            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => setDeletePending(null)} disabled={deleting}>Cancel</Button>
              <Button
                onClick={() => applyDelete(deletePending)}
                disabled={deleting}
                className="bg-red-600 hover:bg-red-700 text-white"
              >
                {deleting ? <Loader2 size={14} className="animate-spin mr-1.5" /> : <Trash2 size={14} className="mr-1.5" />}
                Delete Account
              </Button>
            </div>
          </div>
        </div>
      )}

      {exemptPending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-surface border border-border rounded-xl p-6 max-w-md w-full mx-4 shadow-xl">
            <div className="flex items-start gap-3 mb-4">
              <ShieldCheck className="w-5 h-5 text-amber-500 mt-0.5 shrink-0" />
              <div>
                <h3 className="font-semibold text-lg">Exempt from two-factor</h3>
                <p className="text-sm text-foreground/60 mt-1">
                  Exempt <strong>{exemptPending.email}</strong>? They will be able to sign in to backstage with a
                  password only. This is recorded in the audit log.
                </p>
              </div>
            </div>
            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => setExemptPending(null)} disabled={exempting}>Cancel</Button>
              <Button
                onClick={() => setExempt(exemptPending, true)}
                disabled={exempting}
                className="bg-amber-500 hover:bg-amber-600 text-white"
              >
                {exempting && <Loader2 size={14} className="animate-spin mr-1.5" />}
                Exempt
              </Button>
            </div>
          </div>
        </div>
      )}

      {resetPending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <form
            className="bg-surface border border-border rounded-xl p-6 max-w-md w-full mx-4 shadow-xl"
            onSubmit={(e) => { e.preventDefault(); if (resetCode.length === 6) void applyReset2fa(resetPending); }}
          >
            <div className="flex items-start gap-3 mb-4">
              <AlertTriangle className="w-5 h-5 text-red-500 mt-0.5 shrink-0" />
              <div className="w-full">
                <h3 className="font-semibold text-lg">Reset two-factor</h3>
                <p className="text-sm text-foreground/60 mt-1">
                  Reset 2FA for <strong>{resetPending.email}</strong>? This signs them out of backstage, revokes
                  their backstage agent tokens, and makes them enroll a new authenticator at next sign-in.
                </p>
                <label className="block text-sm font-medium mt-4 mb-1.5" htmlFor="reset-2fa-code">
                  Your 6-digit authenticator code
                </label>
                <Input
                  id="reset-2fa-code"
                  value={resetCode}
                  onChange={(e) => setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123456"
                  autoFocus
                />
                {resetError && <p className="text-sm text-red-500 mt-2">{resetError}</p>}
              </div>
            </div>
            <div className="flex gap-3 justify-end">
              <Button type="button" variant="outline" onClick={() => { setResetPending(null); setResetCode(''); }} disabled={resetting}>Cancel</Button>
              <Button
                type="submit"
                disabled={resetting || resetCode.length !== 6}
                className="bg-red-600 hover:bg-red-700 text-white"
              >
                {resetting && <Loader2 size={14} className="animate-spin mr-1.5" />}
                Reset 2FA
              </Button>
            </div>
          </form>
        </div>
      )}

      {pending && (
        <ConfirmModal
          targetEmail={pending.user.email}
          fromRole={pending.user.role}
          toRole={pending.newRole}
          roles={roles}
          onConfirm={async () => {
            const { user, newRole } = pending;
            setPending(null);
            await applyRoleChange(user, newRole);
          }}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}
