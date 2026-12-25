import { FormEvent, useEffect, useState } from 'react';
import { LogIn } from 'lucide-react';
import { api, ApiError, SsoProvider, SsoSettings } from '../lib/api';
import { btn, Card, field } from './ui';

/**
 * Settings → Single sign-on: lets staff sign in with the organisation's own
 * Microsoft 365 or Google Workspace accounts. The PIN login keeps working.
 */
export function SingleSignOnSection() {
  const [state, setState] = useState<SsoSettings | null>(null);
  const [provider, setProvider] = useState<SsoProvider>('MICROSOFT');
  const [tenantId, setTenantId] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [emailDomain, setEmailDomain] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function fill(s: SsoSettings): void {
    setState(s);
    if (s.settings) {
      setProvider(s.settings.provider);
      setTenantId(s.settings.tenantId ?? '');
      setClientId(s.settings.clientId);
      setEmailDomain(s.settings.emailDomain);
      setEnabled(s.settings.enabled);
    }
  }

  useEffect(() => {
    api.getSsoSettings().then(fill).catch(() => setState(null));
  }, []);

  async function save(e: FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const s = await api.saveSsoSettings({ provider, tenantId: provider === 'MICROSOFT' ? tenantId.trim() : null, clientId: clientId.trim(), clientSecret: clientSecret.trim() || null, emailDomain: emailDomain.trim(), enabled });
      fill(s);
      setClientSecret('');
      setMessage(enabled ? 'Saved. Staff can now sign in with their work account.' : 'Saved. Work-account sign-in is off; staff use their staff ID and PIN.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (!state) return null;
  if (!state.available && !state.settings) return null;

  return (
    <Card title="Single sign-on" icon={LogIn}>
      <p className="mb-3 text-sm text-ink-700">
        Let your staff sign in with your organisation&apos;s own Microsoft 365 or Google Workspace accounts. ACISI matches each person by the work email you
        enter for them under Staff &amp; doctors below, the first time they sign in. Their role stays the one set in ACISI. Admins and doctors still enter their
        authenticator code. The staff ID and PIN login keeps working.
      </p>
      {!state.available && (
        <p className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
          Single sign-on is switched off on ACISI&apos;s server, so these settings aren&apos;t used. Contact ACISI to switch it on.
        </p>
      )}
      <div className="mb-4 rounded-2xl border border-slate-200 bg-cream-50 p-4 text-sm text-ink-700">
        <p className="mb-1 font-semibold text-navy-900">For your IT team</p>
        <p>
          Register ACISI as a web app ({provider === 'MICROSOFT' ? 'Microsoft Entra admin centre → App registrations' : 'Google Cloud console → APIs & Services → Credentials → OAuth client ID, type Web application, Internal'})
          with this redirect address:
        </p>
        <p className="my-2 break-all rounded-lg bg-white px-3 py-2 font-mono text-xs text-navy-900">{state.redirectUri}</p>
        <p>Scopes: openid, email, profile. Then copy the IDs and a client secret here.</p>
      </div>
      <form onSubmit={(e) => void save(e)} className="space-y-3">
        <div>
          <span className={field.label}>Your organisation&apos;s accounts</span>
          <div className="flex gap-4 text-sm text-navy-900">
            {(['MICROSOFT', 'GOOGLE'] as const).map((p) => (
              <label key={p} className="flex items-center gap-2">
                <input type="radio" name="ssoProvider" checked={provider === p} onChange={() => setProvider(p)} className="h-4 w-4 accent-navy-900" />
                {p === 'MICROSOFT' ? 'Microsoft 365 (Entra ID)' : 'Google Workspace'}
              </label>
            ))}
          </div>
        </div>
        {provider === 'MICROSOFT' && (
          <div>
            <label htmlFor="ssoTenant" className={field.label}>
              Directory (tenant) ID
            </label>
            <input id="ssoTenant" className={field.input} value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="1a2b3c4d-…" required maxLength={60} />
          </div>
        )}
        <div>
          <label htmlFor="ssoClient" className={field.label}>
            {provider === 'MICROSOFT' ? 'Application (client) ID' : 'Client ID'}
          </label>
          <input id="ssoClient" className={field.input} value={clientId} onChange={(e) => setClientId(e.target.value)} required maxLength={200} />
        </div>
        <div>
          <label htmlFor="ssoSecret" className={field.label}>
            Client secret
          </label>
          <input
            id="ssoSecret"
            type="password"
            autoComplete="off"
            className={field.input}
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder={state.settings?.hasSecret ? 'Saved (leave empty to keep it)' : ''}
            required={!state.settings?.hasSecret}
            maxLength={500}
          />
          <p className="mt-1 text-xs text-ink-500">Stored encrypted and never shown again. When it expires, paste the new one here.</p>
        </div>
        <div>
          <label htmlFor="ssoDomain" className={field.label}>
            Work email domain
          </label>
          <input id="ssoDomain" className={field.input} value={emailDomain} onChange={(e) => setEmailDomain(e.target.value)} placeholder="e.g. hospital.ac.ke" required maxLength={253} />
          <p className="mt-1 text-xs text-ink-500">Only accounts on this domain can sign in.</p>
        </div>
        <label className="flex items-start gap-3 text-sm text-navy-900">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="mt-0.5 h-5 w-5 accent-navy-900" />
          Switch on &ldquo;Sign in with your work account&rdquo; for this clinic
        </label>
        <button type="submit" className={btn.primary} disabled={busy || !state.available}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </form>
      {message && (
        <p className="mt-2 text-sm text-emerald-700" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="mt-2 text-sm text-red-700" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}
