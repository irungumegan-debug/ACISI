import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Clock, Pill } from 'lucide-react';
import { api, ApiError, PharmacyQueueItem, subscribeToQueue } from '../lib/api';
import { Avatar, EmptyState, PageHeader, SkeletonList, StatusBadge } from '../components/ui';
import { VerifyPrescription } from '../components/Pharmacy';

function waited(since: string, now: number): string {
  const mins = Math.max(0, Math.round((now - new Date(since).getTime()) / 60_000));
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
}

function Row({ item, now }: { item: PharmacyQueueItem; now: number }) {
  return (
    <li>
      <Link
        to={`/pharmacy/orders/${item.orderId}`}
        className="relative flex items-center gap-4 overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card transition before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-emerald-500 hover:shadow-raised"
      >
        <Avatar name={item.patientName} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-display font-semibold text-navy-900">{item.patientName}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[13px] text-ink-500">
            <span>{item.patientCode}</span>
            {item.doctorName && <span>{item.doctorName}</span>}
            <span className="inline-flex items-center gap-1">
              <Clock size={13} aria-hidden /> {item.status === 'SENT' ? `${waited(item.sentAt, now)} ago` : `done ${waited(item.dispensedAt ?? item.sentAt, now)} ago`}
            </span>
          </p>
          <p className="mt-1.5 text-sm text-ink-700">{item.drugNames.join(', ')}</p>
        </div>
        <StatusBadge status={item.status} />
        <ChevronRight size={18} aria-hidden className="flex-none text-ink-400" />
      </Link>
    </li>
  );
}

/** The clinic's pharmacy queue: prescriptions front desk sent, oldest first. Live, like the lab queue. */
export function PharmacyQueuePage() {
  const [data, setData] = useState<{ waiting: PharmacyQueueItem[]; done: PharmacyQueueItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .getPharmacyQueue()
        .then((r) => {
          if (!cancelled) setData(r);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof ApiError ? err.message : 'Could not load the pharmacy queue.');
        });
    void load();
    const unsubscribe = subscribeToQueue(() => void load());
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  return (
    <div className="space-y-6">
      <PageHeader title="Pharmacy queue" subtitle="Prescriptions front desk has sent. Open one to dispense it." />
      {error && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {data === null && !error && <SkeletonList rows={3} label="Loading the pharmacy queue" />}
      {data && data.waiting.length === 0 && (
        <div className="rounded-2xl border border-slate-200/80 bg-white shadow-card">
          <EmptyState icon={Pill} title="No prescriptions waiting right now." />
        </div>
      )}
      {data && data.waiting.length > 0 && (
        <ol className="space-y-3">
          {data.waiting.map((item) => (
            <Row key={item.orderId} item={item} now={now} />
          ))}
        </ol>
      )}
      {data && data.done.length > 0 && (
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-ink-500">Done in the last 24 hours</h2>
          <ol className="space-y-3">
            {data.done.map((item) => (
              <Row key={item.orderId} item={item} now={now} />
            ))}
          </ol>
        </section>
      )}
      <VerifyPrescription />
    </div>
  );
}
