import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError, PatientIdentity, PatientSession } from '../lib/api';
import { EMPTY_IDENTITY, IdentityFields } from '../components/IdentityFields';
import { usePatientAuth } from '../context/PatientAuthContext';
import { AuthShell, RoleCard } from '../components/AuthShell';
import { Check, Plus, X } from 'lucide-react';
import { CODE_PATTERN, cleanName, nameKey, SUGGESTED_DEPARTMENTS, suggestCode } from '../lib/departments';
import { CONFIDENTIALITY_UNDERTAKING_PATH, legalBoxSatisfied, PRIVACY_PATH, TERMS_PATH } from '../lib/legal';

/** Required "accept the Terms and Privacy Notice" box for patient and clinic signup. Links open in a new tab so the form isn't lost. */
function AcceptLegalCheckbox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="legal-check">
      <input type="checkbox" required checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        I accept the ACISI{' '}
        <a href={TERMS_PATH} target="_blank" rel="noopener noreferrer">
          Terms of Service
        </a>{' '}
        and have read the{' '}
        <a href={PRIVACY_PATH} target="_blank" rel="noopener noreferrer">
          Privacy Notice
        </a>
        .
      </span>
    </label>
  );
}

/**
 * Required confidentiality undertaking for everyone who will have access to
 * patient data (staff, doctors, the clinic admin). The full text opens in a
 * new tab, so nothing typed into the form is lost. Accepting it is recorded
 * with the version, date and time.
 */
function ConfidentialityCheckbox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="legal-check">
      <input type="checkbox" required checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        I have read and agree to the{' '}
        <a href={CONFIDENTIALITY_UNDERTAKING_PATH} target="_blank" rel="noopener noreferrer">
          ACISI Confidentiality Undertaking
        </a>
        .
      </span>
    </label>
  );
}

type Step =
  | { kind: 'picker' }
  | { kind: 'patient' }
  | { kind: 'doctor' }
  | { kind: 'staff' }
  | { kind: 'lab' }
  | { kind: 'pharmacy' }
  | { kind: 'clinic' }
  | { kind: 'staff-confirm'; staffCode: string }
  | { kind: 'clinic-confirm'; inviteCode: string; staffCode: string };

export function SignupPage() {
  const [step, setStep] = useState<Step>({ kind: 'picker' });

  return (
    <AuthShell>

        {step.kind === 'picker' && <RolePicker onPick={(kind) => setStep({ kind } as Step)} />}
        {step.kind === 'patient' && <PatientSignupForm onBack={() => setStep({ kind: 'picker' })} />}
        {step.kind === 'doctor' && (
          <StaffSignupForm role="DOCTOR" onBack={() => setStep({ kind: 'picker' })} onDone={(staffCode) => setStep({ kind: 'staff-confirm', staffCode })} />
        )}
        {step.kind === 'staff' && (
          <StaffSignupForm role="RECEPTIONIST" onBack={() => setStep({ kind: 'picker' })} onDone={(staffCode) => setStep({ kind: 'staff-confirm', staffCode })} />
        )}
        {step.kind === 'lab' && (
          <StaffSignupForm role="LAB_TECHNICIAN" onBack={() => setStep({ kind: 'picker' })} onDone={(staffCode) => setStep({ kind: 'staff-confirm', staffCode })} />
        )}
        {step.kind === 'pharmacy' && (
          <StaffSignupForm role="PHARMACIST" onBack={() => setStep({ kind: 'picker' })} onDone={(staffCode) => setStep({ kind: 'staff-confirm', staffCode })} />
        )}
        {step.kind === 'clinic' && (
          <ClinicSignupForm
            onBack={() => setStep({ kind: 'picker' })}
            onDone={(inviteCode, staffCode) => setStep({ kind: 'clinic-confirm', inviteCode, staffCode })}
          />
        )}
        {step.kind === 'staff-confirm' && <StaffConfirm staffCode={step.staffCode} />}
        {step.kind === 'clinic-confirm' && <ClinicConfirm inviteCode={step.inviteCode} staffCode={step.staffCode} />}

        {step.kind === 'picker' && (
          <p className="auth-switch">
            Already have an account? <Link to="/login">Log in</Link>
          </p>
        )}
    </AuthShell>
  );
}

