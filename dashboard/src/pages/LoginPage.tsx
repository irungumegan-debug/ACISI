import { FormEvent, useEffect, useState } from 'react';
import { takeIdleFlag } from '../lib/useIdleLogoff';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api, ApiError, LoginCodeChallenge } from '../lib/api';
import { ArrowRight, Building2, ShieldCheck } from 'lucide-react';
import { LogoMark, Watermark } from '../components/ui';

/** What the login page says when the organisation's sign-in didn't let the person in (codes from /api/staff/auth/sso/callback). */
const SSO_ERRORS: Record<string, string> = {
  no_staff: 'Your work account isn’t linked to an ACISI staff account. Ask your clinic admin to add your work email in Settings → Staff & doctors.',
  email_not_unique: 'Two ACISI staff accounts have this work email. Ask your clinic admin to fix it in Settings → Staff & doctors.',
  inactive: 'This ACISI account is switched off. Ask your clinic admin.',
  wrong_domain: 'Sign in with your organisation’s work account, not a personal one.',
  provider_refused: 'Sign-in was cancelled.',
  expired: 'Sign-in took too long. Try again.',
  state_mismatch: 'Sign-in didn’t finish in this browser. Try again.',
  locked: 'Too many wrong tries, so login is paused for up to 15 minutes.',
  no_clinic: 'Work-account sign-in is switched off for your clinic. Use your staff ID and PIN.',
  error: 'Sign-in with your work account didn’t work. Try again, or use your staff ID and PIN.',
};

