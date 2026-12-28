'use client';

import { articlePath, productPath } from '@/lib/routes';
import { useState, FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { useOrders } from '@/hooks/useOrders';
import { Button, Input, PasswordInput } from '@/components/ui';
import api, { getErrorMessage } from '@/lib/api';
import { ShoppingBag, MessageSquare, Lock, Trash2, ChevronRight, Star, Pencil, ExternalLink, MapPin, Bell, Plus, Check, UserPen, Bot, BookOpen } from 'lucide-react';
import useSWR from 'swr';
import { fetcher } from '@/lib/swr';
import type { Comment, PaginatedResponse, UserAddress } from '@/types';
import { CommentForm } from '@/components/comments/CommentForm';
import { DigitalLibraryPanel } from '@/components/digital/DigitalLibraryPanel';
import { AgentTokenManager } from '@/components/agent/AgentTokenManager';
import { orderStatusClass } from '@/lib/orderStatus';
import { PASSWORD_HINT, validatePassword } from '@/lib/passwordRules';

const formatPrice = (p: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(p);

const formatDate = (s: string) =>
  new Date(s).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

export function AccountPageClient() {
  const router = useRouter();
  const { user, logout, isLoading: authLoading, refreshUser } = useAuth();
  const { orders, isLoading: ordersLoading } = useOrders({ limit: 5 });
  const { data: commentsData, isLoading: commentsLoading, mutate: mutateComments } = useSWR<PaginatedResponse<Comment>>(
    user ? '/comments/mine?limit=5' : null,
    fetcher,
  );

  // Reading-list summary row: absent on 404 (flag off, or owner mode for someone else). Never retried.
  const { data: readingSummary, isLoading: readingLoading } = useSWR<{ enabled: boolean; total: number; archived: number; last_import_at: string | null; recommendations_path: string }>(
    user ? '/recommendations/me/reading-list/summary' : null,
    fetcher,
    { shouldRetryOnError: false, revalidateOnFocus: false },
  );

  const [activeSection, setActiveSection] = useState<'profile' | 'orders' | 'comments' | 'addresses' | 'notifications' | 'bot' | 'reading-list' | 'password' | 'delete' | null>(null);

  // Edit profile state
  const [profileForm, setProfileForm] = useState({ firstName: '', lastName: '', username: '' });
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileSuccess, setProfileSuccess] = useState('');
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);

  // Addresses state
  const { data: addressList, mutate: mutateAddresses } = useSWR<UserAddress[]>(
    user ? '/addresses' : null,
    fetcher,
  );
  const [addingAddress, setAddingAddress] = useState(false);
  const [addressForm, setAddressForm] = useState({ full_name: '', street: '', city: '', state: '', postal_code: '', country: 'US', label: '' });
  const [addressSaving, setAddressSaving] = useState(false);
  const [addressError, setAddressError] = useState('');
  const [addressSuccess, setAddressSuccess] = useState('');

  // Change password state
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [pwLoading, setPwLoading] = useState(false);
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState('');
  const [pwConfirmTouched, setPwConfirmTouched] = useState(false);

  // Subscription preferences state
  const { data: subPrefs, mutate: mutateSubPrefs } = useSWR<{
    subscribe_new_articles: boolean;
    subscribe_new_products: boolean;
    subscribe_news_alerts: boolean;
  }>(user ? '/subscriptions/preferences' : null, fetcher);
  const [subSaving, setSubSaving] = useState<string | null>(null);
  const [subSaved, setSubSaved] = useState<string | null>(null);

  // Delete account state
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  if (authLoading) return <div className="container mx-auto px-4 py-16 text-center text-foreground/60">Loading…</div>;

  if (!user) {
    return (
      <div className="container mx-auto px-4 py-16 text-center">
        <p className="text-foreground/60 mb-4">You must be logged in to view your account.</p>
        <Link href="/auth/login?from=/account"><Button>Sign In</Button></Link>
      </div>
    );
  }

  async function handleProfileSave(e: FormEvent) {
    e.preventDefault();
    setProfileError('');
    setProfileSuccess('');
    const body: Record<string, string> = {};
    if (profileForm.firstName.trim()) body.firstName = profileForm.firstName.trim();
    if (profileForm.lastName.trim()) body.lastName = profileForm.lastName.trim();
    if (profileForm.username.trim()) body.username = profileForm.username.trim();
    if (!Object.keys(body).length) return;
    setProfileLoading(true);
    try {
      await api.patch('/auth/profile', body);
      await refreshUser();
      setProfileSuccess('Profile updated.');
      setProfileForm({ firstName: '', lastName: '', username: '' });
    } catch (err) {
      setProfileError(getErrorMessage(err));
    } finally {
      setProfileLoading(false);
    }
  }

  async function handlePasswordChange(e: FormEvent) {
    e.preventDefault();
    setPwError('');
    setPwSuccess('');
    if (pwForm.newPassword !== pwForm.confirm) {
      setPwError('New passwords do not match');
      return;
    }
    const passwordError = validatePassword(pwForm.newPassword);
    if (passwordError) {
      setPwError(passwordError);
      return;
    }
    setPwLoading(true);
    try {
      const res = await api.patch('/auth/change-password', {
        currentPassword: pwForm.currentPassword,
        newPassword: pwForm.newPassword,
      });
      setPwSuccess(res.data.message);
      setPwForm({ currentPassword: '', newPassword: '', confirm: '' });
      // All sessions revoked — log out and redirect to login
      setTimeout(() => { logout(); router.push('/auth/login'); }, 2000);
    } catch (err) {
      setPwError(getErrorMessage(err));
    } finally {
      setPwLoading(false);
    }
  }

  async function handleAddAddress(e: FormEvent) {
    e.preventDefault();
    setAddressError('');
    setAddressSuccess('');
    setAddressSaving(true);
    try {
      await api.post('/addresses', { ...addressForm, is_default: !(addressList?.length) });
      setAddressSuccess('Address saved.');
      setAddingAddress(false);
      setAddressForm({ full_name: '', street: '', city: '', state: '', postal_code: '', country: 'US', label: '' });
      mutateAddresses();
    } catch (err) {
      setAddressError(getErrorMessage(err));
    } finally {
      setAddressSaving(false);
    }
  }

  async function handleDeleteAddress(id: string) {
    try {
      await api.delete(`/addresses/${id}`);
      mutateAddresses();
    } catch { /* ignore */ }
  }

  async function handleSetDefault(id: string) {
    try {
      await api.patch(`/addresses/${id}/default`);
      mutateAddresses();
    } catch { /* ignore */ }
  }

  async function handleDeleteAccount(e: FormEvent) {
    e.preventDefault();
    setDeleteError('');
    setDeleteLoading(true);
    try {
      await api.delete('/auth/account', { data: { password: deletePassword } });
      await logout();
      router.push('/');
    } catch (err) {
      setDeleteError(getErrorMessage(err));
    } finally {
      setDeleteLoading(false);
    }
  }

  const comments = commentsData?.data ?? [];

  return (
    <div className="container mx-auto px-4 py-10 max-w-2xl">
      <h1 className="text-2xl font-bold mb-8">My Account</h1>

      {/* Admin panel shortcut — only for admin/owner logged in via front door */}
      {user.hasBackstageAccess && (
        <div className="mb-6 p-4 bg-surface border border-border rounded-xl flex items-center justify-between text-sm">
          <span className="text-foreground/60">
            You have admin access. The admin panel requires a separate login with 2FA.
          </span>
          <Link href="/admin" className="text-accent hover:underline font-medium shrink-0 ml-4">
            Go to Admin Panel →
          </Link>
        </div>
      )}

      {/* Profile */}
      <section className="bg-surface border border-border rounded-xl p-6 mb-6">
        <h2 className="font-semibold text-lg mb-4">Profile</h2>
        <div className="space-y-2 text-sm">
          {(user.firstName || user.lastName) && (
            <div className="flex justify-between">
              <span className="text-foreground/60">Name</span>
              <span className="font-medium">
                {[user.firstName, user.lastName].filter(Boolean).join(' ')}
              </span>
            </div>
          )}
          {user.username && (
            <div className="flex justify-between">
              <span className="text-foreground/60">Username</span>
              <span className="font-medium">@{user.username}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-foreground/60">Email</span>
            <span className="font-medium">{user.email}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-foreground/60">Role</span>
            <span className="capitalize font-medium">{user.role}</span>
          </div>
          {user.createdAt && (
            <div className="flex justify-between">
              <span className="text-foreground/60">Member since</span>
              <span className="font-medium">{formatDate(user.createdAt!)}</span>
            </div>
          )}
        </div>
      </section>

      {/* Edit Profile */}
      <section className="bg-surface border border-border rounded-xl mb-6 overflow-hidden">
        <button
          onClick={() => {
            if (activeSection !== 'profile') {
              setProfileForm({
                firstName: user.firstName ?? '',
                lastName: user.lastName ?? '',
                username: user.username ?? '',
              });
              setProfileError('');
              setProfileSuccess('');
            }
            setActiveSection(activeSection === 'profile' ? null : 'profile');
          }}
          className="w-full flex items-center justify-between px-6 py-4 hover:bg-surface-raised transition-colors"
        >
          <div className="flex items-center gap-3">
            <UserPen className="w-5 h-5 text-accent" />
            <span className="font-semibold">Edit Profile</span>
          </div>
          <ChevronRight className={`w-4 h-4 text-foreground/40 transition-transform ${activeSection === 'profile' ? 'rotate-90' : ''}`} />
        </button>

        {activeSection === 'profile' && (
          <div className="border-t border-border px-6 py-4">
            <form onSubmit={handleProfileSave} className="space-y-3">
              {profileError && <p className="text-sm text-red-500 bg-red-500/10 border border-red-500/20 rounded px-3 py-2">{profileError}</p>}
              {profileSuccess && <p className="text-sm text-green-600 bg-green-500/10 border border-green-500/20 rounded px-3 py-2">{profileSuccess}</p>}
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="First name"
                  type="text"
                  value={profileForm.firstName}
                  onChange={(e) => setProfileForm((f) => ({ ...f, firstName: e.target.value }))}
                  placeholder={user.firstName ?? 'First name'}
                  autoComplete="given-name"
                />
                <Input
                  label="Last name"
                  type="text"
                  value={profileForm.lastName}
                  onChange={(e) => setProfileForm((f) => ({ ...f, lastName: e.target.value }))}
                  placeholder={user.lastName ?? 'Last name'}
                  autoComplete="family-name"
                />
              </div>
              <Input
                label="Username"
                type="text"
                value={profileForm.username}
                onChange={(e) => setProfileForm((f) => ({ ...f, username: e.target.value }))}
                placeholder={user.username ?? 'username'}
                autoComplete="username"
              />
              <p className="text-xs text-foreground/50">Only fill in fields you want to change. Leave blank to keep current values.</p>
              <Button type="submit" size="sm" isLoading={profileLoading}>Save Changes</Button>
            </form>
          </div>
        )}
      </section>

      {/* Digital Library — only renders if user has downloads */}
      <DigitalLibraryPanel />

      {/* Order History */}
      <section className="bg-surface border border-border rounded-xl mb-6 overflow-hidden">
        <button
          onClick={() => setActiveSection(activeSection === 'orders' ? null : 'orders')}
          className="w-full flex items-center justify-between px-6 py-4 hover:bg-surface-raised transition-colors"
        >
          <div className="flex items-center gap-3">
            <ShoppingBag className="w-5 h-5 text-accent" />
            <span className="font-semibold">Order History</span>
          </div>
          <ChevronRight className={`w-4 h-4 text-foreground/40 transition-transform ${activeSection === 'orders' ? 'rotate-90' : ''}`} />
        </button>

        {activeSection === 'orders' && (
          <div className="border-t border-border px-6 py-4">
            {ordersLoading ? (
              <p className="text-sm text-foreground/60">Loading orders…</p>
            ) : orders.length === 0 ? (
              <p className="text-sm text-foreground/60">No orders yet.</p>
            ) : (
              <div className="space-y-3">
                {orders.map((order) => (
                  <div key={order.id} className="py-2 border-b border-border last:border-0">
                    <div className="flex items-center justify-between text-sm">
                      <div>
                        <p className="font-medium font-mono text-xs text-foreground/50">{order.order_number}</p>
                        <p className="font-medium">{formatPrice(order.total)}</p>
                        <p className="text-foreground/50 text-xs">{formatDate(order.created_at)}</p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className={`capitalize text-xs px-2 py-0.5 rounded-full ${orderStatusClass(order.status)}`}>{order.status}</span>
                        <Link href={`/order-confirmation?order=${order.id}`} className="text-accent hover:underline text-xs">
                          View
                        </Link>
                      </div>
                    </div>
                  </div>
                ))}
                {orders.length === 5 && (
                  <p className="text-xs text-foreground/50 text-center pt-1">Showing 5 most recent orders.</p>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Comment & Review History */}
      <section className="bg-surface border border-border rounded-xl mb-6 overflow-hidden">
        <button
          onClick={() => setActiveSection(activeSection === 'comments' ? null : 'comments')}
          className="w-full flex items-center justify-between px-6 py-4 hover:bg-surface-raised transition-colors"
        >
          <div className="flex items-center gap-3">
            <MessageSquare className="w-5 h-5 text-accent" />
            <span className="font-semibold">Comments &amp; Reviews</span>
          </div>
          <ChevronRight className={`w-4 h-4 text-foreground/40 transition-transform ${activeSection === 'comments' ? 'rotate-90' : ''}`} />
        </button>

        {activeSection === 'comments' && (
          <div className="border-t border-border px-6 py-4">
            {commentsLoading ? (
              <p className="text-sm text-foreground/60">Loading…</p>
            ) : comments.length === 0 ? (
              <p className="text-sm text-foreground/60">No comments or reviews yet.</p>
            ) : (
              <div className="space-y-1">
                {comments.map((c) => {
                  const overallRating = c.ratings?.find((r) => r.title === 'Overall');
                  const target = c.article
                    ? { href: articlePath(c.article.slug), name: c.article.title }
                    : c.product
                    ? { href: productPath(c.product.slug), name: c.product.title }
                    : null;
                  const commentHref = target ? `${target.href}#comment-${c.id}` : null;

                  if (editingCommentId === c.id) {
                    return (
                      <div key={c.id} className="py-3 border-b border-border last:border-0">
                        <CommentForm
                          commentId={c.id}
                          articleId={c.article_id ?? undefined}
                          productId={c.product_id ?? undefined}
                          isProduct={!!c.product_id}
                          initialContent={c.content}
                          initialTitle={c.title ?? ''}
                          initialRatings={c.ratings?.map(({ title, value }) => ({ title, value })) ?? []}
                          onSuccess={() => { setEditingCommentId(null); mutateComments(); }}
                          onCancel={() => setEditingCommentId(null)}
                        />
                      </div>
                    );
                  }

                  return (
                    <div key={c.id} className="py-3 border-b border-border last:border-0 text-sm">
                      {/* Article / product attribution */}
                      {target && (
                        <Link
                          href={target.href}
                          className="inline-flex items-center gap-1 text-xs text-accent hover:underline mb-1"
                        >
                          <ExternalLink className="w-3 h-3" />
                          {target.name}
                        </Link>
                      )}
                      {/* Rating */}
                      {overallRating && (
                        <div className="flex items-center gap-0.5 mb-1">
                          {Array.from({ length: 5 }).map((_, i) => (
                            <Star
                              key={i}
                              className={`w-3 h-3 ${i < overallRating.value ? 'fill-amber-400 text-amber-400' : 'text-foreground/20'}`}
                            />
                          ))}
                        </div>
                      )}
                      {c.title && <p className="font-medium mb-0.5">{c.title}</p>}
                      {/* Comment body — links to comment anchor */}
                      {commentHref ? (
                        <Link href={commentHref} className="text-foreground/70 hover:text-foreground line-clamp-2 block">
                          {c.content}
                        </Link>
                      ) : (
                        <p className="text-foreground/70 line-clamp-2">{c.content}</p>
                      )}
                      {/* Footer: date + edit */}
                      <div className="flex items-center justify-between mt-1">
                        <p className="text-foreground/40 text-xs">{formatDate(c.created_at)}</p>
                        <button
                          onClick={() => setEditingCommentId(c.id)}
                          className="p-1 text-foreground/40 hover:text-accent transition-colors rounded"
                          aria-label="Edit comment"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {comments.length === 5 && (
                  <p className="text-xs text-foreground/50 text-center pt-1">Showing 5 most recent.</p>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Addresses */}
      <section className="bg-surface border border-border rounded-xl mb-6 overflow-hidden">
        <button
          onClick={() => setActiveSection(activeSection === 'addresses' ? null : 'addresses')}
          className="w-full flex items-center justify-between px-6 py-4 hover:bg-surface-raised transition-colors"
        >
          <div className="flex items-center gap-3">
            <MapPin className="w-5 h-5 text-accent" />
            <span className="font-semibold">Saved Addresses</span>
            {addressList && addressList.length > 0 && (
              <span className="text-xs text-foreground/50">{addressList.length} saved</span>
            )}
          </div>
          <ChevronRight className={`w-4 h-4 text-foreground/40 transition-transform ${activeSection === 'addresses' ? 'rotate-90' : ''}`} />
        </button>
        {activeSection === 'addresses' && (
          <div className="px-6 pb-6 space-y-4">
            {/* Address list */}
            {addressList && addressList.length > 0 ? (
              <div className="space-y-2">
                {addressList.map((addr) => (
                  <div key={addr.id} className="flex items-start justify-between gap-3 p-3 rounded-lg border border-border bg-background">
                    <div className="text-sm">
                      {addr.label && <p className="font-medium">{addr.label}</p>}
                      {addr.full_name && <p className="text-foreground/80">{addr.full_name}</p>}
                      <p className="text-foreground/60">{addr.street}</p>
                      <p className="text-foreground/60">{addr.city}, {addr.state} {addr.postal_code}</p>
                      <p className="text-foreground/60">{addr.country}</p>
                      {addr.is_default && (
                        <span className="inline-flex items-center gap-1 text-xs text-accent mt-1"><Check className="w-3 h-3" /> Default</span>
                      )}
                    </div>
                    <div className="flex flex-col gap-1 shrink-0">
                      {!addr.is_default && (
                        <button onClick={() => handleSetDefault(addr.id)} className="text-xs text-accent hover:underline">Set default</button>
                      )}
                      <button onClick={() => handleDeleteAddress(addr.id)} className="text-xs text-red-500 hover:underline">Delete</button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-foreground/50">No saved addresses yet.</p>
            )}

            {/* Add address */}
            {addingAddress ? (
              <form onSubmit={handleAddAddress} className="space-y-3 pt-2 border-t border-border">
                <p className="text-sm font-medium">New address</p>
                <div className="grid grid-cols-2 gap-3">
                  <Input label="Full name (optional)" type="text" value={addressForm.full_name} onChange={(e) => setAddressForm((p) => ({ ...p, full_name: e.target.value }))} />
                  <Input label="Label (optional)" type="text" value={addressForm.label} onChange={(e) => setAddressForm((p) => ({ ...p, label: e.target.value }))} placeholder="Home, Office…" />
                </div>
                <Input label="Street" type="text" value={addressForm.street} onChange={(e) => setAddressForm((p) => ({ ...p, street: e.target.value }))} required placeholder="123 Main St" />
                <div className="grid grid-cols-2 gap-3">
                  <Input label="City" type="text" value={addressForm.city} onChange={(e) => setAddressForm((p) => ({ ...p, city: e.target.value }))} required />
                  <Input label="State" type="text" value={addressForm.state} onChange={(e) => setAddressForm((p) => ({ ...p, state: e.target.value }))} required />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Input label="Postal code" type="text" value={addressForm.postal_code} onChange={(e) => setAddressForm((p) => ({ ...p, postal_code: e.target.value }))} required />
                  <div>
                    <label className="block text-sm font-medium text-foreground mb-1">Country</label>
                    <select value={addressForm.country} onChange={(e) => setAddressForm((p) => ({ ...p, country: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-foreground/20 bg-background text-sm">
                      <option value="US">United States</option>
                      <option value="CA">Canada</option>
                      <option value="GB">United Kingdom</option>
                      <option value="AU">Australia</option>
                    </select>
                  </div>
                </div>
                {addressError && <p className="text-sm text-red-500">{addressError}</p>}
                {addressSuccess && <p className="text-sm text-green-600">{addressSuccess}</p>}
                <div className="flex gap-2">
                  <Button type="submit" size="sm" isLoading={addressSaving}>Save</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => { setAddingAddress(false); setAddressError(''); }}>Cancel</Button>
                </div>
              </form>
            ) : (
              <button onClick={() => setAddingAddress(true)} className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline">
                <Plus className="w-4 h-4" /> Add address
              </button>
            )}
          </div>
        )}
      </section>

      {/* Bot access */}
      <section className="bg-surface border border-border rounded-xl mb-6 overflow-hidden">
        <button
          onClick={() => setActiveSection(activeSection === 'bot' ? null : 'bot')}
          className="w-full flex items-center justify-between px-6 py-4 hover:bg-surface-raised transition-colors"
        >
          <div className="flex items-center gap-3">
            <Bot className="w-5 h-5 text-accent" />
            <span className="font-semibold">Bot access</span>
          </div>
          <ChevronRight className={`w-4 h-4 text-foreground/40 transition-transform ${activeSection === 'bot' ? 'rotate-90' : ''}`} />
        </button>
        {activeSection === 'bot' && (
          <div className="border-t border-border px-6 py-4">
            <AgentTokenManager client={api} endpoint="customer" stepUp="password" />
          </div>
        )}
      </section>

      {/* Reading list (hidden entirely when the endpoint 404s) */}
      {user && readingLoading && (
        <section aria-hidden="true" className="bg-surface border border-border rounded-xl mb-6 px-6 py-4 h-[58px] animate-pulse" />
      )}
      {readingSummary && (
        <section className="bg-surface border border-border rounded-xl mb-6 overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4">
            <div className="flex items-center gap-3">
              <BookOpen className="w-5 h-5 text-accent" />
              <div>
                <span className="font-semibold">Reading list</span>
                <p className="text-xs text-foreground/60">
                  {readingSummary.total} {readingSummary.total === 1 ? 'book' : 'books'}
                  {readingSummary.last_import_at ? ` · last import ${formatDate(readingSummary.last_import_at)}` : ''}
                </p>
              </div>
            </div>
            <Link href="/account/reading-list" className="text-sm text-accent hover:underline">Manage</Link>
          </div>
        </section>
      )}

      {/* Notifications */}
      <section className="bg-surface border border-border rounded-xl mb-6 overflow-hidden">
        <button
          onClick={() => setActiveSection(activeSection === 'notifications' ? null : 'notifications')}
          className="w-full flex items-center justify-between px-6 py-4 hover:bg-surface-raised transition-colors"
        >
          <div className="flex items-center gap-3">
            <Bell className="w-5 h-5 text-accent" />
            <span className="font-semibold">Notifications</span>
          </div>
          <ChevronRight className={`w-4 h-4 text-foreground/40 transition-transform ${activeSection === 'notifications' ? 'rotate-90' : ''}`} />
        </button>
        {activeSection === 'notifications' && (
          <div className="border-t border-border px-6 py-4 space-y-5">
            <div>
              <h3 className="text-sm font-semibold text-foreground/80 mb-2">System Emails</h3>
              <p className="text-xs text-foreground/50 mb-3">These emails are sent automatically and cannot be disabled:</p>
              <ul className="text-sm text-foreground/60 space-y-1 list-disc list-inside">
                <li>Account verification — sent when you register</li>
                <li>Password reset — sent when you request a reset</li>
                <li>Order confirmation — sent after every purchase</li>
                <li>Digital product delivery — added to your account library</li>
              </ul>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-foreground/80 mb-2">Subscription Preferences</h3>
              <p className="text-xs text-foreground/50 mb-3">
                We don&apos;t spam. No daily or weekly digests — just one email when a new article or product is published,
                or in the very rare instance we need to send an all-hands alert.
              </p>
              {[
                { key: 'subscribe_new_articles' as const, label: 'New Articles', desc: 'Get an email when a new article is published' },
                { key: 'subscribe_new_products' as const, label: 'New Products', desc: 'Get an email when a new product is added to the shop' },
                { key: 'subscribe_news_alerts' as const, label: 'News & Alerts', desc: 'Receive occasional news and announcements' },
              ].map(({ key, label, desc }) => (
                <div key={key} className="flex items-start gap-3 py-2.5 border-b border-border last:border-0">
                  <input
                    type="checkbox"
                    id={key}
                    checked={subPrefs?.[key] ?? false}
                    disabled={subSaving === key}
                    onChange={async (e) => {
                      setSubSaving(key);
                      setSubSaved(null);
                      try {
                        await api.patch('/subscriptions/preferences', { [key]: e.target.checked });
                        mutateSubPrefs();
                        setSubSaved(key);
                        setTimeout(() => setSubSaved(null), 2000);
                      } catch { /* ignore */ } finally {
                        setSubSaving(null);
                      }
                    }}
                    className="mt-0.5 w-4 h-4 rounded border-border cursor-pointer"
                  />
                  <label htmlFor={key} className="flex-1 cursor-pointer">
                    <span className="text-sm font-medium text-foreground/90">{label}</span>
                    {subSaved === key && <span className="ml-2 text-xs text-green-500">Saved</span>}
                    <p className="text-xs text-foreground/50">{desc}</p>
                  </label>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Change Password */}
      <section className="bg-surface border border-border rounded-xl mb-6 overflow-hidden">
        <button
          onClick={() => setActiveSection(activeSection === 'password' ? null : 'password')}
          className="w-full flex items-center justify-between px-6 py-4 hover:bg-surface-raised transition-colors"
        >
          <div className="flex items-center gap-3">
            <Lock className="w-5 h-5 text-accent" />
            <span className="font-semibold">Change Password</span>
          </div>
          <ChevronRight className={`w-4 h-4 text-foreground/40 transition-transform ${activeSection === 'password' ? 'rotate-90' : ''}`} />
        </button>

        {activeSection === 'password' && (
          <div className="border-t border-border px-6 py-4">
            <form onSubmit={handlePasswordChange} className="space-y-3">
              {pwError && <p className="text-sm text-red-500 bg-red-500/10 border border-red-500/20 rounded px-3 py-2">{pwError}</p>}
              {pwSuccess && <p className="text-sm text-green-600 bg-green-500/10 border border-green-500/20 rounded px-3 py-2">{pwSuccess} Redirecting…</p>}
              <PasswordInput
                label="Current password"
                name="currentPassword"
                value={pwForm.currentPassword}
                onChange={(e) => setPwForm((f) => ({ ...f, currentPassword: e.target.value }))}
                required
                autoComplete="current-password"
              />
              <PasswordInput
                label="New password"
                name="newPassword"
                value={pwForm.newPassword}
                onChange={(e) => setPwForm((f) => ({ ...f, newPassword: e.target.value }))}
                required
                autoComplete="new-password"
                hint={PASSWORD_HINT}
              />
              <PasswordInput
                label="Confirm new password"
                name="confirm"
                value={pwForm.confirm}
                onChange={(e) => setPwForm((f) => ({ ...f, confirm: e.target.value }))}
                onBlur={() => setPwConfirmTouched(true)}
                required
                autoComplete="new-password"
                error={
                  pwConfirmTouched && pwForm.confirm.length > 0 && pwForm.newPassword !== pwForm.confirm
                    ? 'Passwords do not match'
                    : undefined
                }
              />
              <Button type="submit" size="sm" isLoading={pwLoading}>Update Password</Button>
            </form>
          </div>
        )}
      </section>

      {/* Delete Account */}
      <section className="bg-surface border border-red-500/20 rounded-xl overflow-hidden">
        <button
          onClick={() => setActiveSection(activeSection === 'delete' ? null : 'delete')}
          className="w-full flex items-center justify-between px-6 py-4 hover:bg-red-500/5 transition-colors"
        >
          <div className="flex items-center gap-3">
            <Trash2 className="w-5 h-5 text-red-500" />
            <span className="font-semibold text-red-500">Delete Account</span>
          </div>
          <ChevronRight className={`w-4 h-4 text-red-500/40 transition-transform ${activeSection === 'delete' ? 'rotate-90' : ''}`} />
        </button>

        {activeSection === 'delete' && (
          <div className="border-t border-red-500/20 px-6 py-4">
            <p className="text-sm text-foreground/70 mb-4">
              This action is permanent and cannot be undone. Enter your password to confirm.
            </p>
            <form onSubmit={handleDeleteAccount} className="space-y-3">
              {deleteError && <p className="text-sm text-red-500 bg-red-500/10 border border-red-500/20 rounded px-3 py-2">{deleteError}</p>}
              <PasswordInput
                label="Password"
                name="deletePassword"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                required
                autoComplete="current-password"
              />
              <Button type="submit" variant="danger" size="sm" isLoading={deleteLoading}>
                Permanently Delete My Account
              </Button>
            </form>
          </div>
        )}
      </section>
    </div>
  );
}