function RolePicker({ onPick }: { onPick: (kind: 'patient' | 'doctor' | 'staff' | 'lab' | 'pharmacy' | 'clinic') => void }) {
  return (
    <>
      <h1 className="auth-h1">Create your account</h1>
      <p className="auth-sub">Start by telling us who you are.</p>
      <div className="role-cards">
        <RoleCard role="patient" title="Patient" sub="Check in and view your records" onPick={() => onPick('patient')} />
        <RoleCard role="doctor" title="Doctor" sub="Consult and manage prescriptions" onPick={() => onPick('doctor')} />
        <RoleCard role="staff" title="Front desk staff" sub="Manage the queue and checkout" onPick={() => onPick('staff')} />
        <RoleCard role="lab" title="Lab technician" sub="Work the lab queue and enter results" onPick={() => onPick('lab')} />
        <RoleCard role="pharmacy" title="Pharmacist" sub="Work the pharmacy queue and dispense prescriptions" onPick={() => onPick('pharmacy')} />
        <RoleCard role="clinic" title="Register your clinic" sub="First time on ACISI? Start here as clinic admin" onPick={() => onPick('clinic')} />
      </div>
    </>
  );
}

/** The latest date of birth that is 18 today (YYYY-MM-DD), for the date picker. */
function latestAdultBirthday(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 18);
  return d.toISOString().slice(0, 10);
}

