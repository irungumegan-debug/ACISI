import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AllergyConflict, api, ApiError, EncounterDetail, Icd11Code, IHR_TEXT, NotifiableAlert } from '../lib/api';
import { describeLine, DraftLine, emptyLine, isBlankLine, lineProblem, PrescriptionEditor, toPrescriptionLine, usePrescriptionOptions } from '../components/PrescriptionEditor';
import { Medications } from '../components/Medications';
import { Icd11Picker } from '../components/Icd11Picker';
import { useAuth } from '../context/AuthContext';
import { AlertTriangle, ArrowLeft, Building2, FileText, Lock, NotebookPen, Phone, Pill, ShieldCheck, Stethoscope } from 'lucide-react';
import { Avatar, btn, EmptyState, field, SkeletonList, StatusBadge } from '../components/ui';
import { PatientFiles } from '../components/PatientFiles';
import { HieVisitPanel } from '../components/HieVisitPanel';
import { ServiceOrdersEditor } from '../components/ServiceOrders';
import { VitalSignsCard } from '../components/VitalSigns';
import { ProblemList } from '../components/ProblemList';
import { FamilyHistory } from '../components/FamilyHistory';
import { LabOrdersForVisit, LabResultLine, RequestLabTests } from '../components/DoctorLab';
import { Allergies } from '../components/Allergies';

const textarea = `${field.input} min-h-36 resize-y py-3 text-base leading-relaxed sm:text-[15px]`;

const ROLE_LABEL: Record<string, string> = {
  DOCTOR: 'Doctor',
  CLINICIAN: 'Clinician',
  RECEPTIONIST: 'Receptionist',
  ADMIN: 'Clinic Administrator',
  LAB_TECHNICIAN: 'Lab Technician',
  PHARMACIST: 'Pharmacist',
};

type Step = 'edit' | 'sign';

