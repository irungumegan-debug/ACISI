import { FormEvent, useState } from 'react';
import { takeIdleFlag } from '../lib/useIdleLogoff';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { usePatientAuth } from '../context/PatientAuthContext';
import { AuthShell, RoleCard } from '../components/AuthShell';

type Role = 'patient' | StaffLoginRole;

/** Everyone but patients logs in with a staff ID and PIN; the card picked only sets the form's heading. */
type StaffLoginRole = 'doctor' | 'staff' | 'lab' | 'pharmacy';

const STAFF_LOGIN_TITLES: Record<StaffLoginRole, string> = {
  doctor: 'Doctor login',
  staff: 'Staff login',
  lab: 'Lab technician login',
  pharmacy: 'Pharmacist login',
};

/** Each role lands on its own start page in the console. */
function consoleHomeFor(role: string): string {
  if (role === 'DOCTOR') return '/console/doctor/queue';
  if (role === 'LAB_TECHNICIAN') return '/console/lab/queue';
  if (role === 'PHARMACIST') return '/console/pharmacy/queue';
  return '/console/queue';
}

/** `notice` is shown above a login form — e.g. after a successful PIN reset. */
type Step = { kind: 'picker' } | { kind: Role; notice?: string } | { kind: 'forgot-pin'; role: Role };

const PIN_RESET_NOTICE = 'Your PIN has been updated. Log in with your new PIN.';

/**
 * The staff console's own login page links here as /login?reset=staff, so
 * "forgot PIN" lives in one place for staff, doctors and patients alike.
 */
function initialStep(): Step {
  return new URLSearchParams(window.location.search).get('reset') === 'staff'
    ? { kind: 'forgot-pin', role: 'staff' }
    : { kind: 'picker' };
}

export function LoginPage() {
  const [step, setStep] = useState<Step>(initialStep);
  const [idleLoggedOff] = useState(takeIdleFlag);

  return (
    <AuthShell>
        {idleLoggedOff && (
          <p className="auth-notice" role="status">
            You were logged out after 15 minutes without activity. Log in again to continue.
          </p>
        )}

        {step.kind === 'picker' && <RolePicker onPick={(kind) => setStep({ kind } as Step)} />}
        {step.kind === 'patient' && (
          <PatientLoginForm
            notice={step.notice}
            onBack={() => setStep({ kind: 'picker' })}
            onForgotPin={() => setStep({ kind: 'forgot-pin', role: 'patient' })}
          />
        )}
        {step.kind !== 'picker' && step.kind !== 'patient' && step.kind !== 'forgot-pin' && (
          <StaffLoginForm
            role={step.kind}
            notice={step.notice}
            onBack={() => setStep({ kind: 'picker' })}
            onForgotPin={() => setStep({ kind: 'forgot-pin', role: step.kind as StaffLoginRole })}
          />
        )}
        {step.kind === 'forgot-pin' && step.role !== 'patient' && <StaffPinHelp onBack={() => setStep({ kind: step.role })} />}
        {step.kind === 'forgot-pin' && step.role === 'patient' && (
          <ForgotPinForm
            role={step.role}
            onBack={() => setStep({ kind: step.role })}
            onDone={() => setStep({ kind: step.role, notice: PIN_RESET_NOTICE })}
          />
        )}

        {step.kind === 'picker' && (
          <p className="auth-switch">
            New here? <Link to="/signup">Sign up</Link>
          </p>
        )}
    </AuthShell>
  );
}

/**
 * Shown in place of the plain error when login returns 429 (too many wrong
 * PINs): says how long the lock lasts and offers the SMS reset right there,
 * since a successful reset lifts the lock immediately.
 */
function LockedOutMessage({ onForgotPin, isStaff = false }: { onForgotPin: () => void; isStaff?: boolean }) {
  return (
    <p className="auth-error">
      Too many wrong PINs, so login is paused for up to 15 minutes. Forgot your PIN?{' '}
      <button type="button" className="auth-inline-link" onClick={onForgotPin}>
        {isStaff ? 'Ask your clinic admin to reset it' : 'Reset it by SMS now'}
      </button>{' '}
      to get back in straight away.
    </p>
  );
}