function PatientSignupForm({ onBack }: { onBack: () => void }) {
  const navigate = useNavigate();
  const { setSession } = usePatientAuth();
  const [fullName, setFullName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [sex, setSex] = useState<'' | 'FEMALE' | 'MALE' | 'OTHER'>('');
  const [email, setEmail] = useState('');
  const [crossClinicConsent, setCrossClinicConsent] = useState(false);
  const [acceptLegal, setAcceptLegal] = useState(false);
  const [identity, setIdentity] = useState<PatientIdentity>(EMPTY_IDENTITY);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [pending, setPending] = useState<{ pendingId: string; smsSent: boolean; message?: string } | null>(null);

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);

    const parts = fullName.trim().split(/\s+/);
    if (parts.length < 2) {
      setError('Please enter both first and last name.');
      return;
    }
    if (!legalBoxSatisfied(true, acceptLegal)) {
      setError('Please accept the Terms of Service and Privacy Notice to create your account.');
      return;
    }

    setSubmitting(true);
    try {
      setPending(
        await api.registerPatient({
          firstName: parts[0] as string,
          lastName: parts.slice(1).join(' '),
          phoneNumber,
          dateOfBirth: dateOfBirth || undefined,
          sex: sex || undefined,
          email: email || undefined,
          crossClinicConsent,
          acceptLegal,
          identity,
        }),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  if (pending) {
    return (
      <VerifySignupPhone
        pending={pending}
        phoneNumber={phoneNumber}
        onBack={() => setPending(null)}
        onVerified={(session) => {
          // Update PatientAuthContext's session directly before navigating
          // client-side: PatientLayout's guard reads context state.
          setSession(session);
          navigate('/patient', { replace: true });
        }}
      />
    );
  }

  return (
    <form className="auth-form" onSubmit={(e) => void handleSubmit(e)}>
      <button type="button" className="auth-back" onClick={onBack}>
        &larr; Back
      </button>
      <h1 className="auth-h1">Patient sign up</h1>
      <p className="auth-sub">Takes a minute. We&apos;ll text you a code to confirm your phone, then you choose your PIN.</p>

      <div className="field">
        <label>Full name</label>
        <input type="text" required placeholder="Lisa Jane" value={fullName} onChange={(e) => setFullName(e.target.value)} />
      </div>
      <div className="field">
        <label>Phone number</label>
        <input type="tel" required placeholder="07XX XXX XXX" value={phoneNumber} onChange={(e) => setPhoneNumber(e.target.value)} />
      </div>
      <div className="field">
        <label>Date of birth</label>
        <input type="date" required max={latestAdultBirthday()} value={dateOfBirth} onChange={(e) => setDateOfBirth(e.target.value)} />
        <p className="field-hint">You need to be 18 or older. A parent or guardian checks a child in at the clinic.</p>
      </div>
      <div className="field">
        <label htmlFor="signup-sex">Sex (optional)</label>
        <select id="signup-sex" value={sex} onChange={(e) => setSex(e.target.value as '' | 'FEMALE' | 'MALE' | 'OTHER')}>
          <option value="">Prefer not to say</option>
          <option value="FEMALE">Female</option>
          <option value="MALE">Male</option>
          <option value="OTHER">Other</option>
        </select>
      </div>
      <div className="field">
        <label>Email (optional)</label>
        <input
          type="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>
      <details style={{ marginBottom: 16 }}>
        <summary style={{ cursor: 'pointer', fontSize: 14 }}>ID document and next of kin (optional)</summary>
        <IdentityFields value={identity} onChange={setIdentity} />
      </details>
      <label style={{ display: 'flex', gap: 8, fontSize: 13, color: 'var(--ink-dim)', marginBottom: 16, alignItems: 'flex-start' }}>
        <input type="checkbox" checked={crossClinicConsent} onChange={(e) => setCrossClinicConsent(e.target.checked)} style={{ width: 'auto', marginTop: 3 }} />
        <span>Allow ACISI clinics I visit to see my records from other ACISI clinics (optional, off by default). You can change this any time in your Account. If you leave it off, a clinic can only see them if you give it a one-time code.</span>
      </label>
      <AcceptLegalCheckbox checked={acceptLegal} onChange={setAcceptLegal} />

      {error && <p className="auth-error">{error}</p>}
      <button className="auth-submit" type="submit" disabled={submitting || !acceptLegal}>
        {submitting ? 'Sending code…' : 'Continue'}
      </button>
    </form>
  );
}

/**
 * Steps 2 and 3 of patient signup: first the code sent by SMS (the phone is
 * verified), THEN the patient chooses their 6-digit PIN and the account is
 * created. If the code couldn't be sent, the signup is kept and the clinic's
 * front desk can finish it (they give the patient a setup code for the PIN).
 */
function VerifySignupPhone({
  pending,
  phoneNumber,
  onBack,
  onVerified,
}: {
  pending: { pendingId: string; smsSent: boolean; message?: string };
  phoneNumber: string;
  onBack: () => void;
  onVerified: (session: PatientSession) => void;
}) {
  const [code, setCode] = useState('');
  const [pinSetupToken, setPinSetupToken] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(pending.smsSent ? null : (pending.message ?? null));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function verify(e: FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.verifySignup(pending.pendingId, code.trim());
      setPinSetupToken(res.pinSetupToken);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function resend(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await api.resendSignupCode(pending.pendingId);
      setNotice(res.smsSent ? 'A new code is on its way.' : (res.message ?? null));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (pinSetupToken) {
    return <ChooseSignupPin pendingId={pending.pendingId} pinSetupToken={pinSetupToken} onDone={onVerified} />;
  }

  return (
    <form className="auth-form" onSubmit={(e) => void verify(e)}>
      <button type="button" className="auth-back" onClick={onBack}>
        &larr; Back
      </button>
      <h1 className="auth-h1">Confirm your phone number</h1>
      <p className="auth-sub">
        {pending.smsSent ? `We sent a 6-digit code to ${phoneNumber}. Enter it to confirm your phone. Next, you'll choose your PIN.` : 'Your details are saved.'}
      </p>
      {notice && <p className="auth-notice" role="status">{notice}</p>}
      <div className="field">
        <label>Code from the SMS</label>
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          pattern="\d{6}"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
        />
      </div>
      {error && <p className="auth-error">{error}</p>}
      <button className="auth-submit" type="submit" disabled={busy || code.length !== 6}>
        {busy ? 'Checking…' : 'Confirm phone number'}
      </button>
      <button type="button" className="auth-back" style={{ marginTop: 12 }} disabled={busy} onClick={() => void resend()}>
        Send the code again
      </button>
    </form>
  );
}

/** Step 3: the phone is verified; now the patient chooses their PIN and the account is created. */
function ChooseSignupPin({
  pendingId,
  pinSetupToken,
  onDone,
}: {
  pendingId: string;
  pinSetupToken: string;
  onDone: (session: PatientSession) => void;
}) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(await api.setSignupPin(pendingId, pinSetupToken, pin));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={(e) => void submit(e)}>
      <h1 className="auth-h1">Phone confirmed. Now choose your PIN</h1>
      <p className="auth-sub">You&apos;ll use it with your phone number or patient ID to log in.</p>
      <div className="field">
        <label htmlFor="signup-pin">Create a PIN</label>
        <input
          id="signup-pin"
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          required
          minLength={6}
          maxLength={6}
          pattern="\d{6}"
          placeholder="6-digit PIN"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
        />
        <p className="field-hint">6 digits. Avoid birthdays, your phone number, and easy patterns like 123456 or 111111.</p>
      </div>
      {error && <p className="auth-error">{error}</p>}
      <button className="auth-submit" type="submit" disabled={busy || pin.length !== 6}>
        {busy ? 'Creating account…' : 'Create account'}
      </button>
    </form>
  );
}

function StaffSignupForm({
  role,
  onBack,
  onDone,
}: {
  role: 'DOCTOR' | 'RECEPTIONIST' | 'LAB_TECHNICIAN' | 'PHARMACIST';
  onBack: () => void;
  onDone: (staffCode: string) => void;
}) {
  const [name, setName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [email, setEmail] = useState('');
  const [acceptConfidentiality, setAcceptConfidentiality] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [pin, setPin] = useState('');
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  const [departmentId, setDepartmentId] = useState('');
  const [inviteCodeChecked, setInviteCodeChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function checkInviteCode(): Promise<void> {
    if (role !== 'DOCTOR' || !inviteCode.trim()) return;
    setError(null);
    try {
      const res = await api.getDepartmentsByInviteCode(inviteCode.trim());
      setDepartments(res.departments);
      setInviteCodeChecked(true);
      if (res.departments.length > 0) setDepartmentId(res.departments[0]!.id);
    } catch {
      setDepartments([]);
      setInviteCodeChecked(false);
    }
  }

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);

    if (!inviteCode.trim()) {
      setError('Enter the clinic invite code your admin shared with you first.');
      return;
    }
    if (role === 'DOCTOR' && !departmentId) {
      setError('Please choose which department you’re joining.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.registerStaff({
        name,
        phoneNumber,
        inviteCode: inviteCode.trim(),
        pin,
        role,
        departmentId: role === 'DOCTOR' ? departmentId : undefined,
        email: email.trim() || undefined,
        acceptConfidentiality,
      });
      onDone(res.staffCode);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={(e) => void handleSubmit(e)}>
      <button type="button" className="auth-back" onClick={onBack}>
        &larr; Back
      </button>
      <h1 className="auth-h1">{role === 'DOCTOR' ? 'Doctor sign up' : role === 'LAB_TECHNICIAN' ? 'Lab technician sign up' : role === 'PHARMACIST' ? 'Pharmacist sign up' : 'Staff sign up'}</h1>
      <p className="auth-sub">
        {role === 'DOCTOR'
          ? "Doctor accounts are set up by your clinic. If your clinic is already on ACISI, ask your admin for an invite code."
          : 'Staff accounts are set up by your clinic administrator, the same as doctor accounts, to keep the front desk secure.'}
      </p>

      <div className="field">
        <label>Full name</label>
        <input type="text" required placeholder={role === 'DOCTOR' ? 'Dr. Matthew James' : 'Sarah Grace'} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label>Phone number</label>
        <input type="tel" required placeholder="07XX XXX XXX" value={phoneNumber} onChange={(e) => setPhoneNumber(e.target.value)} />
      </div>
      <div className="field">
        <label>Work email (optional)</label>
        <input type="email" autoComplete="email" placeholder="name@clinic.co.ke" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="field">
        <label>Clinic invite code</label>
        <input
          type="text"
          required
          placeholder="Provided by your clinic"
          value={inviteCode}
          onChange={(e) => {
            setInviteCode(e.target.value);
            setInviteCodeChecked(false);
          }}
          onBlur={() => void checkInviteCode()}
        />
      </div>
      {role === 'DOCTOR' && inviteCodeChecked && (
        <div className="field">
          <label>Department</label>
          {departments.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--ink-dim)' }}>No departments found for that invite code.</p>
          ) : (
            <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      <div className="field">
        <label>Create a PIN</label>
        <input type="password" inputMode="numeric" required minLength={6} maxLength={6} pattern="\d{6}" placeholder="6-digit PIN" value={pin} onChange={(e) => setPin(e.target.value)} />
        <p className="field-hint">6 digits. Avoid birthdays, your phone number, and easy patterns like 123456 or 111111.</p>
      </div>

      <ConfidentialityCheckbox checked={acceptConfidentiality} onChange={setAcceptConfidentiality} />

      {error && <p className="auth-error">{error}</p>}
      <button className="auth-submit" type="submit" disabled={submitting || !acceptConfidentiality}>
        {submitting ? 'Creating account…' : 'Create account'}
      </button>
    </form>
  );
}

interface DraftDepartment {
  name: string;
  code: string;
  fee: string;
}

function ClinicSignupForm({ onBack, onDone }: { onBack: () => void; onDone: (inviteCode: string, staffCode: string) => void }) {
  const [step, setStep] = useState<'details' | 'departments'>('details');
  const [name, setName] = useState('');
  const [county, setCounty] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminPhoneNumber, setAdminPhoneNumber] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [acceptConfidentiality, setAcceptConfidentiality] = useState(false);
  const [adminPin, setAdminPin] = useState('');
  const [departments, setDepartments] = useState<DraftDepartment[]>([{ name: 'General', code: 'GEN', fee: '' }]);
  const [acceptLegal, setAcceptLegal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (step === 'details') {
      setError(null);
      setStep('departments');
      return;
    }
    const problem = departmentsProblem(departments);
    if (problem) {
      setError(problem);
      return;
    }
    if (!legalBoxSatisfied(true, acceptLegal)) {
      setError('Please accept the Terms of Service and Privacy Notice to register your clinic.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.registerClinic({
        name,
        county: county || undefined,
        adminName,
        adminPhoneNumber,
        adminEmail: adminEmail.trim() || undefined,
        acceptConfidentiality,
        adminPin,
        departments: departments.map((d) => ({ name: cleanName(d.name), code: d.code.trim().toUpperCase(), consultationFeeKes: d.fee.trim() ? Number(d.fee.trim()) : null })),
        acceptLegal,
      });
      onDone(res.inviteCode, res.staffCode);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={(e) => void handleSubmit(e)}>
      <button
        type="button"
        className="auth-back"
        onClick={() => {
          setError(null);
          if (step === 'departments') setStep('details');
          else onBack();
        }}
      >
        &larr; Back
      </button>
      <p className="step-pill">Step {step === 'details' ? 1 : 2} of 2</p>
      {step === 'details' ? (
        <>
          <h1 className="auth-h1">Register your clinic</h1>
          <p className="auth-sub">
            You&apos;ll become this clinic&apos;s admin on ACISI, and can invite your doctors and front-desk staff right
            after.
          </p>

          <div className="field">
            <label>Clinic name</label>
            <input type="text" required placeholder="Sunrise Family Clinic" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>Clinic location</label>
            <input type="text" placeholder="Kenyatta Market, Nairobi" value={county} onChange={(e) => setCounty(e.target.value)} />
          </div>
          <div className="field">
            <label>Your full name</label>
            <input type="text" required placeholder="You'll be the clinic admin" value={adminName} onChange={(e) => setAdminName(e.target.value)} />
          </div>
          <div className="field">
            <label>Phone number</label>
            <input type="tel" required placeholder="07XX XXX XXX" value={adminPhoneNumber} onChange={(e) => setAdminPhoneNumber(e.target.value)} />
          </div>
          <div className="field">
            <label>Work email (optional)</label>
            <input type="email" autoComplete="email" placeholder="name@clinic.co.ke" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} />
          </div>
          <div className="field">
            <label>Create a PIN</label>
            <input type="password" inputMode="numeric" required minLength={6} maxLength={6} pattern="\d{6}" placeholder="6-digit PIN" value={adminPin} onChange={(e) => setAdminPin(e.target.value)} />
            <p className="field-hint">6 digits. Avoid birthdays, your phone number, and easy patterns like 123456 or 111111.</p>
          </div>

          {error && <p className="auth-error">{error}</p>}
          <button className="auth-submit" type="submit">
            Continue to departments
          </button>
        </>
      ) : (
        <>
          <h1 className="auth-h1">Your departments</h1>
          <p className="auth-sub">
            Patients pick one when they check in, and doctors only see their own departments&apos; patients. You can change
            these any time in Settings.
          </p>
          <DepartmentPicker departments={departments} onChange={setDepartments} />
          <AcceptLegalCheckbox checked={acceptLegal} onChange={setAcceptLegal} />
          <ConfidentialityCheckbox checked={acceptConfidentiality} onChange={setAcceptConfidentiality} />
          {error && <p className="auth-error">{error}</p>}
          <button className="auth-submit" type="submit" disabled={submitting || !acceptLegal || !acceptConfidentiality}>
            {submitting ? 'Registering…' : 'Register clinic'}
          </button>
        </>
      )}
    </form>
  );
}

/** What's wrong with the department list, if anything (the server checks the same rules). */
function departmentsProblem(list: DraftDepartment[]): string | null {
  if (list.length === 0) return 'Add at least one department.';
  const names = new Set<string>();
  const codes = new Set<string>();
  for (const d of list) {
    const n = cleanName(d.name);
    if (n.length < 2) return 'Each department needs a name of at least 2 characters.';
    if (names.has(nameKey(n))) return `"${n}" is listed twice.`;
    names.add(nameKey(n));
    const code = d.code.trim().toUpperCase();
    if (!CODE_PATTERN.test(code)) return `The short code for ${n} must be 2–6 capital letters or numbers, e.g. GEN.`;
    if (codes.has(code)) return `The short code ${code} is used twice.`;
    codes.add(code);
    if (d.fee.trim() && !/^\d{1,7}$/.test(d.fee.trim())) return `The fee for ${n} must be a whole number of KES.`;
  }
  return null;
}

function DepartmentPicker({ departments, onChange }: { departments: DraftDepartment[]; onChange: (next: DraftDepartment[]) => void }) {
  const [custom, setCustom] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const has = (n: string) => departments.some((d) => nameKey(d.name) === nameKey(n));

  function add(rawName: string): boolean {
    const n = cleanName(rawName);
    if (n.length < 2) {
      setCustomError('Type a department name (at least 2 characters).');
      return false;
    }
    if (has(n)) {
      setCustomError(`"${n}" is already in your list.`);
      return false;
    }
    setCustomError(null);
    onChange([...departments, { name: n, code: suggestCode(n, departments.map((d) => d.code.toUpperCase())), fee: '' }]);
    return true;
  }

  function toggle(n: string) {
    if (has(n)) onChange(departments.filter((d) => nameKey(d.name) !== nameKey(n)));
    else add(n);
  }

  function update(i: number, patch: Partial<DraftDepartment>) {
    onChange(departments.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  }

  return (
    <div className="dept-picker">
      <p className="field-label-dark">Tap to add common departments</p>
      <div className="dept-suggestions" role="group" aria-label="Suggested departments">
        {SUGGESTED_DEPARTMENTS.map((n) => (
          <button key={n} type="button" className={`dept-chip${has(n) ? ' is-on' : ''}`} aria-pressed={has(n)} onClick={() => toggle(n)}>
            {has(n) ? <Check size={15} aria-hidden /> : <Plus size={15} aria-hidden />} {n}
          </button>
        ))}
      </div>

      <div className="field dept-add">
        <label htmlFor="dept-custom">Add your own department</label>
        <div className="dept-add-row">
          <input
            id="dept-custom"
            type="text"
            maxLength={60}
            placeholder="e.g. Braces, Invisalign, Oral Surgery"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (add(custom)) setCustom('');
              }
            }}
          />
          <button type="button" className="dept-add-btn" onClick={() => add(custom) && setCustom('')}>
            <Plus size={16} aria-hidden /> Add
          </button>
        </div>
        {customError && <p className="field-hint dept-hint-error">{customError}</p>}
      </div>

      <p className="field-label-dark">
        Your departments <span className="dept-count">{departments.length}</span>
      </p>
      {departments.length === 0 ? (
        <p className="dept-empty">Add at least one department.</p>
      ) : (
        <ul className="dept-list">
          {departments.map((d, i) => (
            <li key={`${nameKey(d.name)}-${i}`} className="dept-row">
              <div className="dept-row-head">
                <span className="dept-row-name">{d.name}</span>
                <button type="button" className="dept-remove" aria-label={`Remove ${d.name}`} onClick={() => onChange(departments.filter((_, j) => j !== i))}>
                  <X size={16} aria-hidden />
                </button>
              </div>
              <div className="dept-row-fields">
                <label>
                  <span>Short code</span>
                  <input value={d.code} maxLength={6} onChange={(e) => update(i, { code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} />
                </label>
                <label>
                  <span>Consultation fee (KES, optional)</span>
                  <input inputMode="numeric" placeholder="Clinic default" value={d.fee} onChange={(e) => update(i, { fee: e.target.value.replace(/[^\d]/g, '') })} />
                </label>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StaffConfirm({ staffCode }: { staffCode: string }) {
  return (
    <div style={{ textAlign: 'center' }}>
      <div className="confirm-badge">
        <Check size={26} aria-hidden />
      </div>
      <h1 className="auth-h1">You&apos;re set up</h1>
      <p className="auth-sub">Your clinic&apos;s invite code was recognized. Here&apos;s your own ACISI staff ID.</p>
      <div className="confirm-code-box">
        <p className="label">Your staff ID</p>
        <p className="code">{staffCode}</p>
      </div>
      <p className="auth-note">Use this staff ID and the PIN you just set to log in from now on.</p>
      <p className="auth-switch">
        <Link to="/login">Log in now</Link>
      </p>
    </div>
  );
}

function ClinicConfirm({ inviteCode, staffCode }: { inviteCode: string; staffCode: string }) {
  return (
    <div style={{ textAlign: 'center' }}>
      <div className="confirm-badge">
        <Check size={26} aria-hidden />
      </div>
      <h1 className="auth-h1">Your clinic is registered</h1>
      <p className="auth-sub">
        You&apos;re now the clinic admin. Share this invite code with your doctors and front-desk staff so they can
        create their own accounts.
      </p>
      <div className="confirm-code-box">
        <p className="label">Clinic invite code</p>
        <p className="code">{inviteCode}</p>
      </div>
      <div className="confirm-code-box">
        <p className="label">Your admin staff ID</p>
        <p className="code">{staffCode}</p>
      </div>
      <p className="auth-note">Keep both somewhere safe. You&apos;ll use your staff ID and a PIN to log in from now on.</p>
      <p className="auth-switch">
        <Link to="/login">Log in now</Link>
      </p>
    </div>
  );
}