export function DoctorEncounterPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { session } = useAuth();

  const [encounter, setEncounter] = useState<EncounterDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [diagnosisCodes, setDiagnosisCodes] = useState<Icd11Code[]>([]);
  const [diagnosis, setDiagnosis] = useState('');
  const [lines, setLines] = useState<DraftLine[]>(() => [emptyLine()]);
  const [advice, setAdvice] = useState('');
  const [carePlan, setCarePlan] = useState('');
  const [conflicts, setConflicts] = useState<AllergyConflict[]>([]);
  const rxOptions = usePrescriptionOptions();
  const [step, setStep] = useState<Step>('edit');
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notifiable, setNotifiable] = useState<NotifiableAlert[] | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    api
      .getDoctorEncounter(id)
      .then((res) => {
        if (!cancelled) setEncounter(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Failed to load patient');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  function handleContinueToSign(e: FormEvent): void {
    e.preventDefault();
    if (diagnosisCodes.length === 0) {
      setError('Choose at least one ICD-11 diagnosis');
      return;
    }
    const problem = lines.map((l, i) => [i, isBlankLine(l) ? null : lineProblem(l)] as const).find(([, p]) => p);
    if (problem) {
      setError(`Medicine ${problem[0] + 1}: ${problem[1]}`);
      return;
    }
    const unexplained = conflicts.find((c) => !lines[c.index]?.allergyOverrideReason.trim());
    if (unexplained) {
      setError(`Medicine ${unexplained.index + 1} clashes with a recorded allergy (${unexplained.allergySubstance}): change it or give your reason`);
      return;
    }
    setError(null);
    setStep('sign');
  }

  async function handleSign(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!id) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.submitConsultation(id, {
        diagnosisCodes: diagnosisCodes.map((c) => c.code),
        diagnosis,
        prescriptionItems: lines.filter((l) => !isBlankLine(l)).map(toPrescriptionLine),
        prescriptionAdvice: advice.trim(),
        carePlan: carePlan.trim() || undefined,
        pin,
      });
      if (res.notifiable && res.notifiable.length > 0) setNotifiable(res.notifiable);
      else navigate('/doctor/queue', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to submit consultation');
      setPin('');
      // An allergy clash found at signing (e.g. an allergy recorded meanwhile): back to the form to see it.
      if (err instanceof ApiError && err.status === 409) setStep('edit');
    } finally {
      setSubmitting(false);
    }
  }

  if (notifiable) return <NotifiableNotice alerts={notifiable} onDone={() => navigate('/doctor/queue', { replace: true })} />;
  if (loading) return <SkeletonList rows={3} label="Loading the patient" />;
  if (error && !encounter)
    return (
      <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
        {error}
      </p>
    );
  if (!encounter) return null;

  return (
    <div>
      <p className="mb-3 text-sm">
        <Link to="/doctor/queue" className="inline-flex items-center gap-1.5 font-medium text-ink-500 hover:text-navy-900">
          <ArrowLeft size={16} aria-hidden /> Back to my queue
        </Link>
      </p>
      <div className="relative mb-6 flex flex-wrap items-center gap-4 overflow-hidden rounded-2xl bg-gradient-to-br from-navy-700 via-navy-900 to-navy-950 p-5 text-white shadow-raised ring-1 ring-gold-500/40 sm:p-6">
        <span aria-hidden className="absolute inset-x-0 top-0 h-1 bg-foil" />
        <Avatar name={encounter.patientName} size="lg" className="ring-2 ring-gold-400/60" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-gold-300">Now seeing</p>
          <h1 className="truncate font-display text-2xl font-bold tracking-tight">{encounter.patientName}</h1>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm text-slate-300">
            {encounter.patientCode}
            <span className="inline-flex items-center gap-1.5">
              <Phone size={13} aria-hidden className="text-gold-400" /> {encounter.phoneNumber}
            </span>
          </p>
        </div>
        <StatusBadge status={encounter.status} />
      </div>

    <Allergies encounterId={encounter.encounterId} initial={encounter.allergies ?? []} hiddenElsewhere={encounter.allergiesHiddenElsewhere ?? false} />

    <ProblemList encounterId={encounter.encounterId} initial={encounter.problems ?? []} hiddenElsewhere={encounter.problemsHiddenElsewhere ?? false} />

    <FamilyHistory encounterId={encounter.encounterId} initial={encounter.familyHistory ?? null} />

    <VitalSignsCard encounterId={encounter.encounterId} editable={step === 'edit'} />

    <HieVisitPanel encounterId={encounter.encounterId} mode="doctor" />

    <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="order-2 lg:order-1">
        <Medications items={encounter.medications ?? []} />
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-ink-700">
          <FileText size={16} aria-hidden className="text-gold-700" /> Visit history
        </h2>
        {encounter.history.length === 0 && !encounter.hasHiddenHistoryElsewhere && (
          <div className="rounded-2xl border border-slate-200/80 bg-white shadow-card">
            <EmptyState icon={FileText} title="No prior visits on record." />
          </div>
        )}
        <ol className="space-y-3 border-l-2 border-gold-500/30 pl-5">
          {encounter.history.map((h) => (
            <li key={h.encounterId} className="relative">
              <span aria-hidden className="absolute -left-[29px] top-4 h-3.5 w-3.5 rounded-full bg-white ring-2 ring-gold-500" />
              <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card">
              <p className="flex items-center gap-1.5 text-xs font-medium text-ink-500">
                <Building2 size={13} aria-hidden />
                {new Date(h.visitedAt).toLocaleDateString()} · {h.clinicName}
                {!h.isOwnClinic && ' (shared)'}
              </p>
              {h.diagnosisCodes && h.diagnosisCodes.length > 0 && (
                <ul className="mt-2 space-y-0.5 text-sm text-ink-700">
                  {h.diagnosisCodes.map((c) => (
                    <li key={c.code} className="flex items-start gap-2">
                      <Stethoscope size={15} aria-hidden className="mt-0.5 flex-none text-teal-700" />
                      <span>
                        <span className="font-mono font-semibold text-teal-800">{c.code}</span> {c.title}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {h.diagnosis && (
                <p className="mt-2 flex items-start gap-2 text-sm text-ink-700">
                  <Stethoscope size={15} aria-hidden className="mt-0.5 flex-none text-teal-700" />
                  <span>
                    <span className="font-semibold text-navy-900">{h.diagnosisCodes?.length ? 'Notes:' : 'Diagnosis:'}</span> {h.diagnosis}
                  </span>
                </p>
              )}
              {h.prescription && (
                <p className="mt-1.5 flex items-start gap-2 text-sm text-ink-700">
                  <Pill size={15} aria-hidden className="mt-0.5 flex-none text-gold-700" />
                  <span>
                    <span className="font-semibold text-navy-900">Prescription:</span> {h.prescription}
                  </span>
                </p>
              )}
              {h.labResults && h.labResults.length > 0 && (
                <div className="mt-2 rounded-xl bg-cream-50 px-3 py-1 ring-1 ring-slate-200">
                  <p className="pt-1.5 text-xs font-semibold uppercase tracking-wider text-ink-500">Lab results</p>
                  <ul className="divide-y divide-slate-100 text-sm">
                    {h.labResults.map((r, i) => (
                      <LabResultLine key={i} testName={r.testName} value={r.value} unit={r.unit} flag={r.flag} comment={r.comment} />
                    ))}
                  </ul>
                </div>
              )}
              {h.doctorName && <p className="mt-1.5 text-xs text-ink-500">Seen by {h.doctorName}</p>}
              </div>
            </li>
          ))}
        </ol>
        {encounter.hasHiddenHistoryElsewhere && (
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-cream-200/60 px-3.5 py-3 text-sm text-ink-500">
            <Lock size={15} aria-hidden className="mt-0.5 flex-none" />
            This patient has not authorised sharing of records from other clinics. The front desk can request them with a code
            from the patient.
          </p>
        )}
        <div className="mt-6">
          <PatientFiles patientId={encounter.patientId} />
        </div>
      </div>

      <div className="order-1 lg:order-2">
      <LabOrdersForVisit orders={encounter.labOrders ?? []} />
      {step === 'edit' && (
        <div className="mb-6">
          <RequestLabTests encounterId={encounter.encounterId} onSent={() => navigate('/doctor/queue', { replace: true })} />
        </div>
      )}
      <ServiceOrdersEditor encounterId={encounter.encounterId} initial={encounter.serviceOrders ?? []} editable={step === 'edit'} />
      <div className="h-fit rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card sm:p-7">
        <ol className="mb-5 flex items-center gap-2 text-sm" aria-label="Progress">
          <li className={`flex items-center gap-2 ${step === 'edit' ? 'font-semibold text-navy-900' : 'text-ink-500'}`} aria-current={step === 'edit' ? 'step' : undefined}>
            <span className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${step === 'edit' ? 'bg-foil text-navy-900' : 'bg-emerald-500 text-white'}`}>1</span>
            Write notes
          </li>
          <span aria-hidden className="h-0.5 flex-1 rounded bg-slate-200" />
          <li className={`flex items-center gap-2 ${step === 'sign' ? 'font-semibold text-navy-900' : 'text-ink-500'}`} aria-current={step === 'sign' ? 'step' : undefined}>
            <span className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${step === 'sign' ? 'bg-foil text-navy-900' : 'bg-white text-ink-400 ring-1 ring-slate-300'}`}>2</span>
            Sign
          </li>
        </ol>
        {step === 'edit' ? (
          <>
            <h2 className="mb-5 flex items-center gap-2.5 font-display text-xl font-semibold text-navy-900">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gold-tint text-gold-700">
                <NotebookPen size={18} aria-hidden />
              </span>
              Today&apos;s consultation
            </h2>
            <form onSubmit={handleContinueToSign} className="space-y-5">
              <div>
                <label className={field.label} htmlFor="icd11-search">
                  Diagnosis (ICD-11)
                </label>
                <Icd11Picker
                  value={diagnosisCodes}
                  onChange={(c) => {
                    setDiagnosisCodes(c);
                    if (c.length) setError(null);
                  }}
                />
              </div>
              <div>
                <label className={field.label} htmlFor="diagnosis">
                  Clinical notes (optional)
                </label>
                <textarea
                  id="diagnosis"
                  value={diagnosis}
                  onChange={(e) => setDiagnosis(e.target.value)}
                  placeholder="Findings, history, anything the code doesn't say"
                  className={textarea}
                />
              </div>
              <div>
                <span className={field.label}>Prescription</span>
                <PrescriptionEditor encounterId={encounter.encounterId} lines={lines} onChange={setLines} conflicts={conflicts} onConflicts={setConflicts} />
              </div>
              <div>
                <label className={field.label} htmlFor="advice">
                  Advice for the patient (optional)
                </label>
                <textarea
                  id="advice"
                  value={advice}
                  maxLength={1000}
                  onChange={(e) => setAdvice(e.target.value)}
                  placeholder="e.g. Drink plenty of fluids; come back if the fever continues after 3 days (sent by SMS, so no diagnosis here)"
                  className={`${field.input} min-h-20 resize-y py-3`}
                />
              </div>
              <div>
                <label className={field.label} htmlFor="carePlan">
                  Plan / follow-up (optional)
                </label>
                <textarea
                  id="carePlan"
                  value={carePlan}
                  maxLength={1000}
                  onChange={(e) => setCarePlan(e.target.value)}
                  placeholder="e.g. Review in 2 weeks with home BP readings; refer to nutrition if weight keeps rising"
                  className={`${field.input} min-h-20 resize-y py-3`}
                />
              </div>
              {error && step === 'edit' && (
                <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                  {error}
                </p>
              )}
              <button type="submit" className={`${btn.gold} w-full`}>
                Continue to sign
              </button>
            </form>
          </>
        ) : (
          <>
            <h2 className="mb-1 flex items-center gap-2.5 font-display text-xl font-semibold text-navy-900">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gold-tint text-gold-700">
                <ShieldCheck size={18} aria-hidden />
              </span>
              Confirm and sign
            </h2>
            <p className="mb-5 text-sm text-ink-500">
              {session?.staffName} · {ROLE_LABEL[session?.role ?? ''] ?? session?.role}
            </p>
            <form onSubmit={(e) => void handleSign(e)} className="space-y-4">
              <div className="space-y-3 rounded-2xl bg-cream-100 p-4 text-sm">
                <ul className="space-y-1 text-ink-700">
                  {diagnosisCodes.map((c) => (
                    <li key={c.code} className="flex items-start gap-2">
                      <Stethoscope size={15} aria-hidden className="mt-0.5 flex-none text-teal-700" />
                      <span>
                        <span className="font-mono font-semibold text-teal-800">{c.code}</span> {c.title}
                      </span>
                    </li>
                  ))}
                </ul>
                {diagnosis.trim() && <p className="whitespace-pre-wrap pl-6 text-ink-700">{diagnosis}</p>}
                <ul className="space-y-1.5 text-ink-700">
                  {lines.every(isBlankLine) && <li className="pl-6">No medicine prescribed.</li>}
                  {lines.map((l, i) => isBlankLine(l) ? null : (
                    <li key={l.key} className="flex items-start gap-2">
                      <Pill size={15} aria-hidden className="mt-0.5 flex-none text-gold-700" />
                      <span>
                        {describeLine(l, rxOptions)}
                        {conflicts.some((c) => c.index === i) && (
                          <span className="mt-0.5 block text-xs font-semibold text-red-700">
                            Allergy override: {l.allergyOverrideReason.trim()}
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                  {advice.trim() && <li className="whitespace-pre-wrap pl-6">{advice.trim()}</li>}
                </ul>
                {carePlan.trim() && (
                  <p className="whitespace-pre-wrap">
                    <span className="font-semibold text-navy-900">Plan / follow-up: </span>
                    {carePlan.trim()}
                  </p>
                )}
                <p className="border-t border-slate-200 pt-3 font-medium text-navy-900">I confirm this prescription is accurate and complete.</p>
              </div>
              <div>
                <label className={field.label} htmlFor="sign-pin">
                  Re-enter your PIN to sign
                </label>
                <input
                  id="sign-pin"
                  type="password"
                  inputMode="numeric"
                  required
                  maxLength={6}
                  autoFocus
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder="PIN"
                  className={`${field.input} max-w-xs text-center font-mono text-lg tracking-[0.4em]`}
                />
              </div>
              {error && (
                <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                  {error}
                </p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setStep('edit');
                    setError(null);
                  }}
                  disabled={submitting}
                  className={`${btn.secondary} flex-1`}
                >
                  Back
                </button>
                <button
                  type="submit"
                  disabled={submitting || !pin}
                  className={`${btn.gold} flex-1`}
                >
                  {submitting ? 'Signing…' : 'Confirm & Sign'}
                </button>
              </div>
              <p className="text-xs text-ink-500">
                This doesn&apos;t check the patient out — front desk takes payment and checks the patient out.
              </p>
            </form>
          </>
        )}
      </div>
      </div>
    </div>
    </div>
  );
}

/** Shown after signing when a diagnosis is a notifiable (IDSR) disease. */
function NotifiableNotice({ alerts, onDone }: { alerts: NotifiableAlert[]; onDone: () => void }) {
  const immediate = alerts.filter((a) => a.reporting === 'IMMEDIATE');
  return (
    <div role="alert" className="mx-auto max-w-xl rounded-2xl border border-red-200 bg-white p-6 shadow-card">
      <h1 className="mb-3 flex items-center gap-2.5 font-display text-xl font-semibold text-navy-900">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-red-50 text-red-700">
          <AlertTriangle size={18} aria-hidden />
        </span>
        Signed. Notifiable disease
      </h1>
      <ul className="mb-4 space-y-1.5 text-sm">
        {alerts.map((a) => (
          <li key={a.diseaseId} className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-semibold text-navy-900">{a.name}</span>
            <span className="font-mono text-teal-800">{a.icd11Code}</span>
            <span className={a.reporting === 'IMMEDIATE' ? 'font-semibold text-red-700' : 'text-ink-500'}>
              {a.reporting === 'IMMEDIATE' ? 'report within 24 hours' : 'counted in the weekly report'}
            </span>
            {a.note && <span className="basis-full text-xs text-ink-500">{a.note}</span>}
            {a.ihr && <span className="basis-full text-xs font-semibold text-red-800">{IHR_TEXT[a.ihr]}</span>}
          </li>
        ))}
      </ul>
      {immediate.length > 0 ? (
        <p className="mb-5 text-sm text-ink-700">
          Report it now to the Sub-County Disease Surveillance Coordinator (SCDSC) by the fastest means (e.g. a phone call) and fill in
          the case-based reporting form MOH 502. Don&apos;t wait for lab confirmation. Then mark it as reported under{' '}
          <Link to="/surveillance" className="font-semibold text-navy-900 underline">
            Disease surveillance
          </Link>
          . The clinic&apos;s admins and doctors have been sent an SMS reminder (it names neither the patient nor the disease).
        </p>
      ) : (
        <p className="mb-5 text-sm text-ink-700">It will appear in this week&apos;s summary under Disease surveillance.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Link to="/surveillance" className={btn.secondary}>
          Open Disease surveillance
        </Link>
        <button type="button" className={btn.gold} onClick={onDone}>
          Back to my queue
        </button>
      </div>
    </div>
  );
}
