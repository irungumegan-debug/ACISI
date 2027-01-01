import { useEffect, useState } from 'react';
import { AdminDepartment, api, ApiError, ClinicStaffListItem, DoctorPresenceStatus, MfaStatus } from '../lib/api';
import { MfaSetupSection } from '../components/MfaSetupSection';
import { PaymentSettingsSection } from '../components/PaymentSettingsSection';
import { SurveillanceEmailSection } from '../components/SurveillanceEmailSection';
import { SingleSignOnSection } from '../components/SingleSignOnSection';
import { DepartmentsSection } from '../components/DepartmentsSection';
import { LabTestsSection } from '../components/LabTestsSection';
import { PharmacySettingSection } from '../components/Pharmacy';
import { Building2, FlaskConical, KeyRound, Pill, RefreshCw, ShieldCheck, UsersRound, Wallet } from 'lucide-react';
import { Avatar, Badge, Card, EmptyState, SkeletonList, Tone } from '../components/ui';
import { useAuth } from '../context/AuthContext';

const PIN_PATTERN = /^\d{6}$/;

const PRESENCE_LABEL: Record<DoctorPresenceStatus, string> = {
  IN: 'In today',
  OUT: 'Out today',
  NOT_IN_YET: 'Not in today',
};

const PRESENCE_TONE: Record<DoctorPresenceStatus, Tone> = {
  IN: 'success',
  OUT: 'warning',
  NOT_IN_YET: 'neutral',
};

const ROLE_LABEL: Record<string, string> = { ADMIN: 'Clinic admin', RECEPTIONIST: 'Front desk', CLINICIAN: 'Clinician', DOCTOR: 'Doctor', LAB_TECHNICIAN: 'Lab technician', PHARMACIST: 'Pharmacist' };
const smallBtn =
  'min-h-9 rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-navy-900 transition hover:border-gold-500 disabled:opacity-50';

export function SettingsPage() {
  const { session } = useAuth();
  const [mfa, setMfa] = useState<MfaStatus | null>(null);
  const loadMfa = () => {
    api.getMfaStatus().then(setMfa).catch(() => setMfa(null));
  };
  useEffect(loadMfa, []);

  // Doctors: Settings holds only their own multi-factor login. Anyone past
  // the multi-factor deadline sees only that too, until it is set up.
  if (session?.role !== 'ADMIN' || mfa?.overdue) {
    return (
      <div className="max-w-3xl">
        <h1 className="font-display text-2xl font-bold tracking-tight text-navy-900 sm:text-[28px]">Settings</h1>
        <p className="mb-6 mt-1 text-sm text-ink-500">Your login security.</p>
        {mfa?.overdue && (
          <p role="alert" className="mb-5 rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-900">
            The deadline to set up multi-factor login has passed. Set it up below to continue using ACISI. It takes about 2 minutes.
          </p>
        )}
        {mfa === null ? null : mfa.available ? (
          <MfaSetupSection status={mfa} onChanged={loadMfa} />
        ) : (
          <Card title="Multi-factor login" icon={ShieldCheck}>
            <p className="text-sm text-ink-500">Multi-factor login is not switched on yet. Nothing to do for now.</p>
          </Card>
        )}
      </div>
    );
  }
  return <ClinicSettings mfa={mfa} onMfaChanged={loadMfa} />;
}

