import { FormEvent, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { AlertTriangle, House, MapPinCheck, PhoneOff, Plus, Ticket, Undo2, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { qmsApi, QmsBoard, QmsCreatedTicket } from '../../lib/api';
import { Badge, btn, Card, field, PageHeader, SkeletonList } from '../../components/ui';
import { agoText, DESK_STATUS_LABEL, errorText, minutesText, Notice, usePolling } from './qmsShared';

const CLOSED_LABEL = { DONE: 'Finished', NO_SHOW: 'Not here', CANCELLED: 'Cancelled' } as const;
// Patients checking in from home are listed under each line as "On the way" until they scan the poster or Arrived is pressed.

/**
 * "Queue board" for the front desk: issue tickets, see every line and desk
 * at a glance, bring back a no-show, cancel, move a whole line.
 */
export function QmsBoardPage() {
  const { session } = useAuth();
  const { data, error, reload } = usePolling(qmsApi.board, 5000);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(action: () => Promise<string>): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ tone: 'ok', text: await action() });
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
      reload();
    }
  }

  const canSeeAlerts = ['ADMIN', 'RECEPTIONIST', 'CLINICIAN'].includes(session?.role ?? '');
  const waitingTotal = data?.lines.reduce((n, l) => n + l.waiting.length, 0) ?? 0;

  return (
    <>
      <PageHeader
        title="Queue board"
        subtitle={data ? `${data.issuedToday} tickets today · ${waitingTotal} waiting now` : 'Today'}
      />
      {error && <div className="mb-4"><Notice tone="error">{error}</Notice></div>}
      {canSeeAlerts && data && data.openAlerts > 0 && (
        <div role="alert" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <p className="flex items-center gap-2 font-semibold">
            <AlertTriangle size={18} aria-hidden />
            {data.openAlerts} queue {data.openAlerts === 1 ? 'alert needs' : 'alerts need'} attention.
          </p>
          <NavLink to="/qms/alerts" className="rounded-full bg-navy-900 px-4 py-1.5 text-sm font-semibold text-white hover:bg-navy-800">
            Open alerts
          </NavLink>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="space-y-5">
          <NewTicketCard lines={data?.lines ?? []} onCreated={reload} />
          {message && <Notice tone={message.tone}>{message.text}</Notice>}
          {data && data.lines.length > 1 && <MoveLineCard lines={data.lines} busy={busy} act={act} />}
        </div>

        <div className="space-y-5">
          {!data ? (
            <SkeletonList rows={4} />
          ) : data.lines.length === 0 ? (
            <Notice tone="warn">No service points yet. The clinic admin adds them under Queue setup.</Notice>
          ) : (
            data.lines.map((line) => (
              <Card
                key={line.id}
                title={
                  <span className="flex items-center gap-2">
                    {line.name}
                    <Badge tone={line.waiting.length ? 'gold' : 'neutral'}>{line.waiting.length} waiting</Badge>
                    {line.onTheWay.length > 0 && <Badge tone="blue">{line.onTheWay.length} on the way</Badge>}
                  </span>
                }
                bodyClassName="p-0"
              >
                <div className="flex flex-wrap gap-2 border-b border-slate-100 px-5 py-3 text-sm">
                  {line.desks.length ? (
                    line.desks.map((d, i) => (
                      <Badge key={i} tone={d.status === 'AVAILABLE' ? 'success' : 'warning'}>
                        {d.label}: {d.staffName} ({DESK_STATUS_LABEL[d.status].toLowerCase()})
                      </Badge>
                    ))
                  ) : (
                    <span className="text-amber-800">Nobody is serving this line today.</span>
                  )}
                </div>
                <ul className="divide-y divide-slate-100">
                  {line.called.map((t) => (
                    <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 bg-emerald-50/60 px-5 py-2.5">
                      <span className="flex items-center gap-3">
                        <span className="font-display text-lg font-bold text-navy-900">{t.number}</span>
                        <Badge tone="success">Called to {t.calledTo ?? 'desk'}</Badge>
                        <span className="text-xs text-ink-500">{agoText(t.calledMinutesAgo)}{t.calledBy ? ` by ${t.calledBy}` : ''}</span>
                      </span>
                    </li>
                  ))}
                  {line.waiting.map((t) => (
                    <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-lg font-bold text-navy-900">{t.number}</span>
                        {t.priority && <Badge tone="danger">Priority</Badge>}
                        {t.returnTo && <Badge tone="blue">Back to {t.returnTo}</Badge>}
                        {!t.hasPhone && <PhoneOff size={15} aria-label="No phone" className="text-ink-500" />}
                        <span className="text-xs text-ink-500">waiting {minutesText(t.waitedMinutes)}</span>
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        className={btn.ghost}
                        onClick={() => {
                          if (!confirm(`Cancel ticket ${t.number}? Use this when the patient has left.`)) return;
                          void act(async () => {
                            await qmsApi.ticketAction(t.id, 'cancel');
                            return `Ticket ${t.number} cancelled.`;
                          });
                        }}
                      >
                        <X size={14} aria-hidden /> Cancel
                      </button>
                    </li>
                  ))}
                  {line.onTheWay.map((t) => (
                    <li key={t.id} className={`flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 ${t.graceMinutesLeft !== null ? 'bg-amber-50' : 'bg-sky-50/50'}`}>
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-lg font-bold text-navy-900/70">{t.number}</span>
                        <Badge tone="blue">
                          <House size={12} aria-hidden /> On the way
                        </Badge>
                        {t.graceMinutesLeft !== null ? (
                          <Badge tone="warning">Their turn: {t.graceMinutesLeft} min left to arrive</Badge>
                        ) : (
                          <span className="text-xs text-ink-500">
                            {t.travelMinutes ? `${t.travelMinutes} min away, ` : ''}
                            {t.leaveNowSent ? 'told to leave now' : 'not told to leave yet'}
                          </span>
                        )}
                      </span>
                      <span className="flex gap-1">
                        <button
                          type="button"
                          disabled={busy}
                          className={btn.secondary}
                          onClick={() =>
                            void act(async () => {
                              await qmsApi.ticketAction(t.id, 'arrived');
                              return `Ticket ${t.number} is here: in line in their place.`;
                            })
                          }
                        >
                          <MapPinCheck size={14} aria-hidden /> Arrived
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          className={btn.ghost}
                          onClick={() => {
                            if (!confirm(`Cancel ticket ${t.number}?`)) return;
                            void act(async () => {
                              await qmsApi.ticketAction(t.id, 'cancel');
                              return `Ticket ${t.number} cancelled.`;
                            });
                          }}
                        >
                          <X size={14} aria-hidden /> Cancel
                        </button>
                      </span>
                    </li>
                  ))}
                  {!line.called.length && !line.waiting.length && !line.onTheWay.length && <li className="px-5 py-3 text-sm text-ink-500">Empty.</li>}
                </ul>
              </Card>
            ))
          )}

          {data && data.closedToday.length > 0 && (
            <Card title="Recently closed today" bodyClassName="p-0">
              <ul className="divide-y divide-slate-100">
                {data.closedToday.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5">
                    <span className="flex items-center gap-3">
                      <span className="font-display font-bold text-navy-900">{t.number}</span>
                      <Badge tone={t.status === 'DONE' ? 'success' : t.status === 'NO_SHOW' ? 'warning' : 'neutral'}>{CLOSED_LABEL[t.status]}</Badge>
                      <span className="text-xs text-ink-500">{agoText(t.closedMinutesAgo)}</span>
                    </span>
                    {t.status === 'NO_SHOW' && (
                      <button
                        type="button"
                        disabled={busy}
                        className={btn.ghost}
                        onClick={() =>
                          act(async () => {
                            await qmsApi.ticketAction(t.id, 'bring-back');
                            return `Ticket ${t.number} is back in line, after the next 2 patients.`;
                          })
                        }
                      >
                        <Undo2 size={14} aria-hidden /> Patient is here: bring back
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function NewTicketCard({ lines, onCreated }: { lines: QmsBoard['lines']; onCreated: () => void }) {
  const [phone, setPhone] = useState('');
  const [priority, setPriority] = useState(false);
  const [servicePointId, setServicePointId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<QmsCreatedTicket | null>(null);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const t = await qmsApi.createTicket({ phone: phone.trim() || null, priority, servicePointId: servicePointId || undefined });
      setCreated(t);
      setPhone('');
      setPriority(false);
      setServicePointId('');
      onCreated();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card title="New ticket" icon={Ticket}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <div>
          <label htmlFor="qms-phone" className={field.label}>
            Patient's phone (optional)
          </label>
          <input id="qms-phone" className={field.input} inputMode="tel" autoComplete="off" placeholder="07XX XXX XXX" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <p className="mt-1 text-xs text-ink-500">They get their number by SMS and a text when it's their turn. Deleted at the end of the day.</p>
        </div>
        {lines.length > 1 && (
          <div>
            <label htmlFor="qms-start" className={field.label}>
              Start at
            </label>
            <select id="qms-start" className={field.input} value={servicePointId} onChange={(e) => setServicePointId(e.target.value)}>
              <option value="">{lines[0]!.name} (first step)</option>
              {lines.slice(1).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <label className="flex items-start gap-3 text-sm text-ink-700">
          <input type="checkbox" className="mt-0.5 h-5 w-5 accent-navy-900" checked={priority} onChange={(e) => setPriority(e.target.checked)} />
          <span>Priority (emergency, very sick, elderly, pregnant, disabled): goes to the front.</span>
        </label>
        {error && <Notice tone="error">{error}</Notice>}
        <button type="submit" className={`${btn.primary} w-full`} disabled={saving || lines.length === 0}>
          <Plus size={16} aria-hidden /> {saving ? 'Issuing…' : 'Issue ticket'}
        </button>
      </form>
      {created && (
        <div className="mt-5 rounded-2xl bg-navy-900 p-5 text-center text-white" role="status">
          <p className="text-xs uppercase tracking-[0.14em] text-gold-300">Ticket</p>
          <p className="font-display text-6xl font-bold leading-none">{created.label}</p>
          <p className="mt-2 text-sm text-slate-200">
            {created.servicePointName} · {created.peopleAhead === 0 ? 'next in line' : `${created.peopleAhead} ahead`}
          </p>
          <p className="mt-2 text-sm text-slate-200">
            {created.smsSent ? 'SMS sent to the patient.' : 'No SMS sent. Tell the patient their number, or let them photograph this.'}
          </p>
          <p className="mt-1 break-all text-xs text-gold-300">acisi.co.ke/q/{created.publicCode}</p>
        </div>
      )}
    </Card>
  );
}

function MoveLineCard({ lines, busy, act }: { lines: QmsBoard['lines']; busy: boolean; act: (a: () => Promise<string>) => Promise<void> }) {
  const [from, setFrom] = useState(lines[0]!.id);
  const [to, setTo] = useState(lines[1]!.id);
  const fromLine = lines.find((l) => l.id === from);
  return (
    <Card title="Move a whole line">
      <p className="mb-3 text-sm text-ink-500">When a room closes: everyone waiting moves to another line, in the same order, and gets an SMS.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        <select aria-label="From" className={field.input} value={from} onChange={(e) => setFrom(e.target.value)}>
          {lines.map((l) => (
            <option key={l.id} value={l.id}>
              From {l.name} ({l.waiting.length})
            </option>
          ))}
        </select>
        <select aria-label="To" className={field.input} value={to} onChange={(e) => setTo(e.target.value)}>
          {lines.map((l) => (
            <option key={l.id} value={l.id}>
              To {l.name}
            </option>
          ))}
        </select>
      </div>
      <button
        type="button"
        className={`${btn.secondary} mt-3`}
        disabled={busy || from === to || !fromLine?.waiting.length}
        onClick={() => {
          if (!confirm(`Move all ${fromLine?.waiting.length} waiting patients?`)) return;
          void act(async () => `${(await qmsApi.moveLine(from, to)).moved} moved.`);
        }}
      >
        Move them
      </button>
    </Card>
  );
}