/**
 * Staff and doctors don't reset their own PIN: their clinic admin does, in
 * Settings → Staff (and another admin, or ACISI, resets an admin's).
 */
function StaffPinHelp({ onBack }: { onBack: () => void }) {
  return (
    <div className="auth-form">
      <button type="button" className="auth-back" onClick={onBack}>
        &larr; Back
      </button>
      <h1 className="auth-h1">Forgot your PIN?</h1>
      <p className="auth-sub">Staff, doctor, lab and pharmacy PINs are reset by your clinic admin.</p>
      <ol className="auth-sub">
        <li>Ask your clinic admin to open Settings &rarr; Staff and tap &ldquo;Reset PIN&rdquo; next to your name.</li>
        <li>They will give you a new PIN. Log in with it straight away.</li>
      </ol>
      <p className="auth-sub">If you are the clinic admin, ask another admin at your clinic, or contact ACISI support.</p>
    </div>
  );
}

function RolePicker({ onPick }: { onPick: (kind: Role) => void }) {
  return (
    <>
      <h1 className="auth-h1">Log in</h1>
      <p className="auth-sub">Who&apos;s logging in?</p>
      <div className="role-cards">
        <RoleCard role="patient" title="Patient" sub="Phone number or patient ID, plus PIN" onPick={() => onPick('patient')} />
        <RoleCard role="doctor" title="Doctor" sub="Staff ID and PIN" onPick={() => onPick('doctor')} />
        <RoleCard role="staff" title="Front desk staff" sub="Staff ID and PIN" onPick={() => onPick('staff')} />
        <RoleCard role="lab" title="Lab technician" sub="Staff ID and PIN" onPick={() => onPick('lab')} />
        <RoleCard role="pharmacy" title="Pharmacist" sub="Staff ID and PIN" onPick={() => onPick('pharmacy')} />
      </div>
    </>
  );
}

function PatientLoginForm({ notice, onBack, onForgotPin }: { notice?: string; onBack: () => void; onForgotPin: () => void }) {
  const navigate = useNavigate();
  const { login } = usePatientAuth();
  const [identifier, setIdentifier] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lockedOut, setLockedOut] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    setLockedOut(false);
    setSubmitting(true);
    try {
      // login() updates PatientAuthContext's session itself — required
      // before navigating client-side, since PatientLayout's guard reads
      // that context state, not a fresh fetch.
      await login(identifier, pin);
      navigate('/patient', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setLockedOut(true);
      } else {
        setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={(e) => void handleSubmit(e)}>
      <button type="button" className="auth-back" onClick={onBack}>
        &larr; Back
      </button>
      <h1 className="auth-h1">Patient login</h1>
      <p className="auth-sub">Your phone number or patient ID, plus the PIN you set when you signed up.</p>
      {notice && <p className="auth-notice">{notice}</p>}

      <div className="field">
        <label>Phone number or patient ID</label>
        <input type="text" required placeholder="07XX XXX XXX or ACI-1042" value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
      </div>
      <div className="field">
        <label>PIN</label>
        <input type="password" inputMode="numeric" required maxLength={6} placeholder="6-digit PIN" value={pin} onChange={(e) => setPin(e.target.value)} />
      </div>

      {lockedOut && <LockedOutMessage onForgotPin={onForgotPin} />}
      {error && <p className="auth-error">{error}</p>}
      <button className="auth-submit" type="submit" disabled={submitting}>
        {submitting ? 'Logging in…' : 'Log in'}
      </button>
      <p className="auth-note">
        Forgot your PIN?{' '}
        <button type="button" onClick={onForgotPin}>
          We&apos;ll text you a code
        </button>
      </p>
    </form>
  );
}

