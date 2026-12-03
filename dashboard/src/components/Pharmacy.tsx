import { FormEvent, useEffect, useState } from 'react';
import { Download, Pill, Search, Send } from 'lucide-react';
import { api, ApiError, CheckoutPharmacyView, PrescriptionDrug, VerifiedPrescription } from '../lib/api';
import { btn, Card, StatusBadge } from './ui';

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Each medicine with dose, frequency and duration, as the pharmacy reads it. */
export function DrugList({ drugs, notGiven }: { drugs: PrescriptionDrug[]; notGiven?: Set<string> }) {
  return (
    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
      {drugs.map((d) => (
        <li key={d.id} className="p-3 text-sm">
          <p className="font-semibold text-navy-900">
            {d.drugName}
            {(notGiven?.has(d.id) || d.dispenseStatus === 'NOT_DISPENSED') && <span className="ml-2 text-xs font-normal text-red-700">Not given</span>}
          </p>
          <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-0.5 text-ink-700 sm:grid-cols-4">
            <div>
              <dt className="inline text-ink-500">Dose: </dt>
              <dd className="inline">
                {d.dose}
                {d.route !== 'Oral' ? ` (${d.route})` : ''}
              </dd>
            </div>
            <div>
              <dt className="inline text-ink-500">Frequency: </dt>
              <dd className="inline">{d.frequency}</dd>
            </div>
            <div>
              <dt className="inline text-ink-500">Duration: </dt>
              <dd className="inline">{d.duration ?? 'as directed'}</dd>
            </div>
            {d.quantity && (
              <div>
                <dt className="inline text-ink-500">Quantity: </dt>
                <dd className="inline">{d.quantity}</dd>
              </div>
            )}
          </dl>
          {d.instructions && <p className="mt-1 text-xs text-ink-500">{d.instructions}</p>}
        </li>
      ))}
    </ul>
  );
}

/**
 * Checkout: "Send to pharmacy" for a clinic with a pharmacy, then the
 * prescription's status. Renders nothing for a clinic without one (checkout
 * stays as it was), or a visit with no prescribed medicines.
 */
export function SendToPharmacy({ encounterId, canSend, onChange }: { encounterId: string; canSend: boolean; onChange?: (v: CheckoutPharmacyView) => void }) {
  const [view, setView] = useState<CheckoutPharmacyView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getCheckoutPharmacy(encounterId)
      .then((v) => {
        setView(v);
        onChange?.(v);
      })
      .catch(() => setView(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [encounterId]);

  async function send(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const v = await api.sendToPharmacy(encounterId);
      setView(v);
      onChange?.(v);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (!view || !view.pharmacyEnabled || !view.hasPrescription) return null;
  const o = view.order;
  return (
    <Card title="Pharmacy" icon={Pill} className="print:hidden" actions={o ? <StatusBadge status={o.status} /> : undefined}>
      {!o ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-ink-700">Send the doctor&apos;s prescription to the clinic pharmacy&apos;s queue. The patient sees its status in their ACISI records.</p>
          <button type="button" className={btn.primary} disabled={busy || !canSend} onClick={() => void send()}>
            <Send size={16} aria-hidden /> {busy ? 'Sending…' : 'Send to pharmacy'}
          </button>
        </div>
      ) : (
        <div className="space-y-1 text-sm text-ink-700">
          <p>
            Sent by {o.sentByName}, {formatDateTime(o.sentAt)}.
          </p>
          {o.dispensedAt && (
            <p>
              {o.status === 'DISPENSED' ? 'Dispensed' : 'Partly dispensed'} by {o.dispensedByName}, {formatDateTime(o.dispensedAt)}.
            </p>
          )}
          {o.note && <p>Pharmacy note: {o.note}</p>}
        </div>
      )}
      {!canSend && !o && <p className="mt-2 text-xs text-ink-500">Can be sent once the doctor has finished with this patient.</p>}
      {error && (
        <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
          {error}
        </p>
      )}
    </Card>
  );
}

/** Front desk / pharmacy: check a prescription reference this clinic issued (e.g. read out by an outside pharmacy). */
export function VerifyPrescription() {
  const [ref, setRef] = useState('');
  const [result, setResult] = useState<VerifiedPrescription | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!ref.trim()) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.verifyPrescription(ref.trim()));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not check. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Verify a prescription" icon={Search} className="print:hidden">
      <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-navy-900">Prescription reference</span>
          <input
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            placeholder="RX-XXXX-XXXX"
            className="min-h-11 w-52 rounded-xl border border-slate-300 px-3 font-mono uppercase"
            maxLength={20}
          />
        </label>
        <button type="submit" className={btn.secondary} disabled={busy}>
          {busy ? 'Checking…' : 'Check'}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
          {error}
        </p>
      )}
      {result && (
        <div className="mt-4 space-y-3">
          <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
            Valid: issued by {result.clinicName} on {formatDateTime(result.prescribedAt)}
            {result.doctorName ? ` by ${result.doctorName}` : ''} for {result.patientName} ({result.patientCode}).
          </p>
          {result.pharmacy && (
            <p className="flex items-center gap-2 text-sm text-ink-700">
              Clinic pharmacy: <StatusBadge status={result.pharmacy.status} />
              {result.pharmacy.note ? ` ${result.pharmacy.note}` : ''}
            </p>
          )}
          <DrugList drugs={result.drugs} />
        </div>
      )}
    </Card>
  );
}

export function PrescriptionPdfLink({ encounterId }: { encounterId: string }) {
  return (
    <a className={btn.secondary} href={api.prescriptionPdfUrl(encounterId)} download>
      <Download size={16} aria-hidden /> Prescription (PDF)
    </a>
  );
}

/** Settings (admin): does the clinic have its own pharmacy? */
export function PharmacySettingSection() {
  const [setting, setSetting] = useState<{ enabled: boolean; pharmacistCount: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getPharmacySetting()
      .then(setSetting)
      .catch(() => setError('Could not load the pharmacy setting.'));
  }, []);

  async function toggle(): Promise<void> {
    if (!setting) return;
    if (setting.enabled && !window.confirm('Turn the pharmacy off? Front desk will no longer see "Send to pharmacy". Prescriptions already sent stay in the pharmacy queue.')) return;
    setBusy(true);
    setError(null);
    try {
      setSetting(await api.setPharmacyEnabled(!setting.enabled));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (!setting) return error ? <p className="text-sm text-red-700">{error}</p> : null;
  return (
    <div className="space-y-3 text-sm text-ink-700">
      <div className="flex flex-wrap items-center gap-3">
        <StatusBadge status={setting.enabled ? 'DONE' : 'NONE'} label={setting.enabled ? 'On' : 'Off'} />
        <button type="button" className={btn.secondary} disabled={busy} onClick={() => void toggle()}>
          {setting.enabled ? 'Turn pharmacy off' : 'Turn pharmacy on'}
        </button>
      </div>
      {setting.enabled && (
        <p>
          {setting.pharmacistCount === 0
            ? 'No pharmacist accounts yet. Pharmacists sign up with your clinic’s invite code and choose “Pharmacist”, like lab technicians.'
            : `${setting.pharmacistCount} pharmacist account${setting.pharmacistCount === 1 ? '' : 's'}.`}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