export function LoginPage() {
  const { session, login, completeLogin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [staffCode, setStaffCode] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lockedOut, setLockedOut] = useState(false);
  const [idleLoggedOff] = useState(takeIdleFlag);
  const [submitting, setSubmitting] = useState(false);
  const [challenge, setChallenge] = useState<LoginCodeChallenge | null>(null);
  const [code, setCode] = useState('');
  const [rememberDevice, setRememberDevice] = useState(true);
  const [ssoAvailable, setSsoAvailable] = useState(false);
  const [ssoMode, setSsoMode] = useState(false);
  const [workEmail, setWorkEmail] = useState('');

  // Back from the organisation's sign-in page: an error, or (admins and
  // doctors) the authenticator code still to enter.
  useEffect(() => {
    api
      .ssoAvailable()
      .then((r) => setSsoAvailable(r.available))
      .catch(() => setSsoAvailable(false));
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const ssoError = hash.get('sso_error');
    const ssoChallenge = hash.get('sso_challenge');
    if (ssoError || ssoChallenge) window.history.replaceState(null, '', window.location.pathname);
    if (ssoError) setError(SSO_ERRORS[ssoError] ?? SSO_ERRORS.error ?? 'Sign-in with your work account didn’t work. Please try again.');
    const method = hash.get('method');
    if (ssoChallenge && (method === 'authenticator' || method === 'sms')) {
      setChallenge({ mfaRequired: true, challengeId: ssoChallenge, method, phoneHint: hash.get('hint') ?? undefined });
    }
  }, []);

  if (session) {
    const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname ?? '/';
    return <Navigate to={from} replace />;
  }

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    setLockedOut(false);
    setSubmitting(true);
    try {
      const needsCode = await login(staffCode, pin);
      if (needsCode) {
        setChallenge(needsCode);
        setCode('');
        return;
      }
      // '/' sends doctors to their own queue and everyone else to the front-desk queue.
      navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setLockedOut(true);
      } else {
        setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleWorkAccount(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { url } = await api.startSso(workEmail.trim());
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
      setSubmitting(false);
    }
  }

  async function handleCode(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!challenge) return;
    setError(null);
    setSubmitting(true);
    try {
      await completeLogin(challenge.challengeId, code, rememberDevice);
      navigate('/', { replace: true });
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
      setError(message);
      // An expired or used-up code means starting again with the PIN.
      if (err instanceof ApiError && (err.status === 429 || (/again/i.test(message) && !/check the (sms|app)/i.test(message)))) {
        setChallenge(null);
        setPin('');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-navy-900 px-4 py-12">
      <div aria-hidden className="absolute inset-0 bg-[radial-gradient(ellipse_60%_50%_at_50%_0%,rgba(38,52,95,0.9),transparent_70%)]" />
      <Watermark className="absolute left-1/2 top-1/2 w-[min(900px,160vw)] -translate-x-1/2 -translate-y-1/2 text-gold-400 opacity-[0.06]" />
      <div className="relative w-full max-w-md">
        <div className="mb-7 flex items-center justify-center gap-3">
          <LogoMark size={42} title="" />
          <span className="font-display text-2xl font-bold tracking-[0.14em] text-white">ACISI</span>
        </div>
        <div className="rounded-3xl border border-white/10 bg-gradient-to-b from-navy-700/70 to-navy-850/90 p-7 shadow-2xl backdrop-blur sm:p-8">
          <p className="mb-2 inline-flex items-center gap-2 rounded-full border border-gold-400/40 bg-gold-400/10 px-3 py-1 text-xs font-semibold text-gold-300">
            <ShieldCheck size={14} aria-hidden /> Staff console
          </p>
          <h1 className="mb-1 font-display text-3xl font-bold tracking-tight text-white">Welcome back</h1>
          <p className="mb-6 text-[15px] text-slate-300">Sign in with your staff ID and PIN.</p>
          {challenge ? (
          <form onSubmit={(e) => void handleCode(e)} className="space-y-4">
            {challenge.method === 'sms' && (
              <p className="rounded-xl border border-gold-400/40 bg-gold-400/10 px-3.5 py-2.5 text-sm text-gold-100" role="status">
                We sent a 6-digit code by SMS to your phone ({challenge.phoneHint}). It expires in 5 minutes.
              </p>
            )}
            {challenge.method === 'authenticator' && (
              <p className="rounded-xl border border-gold-400/40 bg-gold-400/10 px-3.5 py-2.5 text-sm text-gold-100" role="status">
                Open your authenticator app (for example Google Authenticator) and enter the 6-digit code shown for ACISI.
              </p>
            )}
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300" htmlFor="loginCode">
                {challenge.method === 'sms' ? 'Code from the SMS' : 'Code from the app'}
              </label>
              <input
                id="loginCode"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                className="min-h-12 w-full rounded-xl border border-white/15 bg-navy-950/50 px-3.5 py-3 text-center font-mono text-2xl tracking-[0.5em] text-white focus:border-gold-400 focus:outline-none"
              />
            </div>
            <label className="flex items-start gap-3 text-sm text-slate-300">
              <input type="checkbox" checked={rememberDevice} onChange={(e) => setRememberDevice(e.target.checked)} className="mt-0.5 h-5 w-5 accent-gold-400" />
              Remember this device for 30 days (don&apos;t tick on a shared computer)
            </label>
            {error && (
              <p className="rounded-xl border border-red-400/40 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-100" role="alert">
                {error}
              </p>
            )}
            <button type="submit" disabled={submitting || code.length !== 6} className="btn-gold min-h-12 w-full px-4 py-3 text-base">
              {submitting ? 'Checking…' : 'Verify and sign in'}
              {!submitting && <ArrowRight size={18} aria-hidden />}
            </button>
            <button
              type="button"
              className="w-full text-center text-sm font-semibold text-gold-300 hover:underline"
              onClick={() => {
                setChallenge(null);
                setPin('');
                setError(null);
              }}
            >
              {challenge.method === 'sms' ? "Didn't get it? Start again" : 'Start again'}
            </button>
          </form>
          ) : ssoMode ? (
          <form onSubmit={(e) => void handleWorkAccount(e)} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300" htmlFor="workEmail">
                Work email
              </label>
              <input
                id="workEmail"
                type="email"
                autoComplete="email"
                required
                autoFocus
                value={workEmail}
                onChange={(e) => setWorkEmail(e.target.value)}
                placeholder="you@hospital.ac.ke"
                className="min-h-12 w-full rounded-xl border border-white/15 bg-navy-950/50 px-3.5 py-3 text-base text-white placeholder:text-slate-500 focus:border-gold-400 focus:outline-none"
              />
            </div>
            {error && (
              <p className="rounded-xl border border-red-400/40 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-100" role="alert">
                {error}
              </p>
            )}
            <button type="submit" disabled={submitting} className="btn-gold min-h-12 w-full px-4 py-3 text-base">
              {submitting ? 'Opening…' : 'Continue to your organisation'}
              {!submitting && <ArrowRight size={18} aria-hidden />}
            </button>
            <button type="button" className="w-full text-center text-sm font-semibold text-gold-300 hover:underline" onClick={() => { setSsoMode(false); setError(null); }}>
              Use staff ID and PIN instead
            </button>
          </form>
          ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300" htmlFor="staffCode">
                Staff ID
              </label>
              <input
                id="staffCode"
                type="text"
                autoComplete="username"
                required
                value={staffCode}
                onChange={(e) => setStaffCode(e.target.value)}
                placeholder="ACI-STF-7F2K"
                className="min-h-12 w-full rounded-xl border border-white/15 bg-navy-950/50 px-3.5 py-3 text-base uppercase text-white placeholder:text-slate-500 focus:border-gold-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300" htmlFor="pin">
                PIN
              </label>
              <input
                id="pin"
                type="password"
                inputMode="numeric"
                required
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                className="min-h-12 w-full rounded-xl border border-white/15 bg-navy-950/50 px-3.5 py-3 text-base text-white focus:border-gold-400 focus:outline-none"
              />
            </div>
            {idleLoggedOff && (
              <p className="rounded-xl border border-gold-400/40 bg-gold-400/10 px-3.5 py-2.5 text-sm text-gold-100" role="status">
                You were logged out after 15 minutes without activity. Log in again to continue.
              </p>
            )}
            {lockedOut && (
              <p className="rounded-xl border border-red-400/40 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-100" role="alert">
                Too many wrong PINs, so login is paused for up to 15 minutes. Forgot your PIN? Ask your clinic admin to reset it
                (Settings → Staff → Reset PIN) to get back in straight away.
              </p>
            )}
            {error && (
              <p className="rounded-xl border border-red-400/40 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-100" role="alert">
                {error}
              </p>
            )}
            <button type="submit" disabled={submitting} className="btn-gold min-h-12 w-full px-4 py-3 text-base">
              {submitting ? 'Signing in…' : 'Sign in'}
              {!submitting && <ArrowRight size={18} aria-hidden />}
            </button>
            {ssoAvailable && (
              <button
                type="button"
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-full border border-white/20 px-4 py-3 text-sm font-semibold text-white transition hover:border-gold-400 hover:text-gold-300"
                onClick={() => {
                  setSsoMode(true);
                  setError(null);
                }}
              >
                <Building2 size={18} aria-hidden /> Sign in with your work account
              </button>
            )}
          </form>
          )}
          {/* Staff PINs are reset by the clinic admin, never by SMS. */}
          <p className="mt-5 text-center text-sm text-slate-300">
            Forgot your PIN? Ask your clinic admin to reset it in Settings → Staff. Clinic admins: ask another admin at your clinic, or
            contact ACISI support.
          </p>
        </div>
        <p className="mt-6 text-center text-sm text-gold-400/80">Healthcare, within reach.</p>
        <nav aria-label="Legal" className="mt-3 flex justify-center gap-5 text-xs">
          <a href="/privacy" className="text-slate-400 hover:text-white hover:underline">
            Privacy Notice
          </a>
          <a href="/terms" className="text-slate-400 hover:text-white hover:underline">
            Terms of Service
          </a>
        </nav>
      </div>
    </div>
  );
}
