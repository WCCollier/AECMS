'use client';

import React, { useState, useEffect, useCallback } from 'react';
import useSWR from 'swr';
import { Save, Send, CheckCircle, XCircle, Loader2, Eye, EyeOff } from 'lucide-react';
import adminApi from '@/lib/adminApi';
import { ImageField } from '@/components/admin/ImageField';

const fetcher = (url: string) => adminApi.get(url).then((r) => r.data);
const publicFetcher = (url: string) => fetch(url).then((r) => r.json());

type TabId = 'general' | 'identity' | 'email' | 'payment' | 'storage' | 'seo' | 'notifications';

interface DeployProfile {
  storageProvider: string;
  emailProvider: string;
  kmsProvider: string;
  appUrl: string;
  envKeys: string[];
}

const ALL_TABS: { id: TabId; label: string; requiredCap?: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'identity', label: 'Site Identity' },
  { id: 'email', label: 'Email / SMTP' },
  { id: 'payment', label: 'Payment Providers' },
  { id: 'storage', label: 'File Storage' },
  { id: 'seo', label: 'SEO' },
  { id: 'notifications', label: 'Notifications', requiredCap: 'broadcast.config' },
];

const TIMEZONES = [
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'America/Anchorage', 'Pacific/Honolulu', 'UTC', 'Europe/London', 'Europe/Paris',
  'Europe/Berlin', 'Europe/Moscow', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Bangkok',
  'Asia/Tokyo', 'Asia/Shanghai', 'Australia/Sydney', 'Pacific/Auckland',
];

function FieldRow({ label, help, children }: { label: React.ReactNode; help?: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-3 gap-4 items-start py-4 border-b border-neutral-800 last:border-0">
      <div>
        <label className="text-sm font-medium text-neutral-200">{label}</label>
        {help && <p className="text-xs text-neutral-500 mt-0.5">{help}</p>}
      </div>
      <div className="col-span-2">{children}</div>
    </div>
  );
}

function TextInput({
  value, onChange, placeholder, type = 'text',
}: { value: string; onChange: (v: string) => void; placeholder?: string; type?: string }) {
  return (
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full bg-neutral-900 border border-neutral-700 rounded px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-neutral-500"
    />
  );
}

function SecretInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        type={show ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? '••••••••'}
        className="w-full bg-neutral-900 border border-neutral-700 rounded px-3 py-2 pr-10 text-sm text-neutral-100 focus:outline-none focus:border-neutral-500"
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-300"
      >
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}