function ClinicSettings({ mfa, onMfaChanged }: { mfa: MfaStatus | null; onMfaChanged: () => void }) {
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);

  const [staff, setStaff] = useState<ClinicStaffListItem[] | null>(null);
  const [staffError, setStaffError] = useState<string | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [resettingAppId, setResettingAppId] = useState<string | null>(null);
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);
  const [makingAdminId, setMakingAdminId] = useState<string | null>(null);
  const { session } = useAuth();
  const [resetResult, setResetResult] = useState<{ staffCode: string; name: string; newPin: string } | null>(null);
  const [togglingPresenceId, setTogglingPresenceId] = useState<string | null>(null);
  const [departments, setDepartments] = useState<AdminDepartment[] | null>(null);
  const [editingDeptsFor, setEditingDeptsFor] = useState<string | null>(null);

  async function loadStaff(): Promise<void> {
    try {
      const res = await api.getClinicStaff();
      setStaff(res.staff);
    } catch (err) {
      setStaffError(err instanceof ApiError ? err.message : 'Failed to load staff');
    }
  }

  async function loadDepartments(): Promise<void> {
    const res = await api.getAdminDepartments();
    setDepartments(res.departments);
  }

  useEffect(() => {
    loadDepartments().catch(() => setDepartments([]));

    api
      .getInviteCode()
      .then((res) => setInviteCode(res.inviteCode))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load invite code'));

    void loadStaff();
  }, []);

  async function handleRegenerate(): Promise<void> {
    if (!confirm('Regenerate the invite code? The old code will stop working for new signups.')) return;
    setRegenerating(true);
    setError(null);
    try {
      const res = await api.regenerateInviteCode();
      setInviteCode(res.inviteCode);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to regenerate invite code');
    } finally {
      setRegenerating(false);
    }
  }

  async function handleResetPin(member: ClinicStaffListItem): Promise<void> {
    if (!confirm(`Reset the PIN for ${member.name} (${member.staffCode})? They'll need the new PIN to log in.`)) return;

    const typed = prompt('Enter a specific 6-digit PIN, or leave blank to generate one automatically (recommended):');
    if (typed === null) return; // cancelled
    const customPin = typed.trim();
    if (customPin && !PIN_PATTERN.test(customPin)) {
      setStaffError('PIN must be exactly 6 digits');
      return;
    }

    setResettingId(member.id);
    setStaffError(null);
    try {
      const result = await api.resetStaffPin(member.id, customPin || undefined);
      setResetResult(result);
    } catch (err) {
      setStaffError(err instanceof ApiError ? err.message : 'Failed to reset PIN');
    } finally {
      setResettingId(null);
    }
  }

  async function handleResetAuthenticator(member: ClinicStaffListItem): Promise<void> {
    if (
      !confirm(
        `Reset the authenticator app for ${member.name} (${member.staffCode})?\n\nDo this only if they lost or changed their phone, and you have checked it is really them. They are logged out now. They log in with their PIN and set the app up again in Settings → Multi-factor login (scan a new QR code).`,
      )
    )
      return;
    setResettingAppId(member.id);
    setStaffError(null);
    try {
      await api.resetStaffAuthenticator(member.id);
      setStaff((prev) => prev && prev.map((s) => (s.id === member.id ? { ...s, authenticatorSetUp: false } : s)));
    } catch (err) {
      setStaffError(err instanceof ApiError ? err.message : 'Failed to reset the authenticator app');
    } finally {
      setResettingAppId(null);
    }
  }

  async function handleEditEmail(member: ClinicStaffListItem): Promise<void> {
    const next = prompt(
      `Work email for ${member.name} (${member.staffCode}).\n\nUsed to contact them, and to match them the first time they sign in with their work account. Changing it unlinks their work account. Leave empty to remove it.`,
      member.email ?? '',
    );
    if (next === null) return;
    setStaffError(null);
    try {
      const r = await api.setStaffEmail(member.id, next.trim() || null);
      setStaff((prev) => prev && prev.map((s) => (s.id === member.id ? { ...s, email: r.email, ssoLinked: r.ssoLinked } : s)));
    } catch (err) {
      setStaffError(err instanceof ApiError ? err.message : 'Failed to save the email');
    }
  }

  async function handleMakeAdmin(member: ClinicStaffListItem): Promise<void> {
    if (
      !confirm(
        `Make ${member.name} (${member.staffCode}) a clinic admin?\n\nThey will be able to manage staff, reset PINs and change clinic settings, and will no longer work as ${ROLE_LABEL[member.role] ?? member.role}. They are logged out now and see the admin console at their next login.`,
      )
    )
      return;
    setMakingAdminId(member.id);
    setStaffError(null);
    try {
      await api.makeStaffAdmin(member.id);
      setStaff((prev) => prev && prev.map((s) => (s.id === member.id ? { ...s, role: 'ADMIN' } : s)));
    } catch (err) {
      setStaffError(err instanceof ApiError ? err.message : 'Failed to make admin');
    } finally {
      setMakingAdminId(null);
    }
  }

  async function handleDeactivate(member: ClinicStaffListItem): Promise<void> {
    if (
      !confirm(
        `Deactivate ${member.name} (${member.staffCode})?\n\nThey are logged out now and can't log in again. Their name stays on the visits and payments they handled. Patients already waiting for them can be moved with "Change doctor". To undo this, contact ACISI.`,
      )
    )
      return;
    setDeactivatingId(member.id);
    setStaffError(null);
    try {
      await api.deactivateStaff(member.id);
      setStaff((prev) => prev && prev.map((s) => (s.id === member.id ? { ...s, isActive: false, presence: null } : s)));
    } catch (err) {
      setStaffError(err instanceof ApiError ? err.message : 'Failed to deactivate');
    } finally {
      setDeactivatingId(null);
    }
  }

  async function handleTogglePresence(member: ClinicStaffListItem): Promise<void> {
    const nextStatus = member.presence === 'IN' ? 'OUT' : 'IN';
    setTogglingPresenceId(member.id);
    setStaffError(null);
    try {
      const result = await api.setStaffPresence(member.id, nextStatus);
      setStaff((prev) => prev && prev.map((s) => (s.id === member.id ? { ...s, presence: result.presence } : s)));
    } catch (err) {
      setStaffError(err instanceof ApiError ? err.message : 'Failed to update presence');
    } finally {
      setTogglingPresenceId(null);
    }
  }

  return (
    <div className="max-w-3xl">
      <h1 className="font-display text-2xl font-bold tracking-tight text-navy-900 sm:text-[28px]">Clinic settings</h1>
      <p className="mb-6 mt-1 text-sm text-ink-500">Your clinic&apos;s invite code, how patients pay at checkout, and your team.</p>

      <div className="space-y-6">
        <MfaSetupSection status={mfa} onChanged={onMfaChanged} />

        <Card title="Invite code" icon={KeyRound}>
          <p className="mb-4 text-sm text-ink-500">
            {session?.qmsOnly
              ? 'Share this invite code with your staff (front desk, nurses, doctors, lab, cashier) so they can create their own logins for the queue.'
              : 'Share this invite code with doctors and front-desk staff so they can create their own accounts.'}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-navy-900 px-5 py-4">
            <p className="font-mono text-2xl font-semibold tracking-[0.12em] text-gold-300">{inviteCode ?? '—'}</p>
            <button
              onClick={() => void handleRegenerate()}
              disabled={regenerating || !inviteCode}
              className="inline-flex min-h-10 items-center gap-2 rounded-full border border-white/20 px-4 py-2 text-sm font-semibold text-white transition hover:border-gold-400 hover:text-gold-300 disabled:opacity-50"
            >
              <RefreshCw size={15} aria-hidden /> {regenerating ? 'Regenerating…' : 'Regenerate invite code'}
            </button>
          </div>
          {error && (
            <p role="alert" className="mt-3 text-sm text-red-700">
              {error}
            </p>
          )}
        </Card>

        {!session?.qmsOnly && (
          <>
        <Card title="Departments" icon={Building2}>
          <p className="mb-5 text-sm text-ink-500">
            The departments patients check in to. Each can have its own short code and consultation fee.
          </p>
          <DepartmentsSection
            departments={departments}
            onChanged={async () => {
              await loadDepartments();
              await loadStaff();
            }}
          />
        </Card>

        <Card title="Lab tests" icon={FlaskConical}>
          <p className="mb-5 text-sm text-ink-500">
            The tests your lab offers and their prices. Doctors choose from this list, and the tests are added to the patient&apos;s bill at checkout.
          </p>
          <LabTestsSection />
        </Card>

        <Card title="Pharmacy" icon={Pill}>
          <p className="mb-5 text-sm text-ink-500">
            Turn on if your clinic has its own pharmacy. Front desk can then send the doctor&apos;s prescription to the pharmacy queue at checkout. Off: checkout works as before.
          </p>
          <PharmacySettingSection />
        </Card>

        <Card title="Payments" icon={Wallet}>
          <p className="mb-5 text-sm text-ink-500">How patients pay the clinic at checkout. The ACISI check-in fee is separate and unaffected.</p>
          <PaymentSettingsSection />
        </Card>

        <SurveillanceEmailSection />
          </>
        )}

        <SingleSignOnSection />

        <Card title="Staff & doctors" icon={UsersRound}>
          <p className="mb-4 text-sm text-ink-500">
            Reset a staff or doctor&apos;s PIN if they&apos;ve forgotten it (staff can&apos;t reset their own), and choose which departments each doctor
            sees. Keep at least 2 clinic admins, so one can reset the other&apos;s PIN: use &ldquo;Make admin&rdquo; on a front desk, clinician or
            lab staff member.
          </p>

          {resetResult && (
            <div className="mb-4 rounded-2xl border border-gold-500/50 bg-gold-tint p-4" role="status">
              <p className="text-sm text-navy-900">
                New PIN for <strong>{resetResult.name}</strong> ({resetResult.staffCode}):
              </p>
              <p className="my-1 font-mono text-3xl font-semibold tracking-[0.2em] text-navy-900">{resetResult.newPin}</p>
              <p className="text-xs text-gold-700">Share this with them now — it won&apos;t be shown again.</p>
              <button onClick={() => setResetResult(null)} className="mt-2 text-xs font-semibold text-navy-900 underline">
                Dismiss
              </button>
            </div>
          )}

          {staffError && (
            <p role="alert" className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {staffError}
            </p>
          )}

          {staff === null ? (
            <SkeletonList rows={3} label="Loading staff" />
          ) : staff.length === 0 ? (
            <EmptyState icon={UsersRound} title="No staff registered yet">
              Share the invite code above so your team can sign up.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200">
              {staff.map((member) => (
                <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 transition hover:bg-cream-50">
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar name={member.name} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-navy-900">
                        {member.name}
                        {!member.isActive && <span className="ml-2 text-xs font-normal text-slate-400">(inactive)</span>}
                      </p>
                      <p className="text-xs text-ink-500">
                        {member.staffCode} · {ROLE_LABEL[member.role] ?? member.role}
                        {member.email ? ` · ${member.email}` : ''}
                        {member.role !== 'DOCTOR' && member.departmentName ? ` · ${member.departmentName}` : ''}
                      </p>
                      {member.role === 'DOCTOR' && (
                        <p className="mt-1 flex flex-wrap items-center gap-1.5">
                          {member.departments.map((d) => (
                            <span key={d.id} className="rounded-full bg-gold-tint px-2 py-0.5 text-[11px] font-semibold text-navy-900">
                              {d.name}
                            </span>
                          ))}
                          <button
                            type="button"
                            onClick={() => setEditingDeptsFor(editingDeptsFor === member.id ? null : member.id)}
                            className="text-[11px] font-semibold text-gold-700 underline underline-offset-2"
                          >
                            {editingDeptsFor === member.id ? 'Close' : 'Edit departments'}
                          </button>
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {mfa?.available && member.isActive && (member.role === 'ADMIN' || member.role === 'DOCTOR') && (
                      <Badge tone={member.authenticatorSetUp ? 'success' : 'neutral'}>{member.authenticatorSetUp ? 'Multi-factor on' : 'Multi-factor not set up'}</Badge>
                    )}
                    {member.presence && <Badge tone={PRESENCE_TONE[member.presence]}>{PRESENCE_LABEL[member.presence]}</Badge>}
                    {member.presence && (
                      <button onClick={() => void handleTogglePresence(member)} disabled={togglingPresenceId === member.id} className={smallBtn}>
                        {togglingPresenceId === member.id ? 'Updating…' : member.presence === 'IN' ? 'Mark out today' : 'Mark in today'}
                      </button>
                    )}
                    {member.ssoLinked && <Badge tone="success">Work account linked</Badge>}
                    <button onClick={() => void handleEditEmail(member)} className={smallBtn}>
                      {member.email ? 'Change email' : 'Add work email'}
                    </button>
                    <button onClick={() => void handleResetPin(member)} disabled={resettingId === member.id} className={smallBtn}>
                      {resettingId === member.id ? 'Resetting…' : 'Reset PIN'}
                    </button>
                    {member.authenticatorSetUp && (
                      <button onClick={() => void handleResetAuthenticator(member)} disabled={resettingAppId === member.id} className={smallBtn}>
                        {resettingAppId === member.id ? 'Resetting…' : 'Reset authenticator app'}
                      </button>
                    )}
                    {member.isActive && member.role !== 'ADMIN' && member.role !== 'DOCTOR' && (
                      <button onClick={() => void handleMakeAdmin(member)} disabled={makingAdminId === member.id} className={smallBtn}>
                        {makingAdminId === member.id ? 'Saving…' : 'Make admin'}
                      </button>
                    )}
                    {member.isActive && member.id !== session?.staffId && (
                      <button onClick={() => void handleDeactivate(member)} disabled={deactivatingId === member.id} className={smallBtn}>
                        {deactivatingId === member.id ? 'Deactivating…' : 'Deactivate'}
                      </button>
                    )}
                  </div>
                  {editingDeptsFor === member.id && (
                    <DoctorDepartmentsEditor
                      doctor={member}
                      departments={(departments ?? []).filter((d) => d.isActive)}
                      onCancel={() => setEditingDeptsFor(null)}
                      onSaved={async () => {
                        setEditingDeptsFor(null);
                        await Promise.all([loadStaff(), loadDepartments()]);
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

/** Checklist of the clinic's active departments for one doctor (at least one). */
function DoctorDepartmentsEditor({
  doctor,
  departments,
  onCancel,
  onSaved,
}: {
  doctor: ClinicStaffListItem;
  departments: AdminDepartment[];
  onCancel: () => void;
  onSaved: () => Promise<void>;
}) {
  const activeIds = new Set(departments.map((d) => d.id));
  const [selected, setSelected] = useState<Set<string>>(new Set(doctor.departments.map((d) => d.id).filter((id) => activeIds.has(id))));
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function save() {
    if (selected.size === 0) return setProblem('Pick at least one department.');
    setSaving(true);
    setProblem(null);
    try {
      await api.setDoctorDepartments(doctor.id, [...selected]);
      await onSaved();
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Failed to save departments');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="w-full rounded-2xl border border-slate-200 bg-cream-50 p-4">
      <p className="mb-2 text-sm font-semibold text-navy-900">Departments {doctor.name} sees</p>
      <p className="mb-3 text-xs text-ink-500">They only see patients checked in to these departments.</p>
      <div className="flex flex-wrap gap-2">
        {departments.map((d) => {
          const on = selected.has(d.id);
          return (
            <label
              key={d.id}
              className={`inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-medium transition ${
                on ? 'border-navy-900 bg-navy-900 text-white' : 'border-slate-300 bg-white text-navy-900 hover:border-gold-500'
              }`}
            >
              <input type="checkbox" className="sr-only" checked={on} onChange={() => toggle(d.id)} />
              {d.name}
              <span className={`font-mono text-[10px] tracking-wider ${on ? 'text-gold-300' : 'text-ink-500'}`}>{d.code}</span>
            </label>
          );
        })}
      </div>
      {problem && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {problem}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={saving} className={smallBtn}>
          Cancel
        </button>
        <button type="button" onClick={() => void save()} disabled={saving} className={`${smallBtn} border-navy-900 bg-navy-900 text-white hover:text-gold-300`}>
          {saving ? 'Saving…' : 'Save departments'}
        </button>
      </div>
    </div>
  );
}