/**
 * Self-service PIN reset for anyone: patients identify themselves by phone
 * or patient ID, staff and doctors by staff ID. Either way the code goes by
 * SMS to the phone number on the account, and a successful reset also
 * lifts any "too many attempts" lockout.
 */
function ForgotPinForm({ role, onBack, onDone }: { role: Role; onBack: () => void; onDone: () => void }) {
  const isStaff = role !== 'patient';
  const [phase, setPhase] = useState<'request' | 'reset'>('request');
  const [identifier, setIdentifier] = useState('');
  const [code, setCode] = useState('');
  const [newPin, setNewPin] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleRequest(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = isStaff ? await api.forgotStaffPin(identifier) : await api.forgotPatientPin(identifier);
      setMessage(res.message);
      setPhase('reset');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReset(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await (isStaff ? api.resetStaffPin(identifier, code, newPin) : api.resetPatientPin(identifier, code, newPin));
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Invalid or expired code.');
    } finally {
      setSubmitting(false);
    }
  }

  if (phase === 'request') {
    return (
      <form className="auth-form" onSubmit={(e) => void handleRequest(e)}>
        <button type="button" className="auth-back" onClick={onBack}>
          &larr; Back
        </button>
        <h1 className="auth-h1">Reset your PIN</h1>
        <p className="auth-sub">
          {isStaff
            ? 'Enter your staff ID — we\u2019ll text a one-time code to the phone number on your account.'
            : 'Enter your phone number or patient ID — we\u2019ll text you a one-time code.'}
        </p>
        <div className="field">
          <label>{isStaff ? 'Staff ID' : 'Phone number or patient ID'}</label>
          <input
            type="text"
            required
            placeholder={isStaff ? 'ACI-STF-2091' : '07XX XXX XXX or ACI-1042'}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
          />
        </div>
        {error && <p className="auth-error">{error}</p>}
        <button className="auth-submit" type="submit" disabled={submitting}>
          {submitting ? 'Sending…' : 'Send code'}
        </button>
      </form>
    );
  }

  return (
    <form className="auth-form" onSubmit={(e) => void handleReset(e)}>
      <button type="button" className="auth-back" onClick={() => setPhase('request')}>
        &larr; Back
      </button>
      <h1 className="auth-h1">Enter your code</h1>
      <p className="auth-sub">{message ?? 'Enter the code we texted you, and set a new PIN.'}</p>
      <div className="field">
        <label>{isStaff ? 'One-time code' : 'One-time code (from the SMS, or from your clinic\u2019s front desk)'}</label>
        <input type="text" inputMode="numeric" required maxLength={6} placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
      <div className="field">
        <label>New PIN</label>
        <input type="password" inputMode="numeric" required minLength={6} maxLength={6} pattern="\d{6}" placeholder="6-digit PIN" value={newPin} onChange={(e) => setNewPin(e.target.value)} />
        <p className="field-hint">6 digits. Avoid birthdays, your phone number, and easy patterns like 123456 or 111111.</p>
      </div>
      {error && <p className="auth-error">{error}</p>}
      <button className="auth-submit" type="submit" disabled={submitting}>
        {submitting ? 'Saving…' : 'Set new PIN'}
      </button>
    </form>
  );
}

