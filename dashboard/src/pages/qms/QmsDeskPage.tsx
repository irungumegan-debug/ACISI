import { FormEvent, useEffect, useState } from 'react';
import { BellRing, CornerDownRight, LogOut, Megaphone, MessageSquareHeart, PhoneOff, RotateCcw, Send, UserX } from 'lucide-react';
import { qmsApi, QmsDeskStatus, QmsDeskView, QmsRoomInsight, QmsServicePoint } from '../../lib/api';
import { Badge, btn, Card, field, PageHeader, SkeletonList } from '../../components/ui';
import { agoText, DESK_STATUS_LABEL, errorText, minutesText, Notice, usePolling } from './qmsShared';
import { AspectScorecard, Findings, RatingBars, StrengthsAndFixes, Trend } from './qmsInsight';

/**
 * "My desk": where a staff member (front desk, nurse, doctor, lab, cashier)
 * says which line they serve, calls the next patient (the patient's phone
 * gets an SMS and their live page changes) and says what happens next.
 */
export function QmsDeskPage() {
  const { data, error, reload } = usePolling(qmsApi.desk, 5000);
  const [points, setPoints] = useState<QmsServicePoint[] | null>(null);
  const [editingDesk, setEditingDesk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);

  useEffect(() => {
    qmsApi
      .servicePoints()
      .then((r) => setPoints(r.servicePoints.filter((p) => p.isActive)))
      .catch(() => setPoints([]));
  }, []);

  async function run(action: () => Promise<string | null>): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      const text = await action();
      if (text) setMessage({ tone: 'ok', text });
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
      reload();
    }
  }

  if (!data || points === null) {
    return (
      <>
        <PageHeader title="My desk" />
        {error ? <Notice tone="error">{error}</Notice> : <SkeletonList rows={3} />}
      </>
    );
  }

  if (points.length === 0) {
    return (
      <>
        <PageHeader title="My desk" />
        <Notice tone="warn">No service points yet. The clinic admin sets them up under Queue setup.</Notice>
      </>
    );
  }

  if (!data.desk || editingDesk) {
    return (
      <>
        <PageHeader title="My desk" subtitle="Choose the line you serve. Patients see your desk name when you call them." />
        <DeskForm
          points={points}
          current={data.desk}
          onCancel={data.desk ? () => setEditingDesk(false) : undefined}
          onSaved={() => {
            setEditingDesk(false);
            reload();
          }}
        />
      </>
    );
  }

  const desk = data.desk;
  const pointName = points.find((p) => p.id === desk.servicePointId)?.name ?? data.line?.name ?? 'your line';

  return (
    <>
      <PageHeader
        title="My desk"
        subtitle={
          <span>
            Serving <strong className="text-navy-900">{pointName}</strong> at <strong className="text-navy-900">{desk.label}</strong>
          </span>
        }
        actions={
          <>
            <StatusSwitch
              status={desk.status}
              disabled={busy}
              onChange={(status) => run(async () => {
                await qmsApi.setDesk({ servicePointId: desk.servicePointId, label: desk.label, status });
                return status === 'AVAILABLE' ? 'You are serving again.' : `Marked ${DESK_STATUS_LABEL[status].toLowerCase()}. Patients in your line see that nobody is serving right now.`;
              })}
            />
            <button type="button" className={btn.secondary} onClick={() => setEditingDesk(true)}>
              Change desk
            </button>
          </>
        }
      />

      {error && <div className="mb-4"><Notice tone="error">{error}</Notice></div>}
      {message && <div className="mb-4"><Notice tone={message.tone}>{message.text}</Notice></div>}
      {data.line && !data.line.isActive && (
        <div className="mb-4">
          <Notice tone="warn">This line has been switched off. Choose another with Change desk.</Notice>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {data.current ? (
          <CurrentTicket current={data.current} points={points} ownPointId={desk.servicePointId} busy={busy} run={run} />
        ) : (
          <Card>
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <p className="text-sm text-ink-500">
                {waitingText(data.line?.waiting ?? [], pointName)}
              </p>
              <button
                type="button"
                disabled={busy || desk.status !== 'AVAILABLE' || !data.line?.waiting.length}
                onClick={() =>
                  run(async () => {
                    const r = await qmsApi.callNext();
                    if (!r.called) return 'Nobody at the clinic to call. A patient on the way from home whose turn it is got an SMS: they have 10 minutes to arrive.';
                    return r.called.hasPhone
                      ? `Called ticket ${r.called.number}. The patient got an SMS.`
                      : `Called ticket ${r.called.number}. No phone on this ticket: call the number out.`;
                  })
                }
                className="inline-flex min-h-16 items-center justify-center gap-3 rounded-full bg-navy-900 px-10 text-lg font-semibold text-white shadow-md transition hover:bg-navy-700 disabled:opacity-40"
              >
                <Megaphone size={22} aria-hidden />
                Call next patient
              </button>
              {desk.status !== 'AVAILABLE' && <p className="text-sm text-amber-800">You are marked {DESK_STATUS_LABEL[desk.status].toLowerCase()}. Switch to Serving to call.</p>}
            </div>
          </Card>
        )}

        <Card title={`Waiting in ${pointName}`} bodyClassName="p-0">
          {data.line?.waiting.length ? (
            <ol className="divide-y divide-slate-100">
              {data.line.waiting.map((t, i) => (
                <li key={t.id} className="flex items-center justify-between gap-3 px-5 py-3">
                  <span className="flex items-center gap-3">
                    <span className="w-6 text-right text-xs text-ink-500">{i + 1}.</span>
                    <span className="font-display text-lg font-bold text-navy-900">{t.number}</span>
                    {t.priority && <Badge tone="danger">Priority</Badge>}
                    {t.forMe && <Badge tone="blue">Back to you</Badge>}
                    {t.onTheWay && <Badge tone="neutral">On the way from home</Badge>}
                    {!t.hasPhone && <PhoneOff size={15} aria-label="No phone" className="text-ink-500" />}
                  </span>
                  <span className="text-sm text-ink-500">{minutesText(t.waitedMinutes)}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="px-5 py-6 text-sm text-ink-500">Nobody waiting.</p>
          )}
        </Card>
      </div>
      <RoomInsightCard servicePointId={desk.servicePointId} />
    </>
  );
}

/** "Your room this week": how patients rated this room over the last 7 days. About the room, never one person. */
function RoomInsightCard({ servicePointId }: { servicePointId: string }) {
  const [insight, setInsight] = useState<QmsRoomInsight | null | undefined>(undefined);
  useEffect(() => {
    setInsight(undefined);
    qmsApi
      .roomInsight(servicePointId)
      .then((r) => setInsight(r.insight))
      .catch(() => setInsight(null));
  }, [servicePointId]);
  if (!insight) return null;
  return (
    <div className="mt-5">
      <Card title={`${insight.name}: what patients said this week`} icon={MessageSquareHeart}>
        {insight.answers === 0 ? (
          <p className="text-sm text-ink-500">No feedback for this room in the last 7 days yet.</p>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
              <p>
                <span className="font-display text-4xl font-bold text-navy-900">{insight.avgRating}</span>
                <span className="ml-1 text-sm text-ink-500">/ 5 from {insight.answers} patients</span>
              </p>
              <Trend now={insight.avgRating} before={insight.previousAvgRating} />
              <p className="text-sm text-ink-500">
                Average wait {minutesText(insight.avgWaitMinutes)} · time with staff {minutesText(insight.avgServiceMinutes)}
              </p>
            </div>
            <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <RatingBars distribution={insight.distribution} />
              <AspectScorecard aspects={insight.aspects} answers={insight.answers} />
            </div>
            <StrengthsAndFixes strengths={insight.strengths} toImprove={insight.toImprove} />
            <Findings items={insight.findings} />
            <p className="text-xs text-ink-500">
              The whole room&apos;s feedback over the last 7 days ({insight.from} to {insight.to}), not about one person. Comments stay with the clinic admin.
            </p>
          </div>
        )}
      </Card>
    </div>
  );
}

function StatusSwitch({ status, disabled, onChange }: { status: QmsDeskStatus; disabled: boolean; onChange: (s: QmsDeskStatus) => void }) {
  return (
    <div role="radiogroup" aria-label="Desk status" className="inline-flex rounded-full border border-slate-300 bg-white p-1">
      {(Object.keys(DESK_STATUS_LABEL) as QmsDeskStatus[]).map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={status === s}
          disabled={disabled}
          onClick={() => status !== s && onChange(s)}
          className={`min-h-9 rounded-full px-4 text-sm font-semibold transition ${
            status === s ? (s === 'AVAILABLE' ? 'bg-emerald-600 text-white' : 'bg-amber-500 text-white') : 'text-ink-700 hover:bg-slate-100'
          }`}
        >
          {DESK_STATUS_LABEL[s]}
        </button>
      ))}
    </div>
  );
}

function DeskForm({ points, current, onSaved, onCancel }: { points: QmsServicePoint[]; current: QmsDeskView['desk']; onSaved: () => void; onCancel?: () => void }) {
  const [servicePointId, setServicePointId] = useState(current?.servicePointId && points.some((p) => p.id === current.servicePointId) ? current.servicePointId : points[0]!.id);
  const [label, setLabel] = useState(current?.label ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await qmsApi.setDesk({ servicePointId, label: label.trim(), status: 'AVAILABLE' });
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="max-w-xl">
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <div>
          <label htmlFor="qms-point" className={field.label}>
            Line I serve
          </label>
          <select id="qms-point" className={field.input} value={servicePointId} onChange={(e) => setServicePointId(e.target.value)}>
            {points.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="qms-label" className={field.label}>
            Desk or room name (patients see this)
          </label>
          <input id="qms-label" className={field.input} required maxLength={30} placeholder="e.g. Room 2, Counter 1, Triage" value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={btn.primary} disabled={saving || !label.trim()}>
            {saving ? 'Saving…' : 'Start serving'}
          </button>
          {onCancel && (
            <button type="button" className={btn.secondary} onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </Card>
  );
}

function CurrentTicket({
  current,
  points,
  ownPointId,
  busy,
  run,
}: {
  current: NonNullable<QmsDeskView['current']>;
  points: QmsServicePoint[];
  ownPointId: string;
  busy: boolean;
  run: (action: () => Promise<string | null>) => Promise<void>;
}) {
  const others = points.filter((p) => p.id !== ownPointId);
  const [sendTo, setSendTo] = useState(others[0]?.id ?? '');
  const [returnToMe, setReturnToMe] = useState(false);
  const [showSend, setShowSend] = useState(false);

  const moved = (r: { status: 'DONE' | 'MOVED'; servicePointName?: string; peopleAhead?: number }, number: string) =>
    r.status === 'DONE'
      ? `Ticket ${number} finished. The patient gets a short feedback SMS.`
      : `Ticket ${number} is now waiting at ${r.servicePointName}${r.peopleAhead ? ` (${r.peopleAhead} ahead)` : ' (next in line)'}.`;

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-gold-700">Now serving</p>
          <p className="font-display text-6xl font-bold leading-none text-navy-900">{current.number}</p>
          <p className="mt-2 text-sm text-ink-500">
            Called {agoText(current.calledMinutesAgo)}
            {current.hasPhone ? ` · ${current.callSmsCount} SMS sent` : ' · no phone: call the number out'}
          </p>
          {current.priority && <Badge tone="danger" className="mt-2">Priority</Badge>}
        </div>
        <div className="flex flex-col gap-2">
          <button type="button" disabled={busy} className={btn.secondary} onClick={() => run(async () => {
            const r = await qmsApi.ticketAction(current.id, 'recall');
            return r.smsSent ? `Called ${current.number} again by SMS.` : `Call ${current.number} out again (no more SMS for this call).`;
          })}>
            <BellRing size={16} aria-hidden /> Call again
          </button>
        </div>
      </div>

      <div className="mt-6 grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          disabled={busy}
          className="inline-flex min-h-14 items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-5 text-base font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50 sm:col-span-2"
          onClick={() => run(async () => moved(await qmsApi.finish(current.id, { action: 'NEXT' }), current.number))}
        >
          <CornerDownRight size={20} aria-hidden />
          {current.nextStep ? `Done: send to ${current.nextStep}` : 'Done: finish visit'}
        </button>
        <button type="button" disabled={busy || !others.length} className={btn.secondary} onClick={() => setShowSend((v) => !v)} aria-expanded={showSend}>
          <Send size={16} aria-hidden /> Send somewhere else
        </button>
        {current.nextStep && (
          <button type="button" disabled={busy} className={btn.secondary} onClick={() => run(async () => moved(await qmsApi.finish(current.id, { action: 'END' }), current.number))}>
            <LogOut size={16} aria-hidden /> Finish visit here
          </button>
        )}
      </div>

      {showSend && (
        <div className="mt-3 rounded-xl bg-cream-100 p-4 ring-1 ring-slate-200">
          <label htmlFor="qms-send" className={field.label}>
            Send to
          </label>
          <select id="qms-send" className={field.input} value={sendTo} onChange={(e) => setSendTo(e.target.value)}>
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <label className="mt-3 flex items-start gap-3 text-sm text-ink-700">
            <input type="checkbox" className="mt-0.5 h-5 w-5 accent-navy-900" checked={returnToMe} onChange={(e) => setReturnToMe(e.target.checked)} />
            <span>Come back to me afterwards (e.g. with lab results). They go to the front of my line.</span>
          </label>
          <button
            type="button"
            disabled={busy || !sendTo}
            className={`${btn.primary} mt-3`}
            onClick={() => run(async () => moved(await qmsApi.finish(current.id, { action: 'SEND', sendToServicePointId: sendTo, returnToMe }), current.number))}
          >
            Send
          </button>
        </div>
      )}

      <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
        <button type="button" disabled={busy} className={btn.ghost} onClick={() => run(async () => {
          await qmsApi.ticketAction(current.id, 'put-back');
          return `Ticket ${current.number} is back in the line, in their old place.`;
        })}>
          <RotateCcw size={15} aria-hidden /> Not ready: put back in line
        </button>
        <button type="button" disabled={busy} className={btn.ghost} onClick={() => {
          if (!confirm(`Mark ticket ${current.number} as not here? The front desk can bring them back if they turn up.`)) return;
          void run(async () => {
            await qmsApi.ticketAction(current.id, 'no-show');
            return `Ticket ${current.number} marked not here.`;
          });
        }}>
          <UserX size={15} aria-hidden /> Not here (no-show)
        </button>
      </div>
    </Card>
  );
}

/** "3 waiting in Doctor, 2 more on the way from home." */
function waitingText(waiting: { onTheWay: boolean }[], pointName: string): string {
  const away = waiting.filter((t) => t.onTheWay).length;
  const here = waiting.length - away;
  const fromHome = away ? ` ${away} more on the way from home (called once they arrive).` : '';
  return here ? `${here} waiting in ${pointName}.${fromHome}` : `Nobody is waiting in ${pointName} right now.${fromHome}`;
}
