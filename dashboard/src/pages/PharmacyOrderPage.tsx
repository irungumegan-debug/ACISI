import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CircleCheckBig } from 'lucide-react';
import { api, ApiError, PharmacyOrderDetail } from '../lib/api';
import { Avatar, btn, Card, SkeletonList, StatusBadge } from '../components/ui';
import { DrugList, formatDateTime } from '../components/Pharmacy';

/** One prescription for the pharmacy: who, which doctor, when, each medicine; mark dispensed or partly dispensed. */
export function PharmacyOrderPage() {
  const { id = '' } = useParams();
  const [order, setOrder] = useState<PharmacyOrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [partly, setPartly] = useState(false);
  const [notGiven, setNotGiven] = useState<Set<string>>(new Set());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    api
      .openPharmacyOrder(id)
      .then(setOrder)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open this prescription.'));
  }, [id]);

  async function complete(outcome: 'DISPENSED' | 'PARTLY_DISPENSED'): Promise<void> {
    if (!order) return;
    if (outcome === 'DISPENSED' && !window.confirm('Mark every medicine as given?')) return;
    setBusy(true);
    setActionError(null);
    try {
      setOrder(
        await api.completePharmacyOrder(order.id, outcome === 'DISPENSED' ? { outcome } : { outcome, notGivenItemIds: [...notGiven], note: note.trim() }),
      );
      setPartly(false);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  }

  function toggle(itemId: string): void {
    const next = new Set(notGiven);
    if (next.has(itemId)) next.delete(itemId);
    else next.add(itemId);
    setNotGiven(next);
  }

  if (error)
    return (
      <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
        {error}
      </p>
    );
  if (!order) return <SkeletonList rows={3} label="Loading the prescription" />;

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <p className="text-sm">
        <Link to="/pharmacy/queue" className="inline-flex items-center gap-1.5 font-medium text-ink-500 hover:text-navy-900">
          <ArrowLeft size={16} aria-hidden /> Back to pharmacy queue
        </Link>
      </p>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3.5">
          <Avatar name={order.patientName} size="lg" />
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-bold tracking-tight text-navy-900">{order.patientName}</h1>
            <p className="text-sm text-ink-500">
              ACISI ID {order.patientCode} · {order.doctorName ?? 'Doctor not recorded'} · {formatDateTime(order.prescribedAt)}
            </p>
            {order.prescriptionRef && <p className="font-mono text-xs text-ink-500">{order.prescriptionRef}</p>}
          </div>
        </div>
        <StatusBadge status={order.status} />
      </div>

      <Card title="Prescription">
        <DrugList drugs={order.drugs} notGiven={partly ? notGiven : undefined} />
      </Card>

      {order.status === 'SENT' ? (
        <Card title="Dispense">
          {!partly ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btn.primary} disabled={busy} onClick={() => void complete('DISPENSED')}>
                Mark as dispensed
              </button>
              <button type="button" className={btn.secondary} disabled={busy} onClick={() => setPartly(true)}>
                Partly dispensed
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <fieldset>
                <legend className="mb-2 text-sm font-medium text-navy-900">Tick the medicines that were NOT given</legend>
                <ul className="space-y-1.5">
                  {order.drugs.map((d) => (
                    <li key={d.id}>
                      <label className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={notGiven.has(d.id)} onChange={() => toggle(d.id)} className="h-4 w-4" />
                        {d.drugName}
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
              <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium text-navy-900">Note (shown to the patient)</span>
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={500}
                  rows={3}
                  placeholder="e.g. Amoxicillin out of stock: please buy it at another pharmacy"
                  className="rounded-xl border border-slate-300 px-3 py-2"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btn.primary} disabled={busy || notGiven.size === 0 || !note.trim()} onClick={() => void complete('PARTLY_DISPENSED')}>
                  Save as partly dispensed
                </button>
                <button type="button" className={btn.ghost} disabled={busy} onClick={() => setPartly(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          {actionError && (
            <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {actionError}
            </p>
          )}
        </Card>
      ) : (
        <Card>
          <p className="flex items-center gap-2 text-sm text-ink-700">
            <CircleCheckBig size={16} aria-hidden className="text-emerald-600" />
            {order.status === 'DISPENSED' ? 'Dispensed' : 'Partly dispensed'} by {order.dispensedByName} on {order.dispensedAt ? formatDateTime(order.dispensedAt) : ''}.
          </p>
          {order.note && <p className="mt-2 text-sm text-ink-700">Note: {order.note}</p>}
        </Card>
      )}
    </div>
  );
}