function Select({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full bg-neutral-900 border border-neutral-700 rounded px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-neutral-500"
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

function SaveBar({ onSave, saving, saved, dirty }: { onSave: () => void; saving: boolean; saved: boolean; dirty: boolean }) {
  return (
    <div className="flex items-center justify-between pt-4 mt-4 border-t border-neutral-800">
      <span className="text-xs text-neutral-500">{dirty ? 'Unsaved changes' : saved ? 'Saved' : ''}</span>
      <button
        onClick={onSave}
        disabled={saving || !dirty}
        className="flex items-center gap-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium px-4 py-2 rounded"
      >
        {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
        {saving ? 'Saving…' : 'Save Changes'}
      </button>
    </div>
  );
}

function EnvBadge() {
  return (
    <span className="ml-2 inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium bg-blue-900/40 text-blue-300 border border-blue-700/50 rounded">
      env var
    </span>
  );
}

function EnvReadOnlyInput({ value, placeholder }: { value: string; placeholder?: string }) {
  return (
    <div className="relative">
      <input
        type="text"
        value={value}
        readOnly
        placeholder={placeholder}
        className="w-full bg-neutral-950 border border-neutral-700 border-dashed rounded px-3 py-2 text-sm text-neutral-400 cursor-default focus:outline-none"
      />
    </div>
  );
}

export function SettingsClient() {
  const [activeTab, setActiveTab] = useState<TabId>('general');
  const { data: allSettings, mutate } = useSWR<Record<string, string>>('/settings', fetcher);
  const { data: profile } = useSWR<DeployProfile>('/api-proxy/setup/profile', publicFetcher);
  const envKeys = new Set(profile?.envKeys ?? []);

  // Resolve current user caps to filter capability-gated tabs
  const [userCaps, setUserCaps] = useState<string[]>([]);
  useEffect(() => {
    const stored = typeof window !== 'undefined' ? sessionStorage.getItem('admin_user') : null;
    if (!stored) return;
    try {
      const u = JSON.parse(stored);
      adminApi.get(`/capabilities/users/${u.id}`).then((res) => {
        setUserCaps((res.data as { name: string }[]).map((c) => c.name));
      }).catch(() => {});
    } catch { /* ignore */ }
  }, []);
  const TABS = ALL_TABS.filter((t) => !t.requiredCap || userCaps.includes(t.requiredCap));

  const [fields, setFields] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pages list for homepage picker
  const { data: pagesData } = useSWR<{ data: { id: string; title: string; slug: string }[] }>(
    fields['general.homepage_mode'] === 'static_page' ? '/pages?limit=100&status=published' : null,
    fetcher,
  );
  const publishedPages = pagesData?.data ?? [];

  // Roles list for default registration role picker
  const { data: rolesData } = useSWR<{ id: string; name: string; label: string }[]>(
    activeTab === 'general' ? '/roles' : null,
    fetcher,
  );
  const availableRoles = (rolesData ?? []).filter((r) => r.name !== 'guest');


  // Email test state
  const [emailTesting, setEmailTesting] = useState(false);
  const [emailTestResult, setEmailTestResult] = useState<{ success: boolean; message: string } | null>(null);

  // Broadcast clear-settings confirmation
  const [clearBroadcastConfirm, setClearBroadcastConfirm] = useState(false);

  // Payment verify state
  const [stripeStatus, setStripeStatus] = useState<'idle' | 'checking' | 'ok' | 'error'>('idle');
  const [stripeError, setStripeError] = useState('');
  const [paypalStatus, setPaypalStatus] = useState<'idle' | 'checking' | 'ok' | 'error'>('idle');
  const [paypalError, setPaypalError] = useState('');

  useEffect(() => {
    if (allSettings) {
      setFields(allSettings);
      setDirty(false);
    }
  }, [allSettings]);

  const set = useCallback((key: string, value: string) => {
    setFields((f) => ({ ...f, [key]: value }));
    setDirty(true);
    setSaved(false);
  }, []);

  const f = (key: string) => fields[key] ?? '';

  const TAB_ENDPOINT: Record<TabId, string> = {
    general:       '/settings/general',
    identity:      '/settings/general',
    email:         '/settings/email',
    payment:       '/settings/payments',
    storage:       '/settings/storage',
    seo:           '/settings/seo',
    notifications: '/settings/notifications',
  };

  const TAB_PREFIXES: Record<TabId, string[]> = {
    general:       ['general.', 'identity.', 'security.'],
    identity:      ['general.', 'identity.'],
    email:         ['email.'],
    payment:       ['payment.'],
    storage:       ['storage.'],
    seo:           ['seo.'],
    notifications: ['subscription.'],
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const endpoint = TAB_ENDPOINT[activeTab];
      const prefixes = TAB_PREFIXES[activeTab];
      const updates = Object.fromEntries(
        Object.entries(fields).filter(([k]) => prefixes.some((p) => k.startsWith(p))),
      );
      await adminApi.patch(endpoint, { updates });
      await mutate();
      setSaved(true);
      setDirty(false);
    } catch (err: any) {
      setError(err?.response?.data?.message ?? 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const emailFieldsFilled = Boolean(
    f('email.smtp_host') && f('email.smtp_port') && f('email.smtp_user') && f('email.system_from'),
  );

  const handleTestEmail = async () => {
    setEmailTesting(true);
    setEmailTestResult(null);
    try {
      const config: Record<string, string> = {};
      for (const key of ['email.smtp_host', 'email.smtp_port', 'email.smtp_security',
                          'email.smtp_user', 'email.smtp_pass_enc',
                          'email.system_from', 'email.from_name']) {
        if (f(key)) config[key] = f(key);
      }
      const res = await adminApi.post('/settings/test-email-preview', config);
      setEmailTestResult(res.data);
    } catch (err: any) {
      setEmailTestResult({ success: false, message: err?.response?.data?.message ?? 'Request failed' });
    } finally {
      setEmailTesting(false);
    }
  };

  const handleVerifyStripe = async () => {
    setStripeStatus('checking');
    setStripeError('');
    try {
      await adminApi.post('/payments/verify/stripe');
      setStripeStatus('ok');
    } catch (err: any) {
      setStripeStatus('error');
      setStripeError(err?.response?.data?.message ?? 'Stripe connection failed');
    }
  };

  const handleVerifyPayPal = async () => {
    setPaypalStatus('checking');
    setPaypalError('');
    try {
      await adminApi.post('/payments/verify/paypal');
      setPaypalStatus('ok');
    } catch (err: any) {
      setPaypalStatus('error');
      setPaypalError(err?.response?.data?.message ?? 'PayPal connection failed');
    }
  };

  const [storageStatus, setStorageStatus] = useState<'idle' | 'checking' | 'ok' | 'error'>('idle');
  const [storageMessage, setStorageMessage] = useState('');

  const storageFieldsFilled = (() => {
    const pType = f('storage.provider_type') || profile?.storageProvider || 'local';
    if (pType === 'local') return true;
    if (pType === 'gcs') return Boolean(f('storage.gcs_bucket_media') && f('storage.gcs_bucket_digital'));
    if (pType === 's3') return Boolean(f('storage.s3_bucket_media') && f('storage.s3_bucket_digital') && f('storage.s3_access_key_id'));
    return false;
  })();

  const handleTestStorage = async () => {
    setStorageStatus('checking');
    setStorageMessage('');
    try {
      const config: Record<string, string> = {};
      const storageKeys = [
        'storage.provider_type', 'storage.gcs_bucket_media', 'storage.gcs_bucket_digital',
        'storage.gcs_project_id', 'storage.gcs_credentials_json_enc', 'storage.gcs_endpoint',
        'storage.s3_bucket_media', 'storage.s3_bucket_digital', 'storage.s3_region',
        'storage.s3_endpoint', 'storage.s3_access_key_id', 'storage.s3_secret_access_key_enc',
      ];
      for (const key of storageKeys) {
        if (f(key)) config[key] = f(key);
      }
      const res = await adminApi.post<{ success: boolean; provider: string; message: string }>(
        '/settings/test-storage-preview',
        config,
      );
      if (res.data.success) {
        setStorageStatus('ok');
        setStorageMessage(res.data.message);
      } else {
        setStorageStatus('error');
        setStorageMessage(res.data.message);
      }
    } catch (err: any) {
      setStorageStatus('error');
      setStorageMessage(err?.response?.data?.message ?? 'Storage test failed');
    }
  };

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <h1 className="text-2xl font-bold text-neutral-100 mb-6">Settings</h1>

      {/* Tab bar */}
      <div className="flex gap-1 border-b border-neutral-800 mb-6">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-2 text-sm font-medium rounded-t transition-colors ${
              activeTab === tab.id
                ? 'bg-neutral-800 text-neutral-100 border-b-2 border-blue-500'
                : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mb-4 p-3 bg-red-900/30 border border-red-700 rounded text-red-300 text-sm">
          {error}
        </div>
      )}

      {/* ─── General ─── */}
      {activeTab === 'general' && (
        <div>
          <FieldRow label="Site Title" help="Displayed in browser tabs and emails">
            <TextInput value={f('general.site_title')} onChange={(v) => set('general.site_title', v)} />
          </FieldRow>
          <FieldRow label="Tagline" help="Short description shown in the site header">
            <TextInput value={f('general.tagline')} onChange={(v) => set('general.tagline', v)} />
          </FieldRow>
          <FieldRow label="Timezone">
            <Select
              value={f('general.timezone') || 'America/New_York'}
              onChange={(v) => set('general.timezone', v)}
              options={TIMEZONES.map((tz) => ({ value: tz, label: tz }))}
            />
          </FieldRow>
          <FieldRow label="Date Format">
            <Select
              value={f('general.date_format') || 'MMM D, YYYY'}
              onChange={(v) => set('general.date_format', v)}
              options={[
                { value: 'MMM D, YYYY', label: 'Jun 17, 2026' },
                { value: 'D MMM YYYY', label: '17 Jun 2026' },
                { value: 'YYYY-MM-DD', label: '2026-06-17' },
              ]}
            />
          </FieldRow>
          <FieldRow label="Homepage" help="What visitors see when they arrive at the root URL (/)">
            <div className="space-y-4">
              <label className="flex items-start gap-3 cursor-pointer group">
                <input
                  type="radio"
                  name="homepage_mode"
                  value="latest_articles"
                  checked={f('general.homepage_mode') !== 'static_page'}
                  onChange={() => set('general.homepage_mode', 'latest_articles')}
                  className="accent-blue-500 mt-0.5"
                />
                <div>
                  <span className="text-sm font-medium text-neutral-200">Article Feed</span>
                  <p className="text-xs text-neutral-500 mt-0.5">Visitors arriving at / are redirected to /articles</p>
                </div>
              </label>
              <label className="flex items-start gap-3 cursor-pointer group">
                <input
                  type="radio"
                  name="homepage_mode"
                  value="static_page"
                  checked={f('general.homepage_mode') === 'static_page'}
                  onChange={() => set('general.homepage_mode', 'static_page')}
                  className="accent-blue-500 mt-0.5"
                />
                <div>
                  <span className="text-sm font-medium text-neutral-200">Custom Page</span>
                  <p className="text-xs text-neutral-500 mt-0.5">A specific page from your Pages library is displayed at /</p>
                </div>
              </label>
              {f('general.homepage_mode') === 'static_page' && (
                <div className="ml-7 space-y-2">
                  <select
                    value={f('general.homepage_page_id')}
                    onChange={(e) => set('general.homepage_page_id', e.target.value)}
                    className="w-full bg-neutral-900 border border-neutral-700 rounded px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-neutral-500"
                  >
                    <option value="">— select a page —</option>
                    {publishedPages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}{p.slug === '_home_' ? ' (built-in homepage)' : ''}
                      </option>
                    ))}
                  </select>
                  {f('general.homepage_page_id') && (() => {
                    const selected = publishedPages.find((p) => p.id === f('general.homepage_page_id'));
                    return selected ? (
                      <p className="text-xs text-neutral-500">
                        Edit this page at{' '}
                        <a
                          href={`/admin/pages/${selected.id}/edit`}
                          className="text-blue-400 hover:underline"
                        >
                          Admin → Pages → {selected.title}
                        </a>
                      </p>
                    ) : null;
                  })()}
                  {/* Warning when no effective published homepage exists */}
                  {(() => {
                    const designatedId = f('general.homepage_page_id');
                    const designatedPublished = designatedId && publishedPages.some((p) => p.id === designatedId);
                    const homePagePublished = publishedPages.some((p) => p.slug === '_home_');
                    if (designatedId && !designatedPublished) {
                      return (
                        <p className="text-xs text-amber-400 flex items-start gap-1.5">
                          <span className="mt-0.5">⚠</span>
                          The selected page is not currently published. Your site will fall back to the _home_ page{homePagePublished ? '.' : ' — which is also not published. Visitors will be redirected to /articles.'}
                        </p>
                      );
                    }
                    if (!designatedId && !homePagePublished) {
                      return (
                        <p className="text-xs text-amber-400 flex items-start gap-1.5">
                          <span className="mt-0.5">⚠</span>
                          No published homepage found. Visitors will be redirected to /articles until you publish a page here or publish the built-in _home_ page.
                        </p>
                      );
                    }
                    return null;
                  })()}
                </div>
              )}
            </div>
          </FieldRow>
          <FieldRow
            label="Default Registration Role"
            help="Role assigned to new accounts when they register. Changing this does not affect existing users."
          >
            <select
              value={f('general.default_role') || 'member'}
              onChange={(e) => set('general.default_role', e.target.value)}
              className="w-full bg-neutral-900 border border-neutral-700 rounded px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-neutral-500"
            >
              {availableRoles.length > 0
                ? availableRoles.map((r) => (
                    <option key={r.name} value={r.name}>{r.label}</option>
                  ))
                : <option value="member">Member</option>}
            </select>
            <p className="text-xs text-neutral-500 mt-1">
              Manage available roles in{' '}
              <a href="/admin/roles" className="text-blue-400 hover:underline">Admin → Roles</a>.
              The default role cannot be deleted until another role is set as default.
            </p>
          </FieldRow>
          <FieldRow
            label="Require Registration Approval"
            help="When on, new accounts must be approved by an admin before they can log in."
          >
            <label className="flex items-center gap-3 cursor-pointer">
              <div
                onClick={() => set('general.require_registration_approval', f('general.require_registration_approval') === 'true' ? 'false' : 'true')}
                className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer ${
                  f('general.require_registration_approval') === 'true'
                    ? 'bg-blue-600'
                    : 'bg-neutral-700'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${
                    f('general.require_registration_approval') === 'true' ? 'translate-x-5' : ''
                  }`}
                />
              </div>
              <span className="text-sm text-neutral-300">
                {f('general.require_registration_approval') === 'true' ? 'Enabled' : 'Disabled'}
              </span>
            </label>
            {f('general.require_registration_approval') === 'true' && (
              <p className="text-xs text-amber-400 mt-2 flex items-start gap-1.5">
                <span>⚠</span>
                <span>
                  Approval is active. Existing verified users will not be affected.
                  Pending registrations are reviewed at{' '}
                  <a href="/admin/registrations" className="underline">Admin → Registrations</a>.
                </span>
              </p>
            )}
          </FieldRow>
          <FieldRow
            label="CAPTCHA Site Key"
            help="Cloudflare Turnstile site key — safe to expose publicly. Shown on the registration form."
          >
            <TextInput
              value={f('security.turnstile_site_key')}
              onChange={(v) => set('security.turnstile_site_key', v)}
              placeholder="0x4AAAAAAA…"
            />
            {f('security.turnstile_site_key') && f('security.turnstile_secret_key_enc') && (
              <p className="text-xs text-green-500 mt-1 flex items-center gap-1">
                <span>✓</span> CAPTCHA active — widget will appear on the registration form.
              </p>
            )}
            {!f('security.turnstile_site_key') && (
              <p className="text-xs text-neutral-500 mt-1">
                Leave blank to disable CAPTCHA.{' '}
                <a
                  href="https://dash.cloudflare.com/?to=/:account/turnstile"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-400 hover:underline"
                >
                  Create a Turnstile site
                </a>{' '}
                (free, Managed widget type).
              </p>
            )}
          </FieldRow>
          <FieldRow
            label="CAPTCHA Secret Key"
            help="Turnstile secret key — stored encrypted, never sent to the browser."
          >
            <SecretInput
              value={f('security.turnstile_secret_key_enc')}
              onChange={(v) => set('security.turnstile_secret_key_enc', v)}
              placeholder="0x4AAAAAAA…"
            />
          </FieldRow>
          <SaveBar onSave={handleSave} saving={saving} saved={saved} dirty={dirty} />
        </div>
      )}

      {/* ─── Site Identity ─── */}
      {activeTab === 'identity' && (
        <div>
          <FieldRow
            label={<span className="flex items-center gap-2">Logo <span className="text-xs font-normal px-1.5 py-0.5 rounded bg-neutral-700 text-neutral-400">Not yet active</span></span>}
            help="Saved but not yet displayed — header logo rendering is a planned feature"
          >
            <ImageField
              value={f('identity.logo_url') || null}
              onChange={(url) => set('identity.logo_url', url ?? '')}
              emptyLabel="Select logo image"
            />
          </FieldRow>
          <FieldRow label="Favicon" help="Icon shown in browser tabs. Any image format works — modern browsers scale it automatically.">
            <ImageField
              value={f('identity.favicon_url') || null}
              onChange={(url) => set('identity.favicon_url', url ?? '')}
              emptyLabel="Select favicon image"
            />
          </FieldRow>
          <FieldRow
            label={<span className="flex items-center gap-2">Brand Color <span className="text-xs font-normal px-1.5 py-0.5 rounded bg-neutral-700 text-neutral-400">Not yet active</span></span>}
            help="Saved but not yet applied — use the Appearance tab to set your theme colours for now"
          >
            <div className="flex items-center gap-3">
              <input
                type="color"
                value={f('identity.brand_color') || '#6366f1'}
                onChange={(e) => set('identity.brand_color', e.target.value)}
                className="h-10 w-16 rounded border border-neutral-700 bg-neutral-900 cursor-pointer"
              />
              <TextInput
                value={f('identity.brand_color')}
                onChange={(v) => set('identity.brand_color', v)}
                placeholder="#6366f1"
              />
            </div>
          </FieldRow>
          <SaveBar onSave={handleSave} saving={saving} saved={saved} dirty={dirty} />
        </div>
      )}

      {/* ─── Email / SMTP ─── */}
      {activeTab === 'email' && (
        <div>
          <FieldRow label="SMTP Host">
            <TextInput value={f('email.smtp_host')} onChange={(v) => set('email.smtp_host', v)} placeholder="smtp.gmail.com" />
          </FieldRow>
          <FieldRow label="SMTP Port">
            <TextInput value={f('email.smtp_port')} onChange={(v) => set('email.smtp_port', v)} placeholder="587" type="number" />
          </FieldRow>
          <FieldRow label="Security">
            <Select
              value={f('email.smtp_security') || 'starttls'}
              onChange={(v) => set('email.smtp_security', v)}
              options={[
                { value: 'none', label: 'None' },
                { value: 'ssl', label: 'SSL (port 465)' },
                { value: 'starttls', label: 'STARTTLS (port 587)' },
              ]}
            />
          </FieldRow>
          <FieldRow label="Username">
            <TextInput value={f('email.smtp_user')} onChange={(v) => set('email.smtp_user', v)} placeholder="you@gmail.com" />
          </FieldRow>
          <FieldRow label="Password" help="Leave blank to keep existing password">
            <SecretInput value={f('email.smtp_pass_enc')} onChange={(v) => set('email.smtp_pass_enc', v)} />
          </FieldRow>
          <FieldRow label="System From Address" help="Used for all transactional emails: verification, password reset, order confirmation, digital delivery">
            <TextInput value={f('email.system_from')} onChange={(v) => set('email.system_from', v)} placeholder="noreply@yoursite.com" type="email" />
          </FieldRow>
          <FieldRow label="From Name">
            <TextInput value={f('email.from_name')} onChange={(v) => set('email.from_name', v)} placeholder="My Site" />
          </FieldRow>
          <FieldRow label="Notification From Address" help="Used for subscription emails and broadcasts. Falls back to System From Address if not set.">
            <TextInput value={f('email.notification_from')} onChange={(v) => set('email.notification_from', v)} placeholder="news@yoursite.com" type="email" />
          </FieldRow>
          <FieldRow label="Kindle From Address" help="Must be on Amazon's Approved Personal Document Email List. Used only for Send-to-Kindle delivery.">
            <TextInput value={f('email.kindle_from')} onChange={(v) => set('email.kindle_from', v)} placeholder="kindle@yoursite.com" type="email" />
          </FieldRow>

          <div className="pt-4 space-y-2">
            <div className="flex items-center gap-4">
              <button
                onClick={handleTestEmail}
                disabled={emailTesting || !emailFieldsFilled}
                className="flex items-center gap-2 bg-neutral-700 hover:bg-neutral-600 disabled:opacity-50 text-white text-sm px-4 py-2 rounded"
              >
                {emailTesting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                {emailTesting ? 'Sending…' : 'Send Test Email'}
              </button>
              {emailTestResult && (
                <span className={`flex items-center gap-1 text-sm ${emailTestResult.success ? 'text-green-400' : 'text-red-400'}`}>
                  {emailTestResult.success ? <CheckCircle size={14} /> : <XCircle size={14} />}
                  {emailTestResult.message}
                </span>
              )}
            </div>
            <p className="text-xs text-neutral-500">
              {emailFieldsFilled
                ? 'Test uses the values currently entered above. Save after a successful test.'
                : 'Fill in Host, Port, Username, and From Address to enable the test.'}
            </p>
          </div>

          {/* ─── Subscriber Broadcasts ─── */}
          <div className="border-t border-neutral-800 mt-8 pt-6">
            <h3 className="text-sm font-semibold text-neutral-200 mb-1">Subscriber Broadcasts</h3>
            <p className="text-xs text-neutral-500 mb-4">
              Article notifications, product notifications, and newsletters are broadcast emails — sent to groups of
              subscribers at once. Configure a provider below, or leave as SMTP to send individually via your relay above.
            </p>
            <FieldRow label="Broadcast service">
              <Select
                value={f('email.broadcast_provider') || ''}
                onChange={(v) => { set('email.broadcast_provider', v); setClearBroadcastConfirm(false); }}
                options={[
                  { value: '', label: 'None (SMTP per-subscriber delivery)' },
                  { value: 'resend', label: 'Resend Broadcast API' },
                ]}
              />
              {!f('email.broadcast_provider') && (
                <p className="text-xs text-neutral-500 mt-2">
                  Broadcast emails will be sent individually via your SMTP settings above. For large subscriber lists,
                  consider connecting a dedicated broadcast provider.
                </p>
              )}
            </FieldRow>

            {f('email.broadcast_provider') === 'resend' && (
              <>
                <FieldRow label="API Key" help="Resend API key — must have Broadcast access">
                  <SecretInput
                    value={f('email.broadcast_resend_api_key_enc')}
                    onChange={(v) => set('email.broadcast_resend_api_key_enc', v)}
                    placeholder="re_..."
                  />
                </FieldRow>
                <FieldRow label="Audience ID" help="UUID of the Resend Audience containing all site contacts">
                  <TextInput
                    value={f('email.broadcast_resend_audience_id')}
                    onChange={(v) => set('email.broadcast_resend_audience_id', v)}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  />
                </FieldRow>
                <FieldRow label="Articles Topic ID" help="Resend Topic UUID for new article notification broadcasts">
                  <TextInput
                    value={f('email.broadcast_resend_articles_topic_id')}
                    onChange={(v) => set('email.broadcast_resend_articles_topic_id', v)}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  />
                </FieldRow>
                <FieldRow label="Products Topic ID" help="Resend Topic UUID for new product notification broadcasts">
                  <TextInput
                    value={f('email.broadcast_resend_products_topic_id')}
                    onChange={(v) => set('email.broadcast_resend_products_topic_id', v)}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  />
                </FieldRow>
                <FieldRow label="News & Alerts Topic ID" help="Resend Topic UUID for admin newsletters and broadcast messages">
                  <TextInput
                    value={f('email.broadcast_resend_news_topic_id')}
                    onChange={(v) => set('email.broadcast_resend_news_topic_id', v)}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  />
                </FieldRow>
                <FieldRow label="Webhook Secret" help="Signing secret from Resend Webhooks dashboard. Register POST /email/webhooks/resend for the contact.unsubscribed event.">
                  <SecretInput
                    value={f('email.broadcast_resend_webhook_secret_enc')}
                    onChange={(v) => set('email.broadcast_resend_webhook_secret_enc', v)}
                    placeholder="whsec_..."
                  />
                </FieldRow>

                <div className="py-4 border-b border-neutral-800">
                  {!clearBroadcastConfirm ? (
                    <button
                      type="button"
                      onClick={() => setClearBroadcastConfirm(true)}
                      className="text-xs text-neutral-500 hover:text-red-400 transition-colors"
                    >
                      Revert to SMTP (clear broadcast provider)
                    </button>
                  ) : (
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-neutral-400">
                        This will revert broadcasts to SMTP delivery. Resend contact data is preserved.
                      </span>
                      <button
                        type="button"
                        onClick={() => { set('email.broadcast_provider', ''); setClearBroadcastConfirm(false); }}
                        className="text-xs text-red-400 hover:text-red-300 font-medium"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setClearBroadcastConfirm(false)}
                        className="text-xs text-neutral-500 hover:text-neutral-300"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          <SaveBar onSave={handleSave} saving={saving} saved={saved} dirty={dirty} />
        </div>
      )}

      {/* ─── Payment Providers ─── */}
      {activeTab === 'payment' && (
        <div className="space-y-8">
          {/* Stripe */}
          <div className="border border-neutral-800 rounded-lg p-4">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-neutral-200">Stripe</h3>
              {stripeStatus === 'ok' && <span className="flex items-center gap-1 text-xs text-green-400"><CheckCircle size={12} /> Connected</span>}
              {stripeStatus === 'error' && <span className="flex items-center gap-1 text-xs text-red-400"><XCircle size={12} /> {stripeError}</span>}
              {stripeStatus === 'idle' && <span className="text-xs text-neutral-500">Not verified</span>}
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Publishable Key</label>
                <TextInput value={f('payment.stripe_publishable_key')} onChange={(v) => set('payment.stripe_publishable_key', v)} placeholder="pk_test_..." />
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Secret Key</label>
                <SecretInput value={f('payment.stripe_secret_key_enc')} onChange={(v) => set('payment.stripe_secret_key_enc', v)} />
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Webhook Secret</label>
                <SecretInput value={f('payment.stripe_webhook_secret_enc')} onChange={(v) => set('payment.stripe_webhook_secret_enc', v)} placeholder="whsec_..." />
                <p className="text-xs text-neutral-500 mt-1">
                  In Stripe → Developers → Webhooks, create an endpoint with this URL and the events{' '}
                  <code>checkout.session.completed</code> and <code>checkout.session.expired</code>:
                </p>
                <code className="block text-xs text-neutral-300 bg-neutral-900 rounded px-2 py-1 mt-1 break-all select-all">
                  {typeof window !== 'undefined' ? window.location.origin : ''}/api-proxy/payments/webhooks/stripe
                </code>
              </div>
            </div>
            <button
              onClick={handleVerifyStripe}
              disabled={stripeStatus === 'checking'}
              className="mt-3 flex items-center gap-2 bg-neutral-700 hover:bg-neutral-600 disabled:opacity-50 text-white text-xs px-3 py-1.5 rounded"
            >
              {stripeStatus === 'checking' ? <Loader2 size={12} className="animate-spin" /> : null}
              Verify Stripe Connection
            </button>
          </div>

          {/* PayPal */}
          <div className="border border-neutral-800 rounded-lg p-4">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-neutral-200">PayPal</h3>
              {paypalStatus === 'ok' && <span className="flex items-center gap-1 text-xs text-green-400"><CheckCircle size={12} /> Connected</span>}
              {paypalStatus === 'error' && <span className="flex items-center gap-1 text-xs text-red-400"><XCircle size={12} /> {paypalError}</span>}
              {paypalStatus === 'idle' && <span className="text-xs text-neutral-500">Not verified</span>}
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Mode</label>
                <select
                  value={f('payment.paypal_mode') || 'sandbox'}
                  onChange={(e) => set('payment.paypal_mode', e.target.value)}
                  className="w-full bg-neutral-900 border border-neutral-700 rounded px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-neutral-500"
                >
                  <option value="sandbox">Sandbox (testing)</option>
                  <option value="live">Live (real payments)</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Client ID</label>
                <TextInput value={f('payment.paypal_client_id')} onChange={(v) => set('payment.paypal_client_id', v)} placeholder="AaBbCc..." />
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Client Secret</label>
                <SecretInput value={f('payment.paypal_client_secret_enc')} onChange={(v) => set('payment.paypal_client_secret_enc', v)} />
              </div>
            </div>
            <button
              onClick={handleVerifyPayPal}
              disabled={paypalStatus === 'checking'}
              className="mt-3 flex items-center gap-2 bg-neutral-700 hover:bg-neutral-600 disabled:opacity-50 text-white text-xs px-3 py-1.5 rounded"
            >
              {paypalStatus === 'checking' ? <Loader2 size={12} className="animate-spin" /> : null}
              Verify PayPal Connection
            </button>
          </div>

          <SaveBar onSave={handleSave} saving={saving} saved={saved} dirty={dirty} />
        </div>
      )}

      {/* ─── File Storage (ESM) ─── */}
      {activeTab === 'storage' && (
        <div className="space-y-8">
          {/* Provider selector — read-only when set via env var */}
          <FieldRow
            label={<>Storage Provider{envKeys.has('storage.provider_type') && <EnvBadge />}</>}
            help="Where uploaded media and digital product files are stored"
          >
            {envKeys.has('storage.provider_type') ? (
              <div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center px-2.5 py-1 bg-neutral-800 border border-neutral-700 rounded text-sm text-neutral-200 font-medium">
                    {profile?.storageProvider === 'gcs' && 'Google Cloud Storage (GCS)'}
                    {profile?.storageProvider === 's3' && 'S3-compatible storage'}
                    {(!profile?.storageProvider || profile.storageProvider === 'local') && 'Local filesystem'}
                  </span>
                  <span className="text-xs text-blue-400">Active provider</span>
                </div>
                <p className="text-xs text-neutral-500 mt-1.5">
                  Set via <code className="text-neutral-400">STORAGE_PROVIDER_TYPE</code> environment variable.
                  To change provider, update the env var and redeploy.
                </p>
              </div>
            ) : (
              <div>
                <Select
                  value={f('storage.provider_type') || 'local'}
                  onChange={(v) => set('storage.provider_type', v)}
                  options={[
                    { value: 'local', label: 'Local filesystem (default — dev / single-server)' },
                    { value: 'gcs', label: 'Google Cloud Storage (GCS)' },
                    { value: 's3', label: 'S3-compatible (AWS, Cloudflare R2, Backblaze B2, etc.)' },
                  ]}
                />
                <p className="text-xs text-neutral-500 mt-1">
                  Changing provider requires restarting the backend with the new <code className="text-neutral-400">STORAGE_PROVIDER_TYPE</code> env var.
                </p>
              </div>
            )}
          </FieldRow>

          {/* CDN Base URL — applies to any cloud provider */}
          {(f('storage.provider_type') === 'gcs' || f('storage.provider_type') === 's3') && (
            <FieldRow label="CDN Base URL" help="Optional. If set, public media URLs are prefixed with this instead of the default bucket URL (e.g. https://cdn.example.com)">
              <TextInput value={f('storage.cdn_base_url')} onChange={(v) => set('storage.cdn_base_url', v)} placeholder="https://cdn.yourdomain.com" />
            </FieldRow>
          )}

          {/* GCS config */}
          {(f('storage.provider_type') === 'gcs' || (envKeys.has('storage.provider_type') && profile?.storageProvider === 'gcs')) && (
            <div className="border border-neutral-800 rounded-lg p-4 space-y-3">
              <h3 className="text-sm font-semibold text-neutral-200 mb-2">Google Cloud Storage</h3>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">
                  Media Bucket <span className="text-neutral-500">(public images, uploaded media)</span>
                  {envKeys.has('storage.gcs_bucket_media') && <EnvBadge />}
                </label>
                {envKeys.has('storage.gcs_bucket_media')
                  ? <EnvReadOnlyInput value={f('storage.gcs_bucket_media')} placeholder="my-site-media" />
                  : <TextInput value={f('storage.gcs_bucket_media')} onChange={(v) => set('storage.gcs_bucket_media', v)} placeholder="my-site-media" />}
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">
                  Digital Files Bucket <span className="text-neutral-500">(private — EPUBs, PDFs, downloads)</span>
                  {envKeys.has('storage.gcs_bucket_digital') && <EnvBadge />}
                </label>
                {envKeys.has('storage.gcs_bucket_digital')
                  ? <EnvReadOnlyInput value={f('storage.gcs_bucket_digital')} placeholder="my-site-digital" />
                  : <TextInput value={f('storage.gcs_bucket_digital')} onChange={(v) => set('storage.gcs_bucket_digital', v)} placeholder="my-site-digital" />}
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">
                  GCP Project ID <span className="text-neutral-500">(optional if using Workload Identity)</span>
                  {envKeys.has('storage.gcs_project_id') && <EnvBadge />}
                </label>
                {envKeys.has('storage.gcs_project_id')
                  ? <EnvReadOnlyInput value={f('storage.gcs_project_id')} placeholder="my-gcp-project" />
                  : <TextInput value={f('storage.gcs_project_id')} onChange={(v) => set('storage.gcs_project_id', v)} placeholder="my-gcp-project" />}
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">
                  Service Account JSON
                  {profile?.kmsProvider === 'gcp'
                    ? <span className="ml-2 text-neutral-500 font-normal">— not needed on Cloud Run (Workload Identity active)</span>
                    : <span className="text-neutral-500"> (leave blank on Cloud Run — uses Workload Identity automatically)</span>}
                </label>
                {profile?.kmsProvider === 'gcp'
                  ? <p className="text-xs text-neutral-500 italic">Cloud Run service account is used automatically.</p>
                  : <SecretInput value={f('storage.gcs_credentials_json_enc')} onChange={(v) => set('storage.gcs_credentials_json_enc', v)} placeholder='{"type":"service_account",...}' />}
              </div>
            </div>
          )}

          {/* S3 config */}
          {f('storage.provider_type') === 's3' && (
            <div className="border border-neutral-800 rounded-lg p-4 space-y-3">
              <h3 className="text-sm font-semibold text-neutral-200 mb-2">S3-Compatible Storage</h3>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Media Bucket <span className="text-neutral-500">(public images, uploaded media)</span></label>
                <TextInput value={f('storage.s3_bucket_media')} onChange={(v) => set('storage.s3_bucket_media', v)} placeholder="my-site-media" />
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Digital Files Bucket <span className="text-neutral-500">(private — EPUBs, PDFs, downloads)</span></label>
                <TextInput value={f('storage.s3_bucket_digital')} onChange={(v) => set('storage.s3_bucket_digital', v)} placeholder="my-site-digital" />
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Region</label>
                <TextInput value={f('storage.s3_region')} onChange={(v) => set('storage.s3_region', v)} placeholder="us-east-1" />
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Endpoint URL <span className="text-neutral-500">(leave blank for AWS; required for R2, B2, Spaces, etc.)</span></label>
                <TextInput value={f('storage.s3_endpoint')} onChange={(v) => set('storage.s3_endpoint', v)} placeholder="https://abc123.r2.cloudflarestorage.com" />
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Access Key ID</label>
                <TextInput value={f('storage.s3_access_key_id')} onChange={(v) => set('storage.s3_access_key_id', v)} placeholder="AKIA..." />
              </div>
              <div>
                <label className="text-xs text-neutral-400 mb-1 block">Secret Access Key</label>
                <SecretInput value={f('storage.s3_secret_access_key_enc')} onChange={(v) => set('storage.s3_secret_access_key_enc', v)} />
              </div>
            </div>
          )}

          {/* Test connection */}
          <div className="border border-neutral-800 rounded-lg p-4">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold text-neutral-200">Connection Test</h3>
              {storageStatus === 'ok' && <span className="flex items-center gap-1 text-xs text-green-400"><CheckCircle size={12} /> {storageMessage}</span>}
              {storageStatus === 'error' && <span className="flex items-center gap-1 text-xs text-red-400"><XCircle size={12} /> {storageMessage}</span>}
            </div>
            <p className="text-xs text-neutral-500 mb-3">
              {storageFieldsFilled
                ? 'Test uses the values currently shown above. Save after a successful test.'
                : 'Fill in bucket names and credentials above to enable the test.'}
            </p>
            <button
              onClick={handleTestStorage}
              disabled={storageStatus === 'checking' || !storageFieldsFilled}
              className="flex items-center gap-2 bg-neutral-700 hover:bg-neutral-600 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs px-3 py-1.5 rounded"
            >
              {storageStatus === 'checking' ? <Loader2 size={12} className="animate-spin" /> : null}
              Test Storage Connection
            </button>
          </div>

          <SaveBar onSave={handleSave} saving={saving} saved={saved} dirty={dirty} />
        </div>
      )}

      {/* ─── SEO ─── */}
      {activeTab === 'seo' && (
        <div>
          <FieldRow label="Site Name" help="Used in Open Graph tags and JSON-LD structured data">
            <TextInput value={f('seo.site_name')} onChange={(v) => set('seo.site_name', v)} placeholder="My Author Site" />
          </FieldRow>
          <FieldRow label="Site Description" help="Default meta description for the homepage and pages without a custom description">
            <textarea
              value={f('seo.site_description')}
              onChange={(e) => set('seo.site_description', e.target.value)}
              placeholder="Books, articles, and updates from your author name."
              rows={3}
              className="w-full bg-neutral-900 border border-neutral-700 rounded px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-neutral-500 resize-y"
            />
            <p className="text-xs text-neutral-500 mt-1">{f('seo.site_description').length}/160 characters</p>
          </FieldRow>
          <FieldRow label="Default OG Image URL" help="Fallback social sharing image for pages without a cover image">
            <TextInput value={f('seo.og_default_image')} onChange={(v) => set('seo.og_default_image', v)} placeholder="https://yoursite.com/og-default.jpg" />
            {f('seo.og_default_image') && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={f('seo.og_default_image')} alt="OG preview" className="mt-2 h-24 w-48 object-cover rounded border border-neutral-700" />
            )}
          </FieldRow>
          <FieldRow label="Canonical Domain" help="Primary domain used in canonical links and structured data. Defaults to your APP_URL.">
            <TextInput value={f('seo.canonical_domain')} onChange={(v) => set('seo.canonical_domain', v)} placeholder="https://yoursite.com" />
          </FieldRow>

          <div className="pt-4 pb-2">
            <h3 className="text-sm font-semibold text-neutral-300">Author Identity</h3>
            <p className="text-xs text-neutral-500 mt-0.5">Used in JSON-LD Person and author schema across all content. Essential for Google&apos;s entity graph.</p>
          </div>
          <FieldRow label="Author Name" help="Your public author name as it appears in schema markup">
            <TextInput value={f('seo.author_name')} onChange={(v) => set('seo.author_name', v)} placeholder="Your Author Name" />
          </FieldRow>
          <FieldRow label="Author Page URL" help="Canonical URL of your author page (e.g. your author alias domain)">
            <TextInput value={f('seo.author_url')} onChange={(v) => set('seo.author_url', v)} placeholder="https://yourname.com" />
          </FieldRow>
          <FieldRow label="Twitter / X Handle" help="Shown as a link in the site footer and used for the twitter:creator card tag (include @)">
            <TextInput value={f('seo.author_twitter')} onChange={(v) => set('seo.author_twitter', v)} placeholder="@yourhandle" />
          </FieldRow>
          <FieldRow label="YouTube Channel URL" help="Shown as a link in the site footer and added to the Person schema (https only)">
            <TextInput value={f('seo.author_youtube')} onChange={(v) => set('seo.author_youtube', v)} placeholder="https://www.youtube.com/@yourchannel" />
          </FieldRow>
          <FieldRow label="Author Profile URLs" help="One URL per line. Shown as links in the site footer (Substack, Instagram, etc.) and added to sameAs in Person schema — links your identity across Amazon Author Central, Goodreads, Instagram, etc.">
            <textarea
              value={f('seo.author_same_as')}
              onChange={(e) => set('seo.author_same_as', e.target.value)}
              placeholder={'https://www.amazon.com/stores/author/...\nhttps://www.goodreads.com/author/show/...\nhttps://www.instagram.com/yourhandle'}
              rows={4}
              className="w-full bg-neutral-900 border border-neutral-700 rounded px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-neutral-500 resize-y font-mono"
            />
          </FieldRow>

          <div className="pt-4 pb-2">
            <h3 className="text-sm font-semibold text-neutral-300">Verification</h3>
          </div>
          <FieldRow label="Google Verification Code" help="Content value from the Google Search Console meta tag (just the code, not the full tag)">
            <TextInput value={f('seo.google_verification')} onChange={(v) => set('seo.google_verification', v)} placeholder="aBcDeFgHiJkLmNoPqRsT..." />
          </FieldRow>

          <SaveBar onSave={handleSave} saving={saving} saved={saved} dirty={dirty} />
        </div>
      )}

      {activeTab === 'notifications' && (
        <div>
          <div className="pb-4 mb-4 border-b border-neutral-800">
            <p className="text-sm text-neutral-400">
              Configure which subscription categories new members are automatically enrolled in when they register.
              Members can always change their own preferences in their account settings.
            </p>
          </div>
          <FieldRow
            label="New Articles"
            help="Auto-subscribe new members to new article email notifications"
          >
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={f('subscription.default_new_articles') === 'true'}
                onChange={(e) => set('subscription.default_new_articles', e.target.checked ? 'true' : 'false')}
                className="w-4 h-4 rounded border-neutral-700 bg-neutral-900 text-blue-500 focus:ring-0"
              />
              <span className="text-sm text-neutral-300">Subscribe new members to new article emails by default</span>
            </label>
          </FieldRow>
          <FieldRow
            label="New Products"
            help="Auto-subscribe new members to new product email notifications"
          >
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={f('subscription.default_new_products') === 'true'}
                onChange={(e) => set('subscription.default_new_products', e.target.checked ? 'true' : 'false')}
                className="w-4 h-4 rounded border-neutral-700 bg-neutral-900 text-blue-500 focus:ring-0"
              />
              <span className="text-sm text-neutral-300">Subscribe new members to new product emails by default</span>
            </label>
          </FieldRow>
          <FieldRow
            label="News & Alerts"
            help="Auto-subscribe new members to news and alert broadcast emails"
          >
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={f('subscription.default_news_alerts') === 'true'}
                onChange={(e) => set('subscription.default_news_alerts', e.target.checked ? 'true' : 'false')}
                className="w-4 h-4 rounded border-neutral-700 bg-neutral-900 text-blue-500 focus:ring-0"
              />
              <span className="text-sm text-neutral-300">Subscribe new members to news and alert broadcasts by default</span>
            </label>
          </FieldRow>
          <SaveBar onSave={handleSave} saving={saving} saved={saved} dirty={dirty} />
        </div>
      )}
    </div>
  );
}