function StaffLoginForm({
  role,
  notice,
  onBack,
  onForgotPin,
}: {
  role: StaffLoginRole;
  notice?: string;
  onBack: () => void;
  onForgotPin: () => void;
}) {
  const [staffCode, setStaffCode] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lockedOut, setLockedOut] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [challenge, setChallenge] = useState<{ challengeId: string; method: 'authenticator' | 'sms'; phoneHint?: string } | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [code, setCode] = useState('');
  const [rememberDevice, setRememberDevice] = useState(true);

  async function handleCode(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!challenge) return;
    setError(null);
    setSubmitting(true);
    try {
      const session = await api.staffVerifyLoginCode(challenge.challengeId, code, rememberDevice);
      window.location.href = consoleHomeFor(session.role);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    setLockedOut(false);
    setSubmitting(true);
    try {
      const result = await api.staffLogin(staffCode, pin);
      if ('mfaRequired' in result) {
        // Setting up an authenticator app (QR code) happens on the staff console.
        if (result.method === 'setup') {
          setNeedsSetup(true);
          setSubmitting(false);
          return;
        }
        setChallenge({ challengeId: result.challengeId, method: result.method === 'authenticator' ? 'authenticator' : 'sms', phoneHint: result.phoneHint });
        setCode('');
        setSubmitting(false);
        return;
      }
      const session = result;
      // Separate SPA bundle (dashboard/) served at /console — a full
      // navigation is correct here, not client-side routing, since the
      // session cookie set by the fetch above is all it needs to pick up.
      window.location.href = consoleHomeFor(session.role);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setLockedOut(true);
      } else {
        setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      }
      setSubmitting(false);
    }
  }

  if (needsSetup) {
    return (
      <div className="auth-form">
        <h1 className="auth-h1">Set up your authenticator app</h1>
        <p className="auth-sub">
          Your clinic uses an authenticator app (e.g. Google Authenticator) for admin and doctor logins. The one-time setup, with a QR code to scan, is on the
          staff console.
        </p>
        <a className="auth-submit" href="/console/login">
          Continue to the staff console
        </a>
      </div>
    );
  }

  if (challenge) {
    return (
      <form className="auth-form" onSubmit={(e) => void handleCode(e)}>
        <button type="button" className="auth-back" onClick={() => { setChallenge(null); setPin(''); setError(null); }}>
          &larr; Start again
        </button>
        <h1 className="auth-h1">Enter your login code</h1>
        <p className="auth-sub">
          {challenge.method === 'authenticator'
            ? 'Open your authenticator app (e.g. Google Authenticator) and enter the 6-digit code shown for ACISI.'
            : `We sent a 6-digit code by SMS to your phone (${challenge.phoneHint}). It expires in 5 minutes.`}
        </p>
        <div className="field">
          <label htmlFor="staff-login-code">{challenge.method === 'authenticator' ? 'Code from the app' : 'Code from the SMS'}</label>
          <input
            id="staff-login-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
        </div>
        <label className="legal-check">
          <input type="checkbox" checked={rememberDevice} onChange={(e) => setRememberDevice(e.target.checked)} />
          <span>Remember this device for 30 days (don&apos;t tick on a shared computer)</span>
        </label>
        {error && <p className="auth-error">{error}</p>}
        <button className="auth-submit" type="submit" disabled={submitting || code.length !== 6}>
          {submitting ? 'Checking…' : 'Verify and log in'}
        </button>
      </form>
    );
  }

  return (
    <form className="auth-form" onSubmit={(e) => void handleSubmit(e)}>
      <button type="button" className="auth-back" onClick={onBack}>
        &larr; Back
      </button>
      <h1 className="auth-h1">{STAFF_LOGIN_TITLES[role]}</h1>
      <p className="auth-sub">Your ACISI staff ID, issued when your clinic set up your account, plus your PIN.</p>
      {notice && <p className="auth-notice">{notice}</p>}

      <div className="field">
        <label>Staff ID</label>
        <input type="text" required placeholder="ACI-STF-2091" value={staffCode} onChange={(e) => setStaffCode(e.target.value)} />
      </div>
      <div className="field">
        <label>PIN</label>
        <input type="password" inputMode="numeric" required maxLength={6} placeholder="6-digit PIN" value={pin} onChange={(e) => setPin(e.target.value)} />
      </div>

      {lockedOut && <LockedOutMessage onForgotPin={onForgotPin} isStaff />}
      {error && <p className="auth-error">{error}</p>}
      <button className="auth-submit" type="submit" disabled={submitting}>
        {submitting ? 'Logging in…' : 'Log in'}
      </button>
      <p className="auth-note">
        Forgot your PIN?{' '}
        <button type="button" onClick={onForgotPin}>
          We&apos;ll text you a code
        </button>
      </p>
    </form>
  );
}
