import { useEffect, useState } from 'react';
import { BarChart3, MessageSquareText, Star } from 'lucide-react';
import { qmsApi, QmsFeedbackItem, QmsReport, QmsServicePoint, QmsWeeklySummary } from '../../lib/api';
import { btn, Card, field, PageHeader, SkeletonList, StatCard } from '../../components/ui';
import { addDays, errorText, kenyaToday, minutesText, Notice } from './qmsShared';

type Tab = 'week' | 'report' | 'feedback';

/** Admin: weekly summary, queue report with plain-language findings, and every feedback answer. */
export function QmsReportsPage() {
  const [tab, setTab] = useState<Tab>('week');
  return (
    <>
      <PageHeader title="Queue reports" subtitle="Waiting times and patient feedback, worked out by fixed rules from your own queue." />
      <div role="tablist" className="mb-5 inline-flex rounded-full border border-slate-300 bg-white p-1 print:hidden">
        {(
          [
            ['week', 'Weekly summary'],
            ['report', 'Report by dates'],
            ['feedback', 'Feedback'],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`min-h-9 rounded-full px-4 text-sm font-semibold ${tab === key ? 'bg-navy-900 text-white' : 'text-ink-700 hover:bg-slate-100'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'week' && <WeeklyTab />}
      {tab === 'report' && <ReportTab />}
      {tab === 'feedback' && <FeedbackTab />}
    </>
  );
}

function mondayOf(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((dow + 6) % 7));
}

function WeeklyTab() {
  const thisMonday = mondayOf(kenyaToday());
  const [week, setWeek] = useState(addDays(thisMonday, -7));
  const [data, setData] = useState<QmsWeeklySummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setError(null);
    qmsApi.weeklySummary(week).then(setData).catch((err) => setError(errorText(err)));
  }, [week]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn.secondary} onClick={() => setWeek(addDays(week, -7))}>
          ← Earlier week
        </button>
        <button type="button" className={btn.secondary} disabled={week >= thisMonday} onClick={() => setWeek(addDays(week, 7))}>
          Later week →
        </button>
        {week === thisMonday && <span className="text-sm text-ink-500">This week so far.</span>}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {!data ? (
        !error && <SkeletonList rows={3} />
      ) : (
        <>
          <Card title="Summary" icon={MessageSquareText}>
            <p className="text-[15px] leading-relaxed text-ink-700">{data.text}</p>
            <p className="mt-3 text-xs text-ink-500">Clinic admins also get this by SMS every Monday morning.</p>
          </Card>
          <ReportView report={data.report} previousAvgRating={data.previousAvgRating} />
        </>
      )}
    </div>
  );
}

function ReportTab() {
  const today = kenyaToday();
  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const [data, setData] = useState<QmsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function load(): void {
    setLoading(true);
    setError(null);
    qmsApi
      .report(from, to)
      .then(setData)
      .catch((err) => setError(errorText(err)))
      .finally(() => setLoading(false));
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, []);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <div>
          <label htmlFor="qms-from" className={field.label}>From</label>
          <input id="qms-from" type="date" className={field.input} value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label htmlFor="qms-to" className={field.label}>To</label>
          <input id="qms-to" type="date" className={field.input} value={to} max={today} onChange={(e) => setTo(e.target.value)} />
        </div>
        <button type="button" className={btn.primary} onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Show'}
        </button>
        {data && (
          <button type="button" className={btn.secondary} onClick={() => window.print()}>
            Print
          </button>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {data ? <ReportView report={data} /> : !error && <SkeletonList rows={3} />}
    </div>
  );
}

function ReportView({ report, previousAvgRating }: { report: QmsReport; previousAvgRating?: number | null }) {
  const maxHour = Math.max(1, ...report.byHour.map((h) => h.tickets));
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Tickets" value={report.tickets} icon={BarChart3} tone="gold" hint={`${report.finished} finished, ${report.noShows} not here, ${report.cancelled} cancelled`} />
        <StatCard
          label="Average rating"
          value={report.avgRating ?? '-'}
          icon={Star}
          tone="success"
          hint={previousAvgRating != null ? `Week before: ${previousAvgRating}` : 'Out of 5'}
        />
        <StatCard label="Feedback" value={report.feedbackCount} icon={MessageSquareText} tone="info" hint={report.feedbackRate !== null ? `${report.feedbackRate}% of finished visits` : undefined} />
        <StatCard label="Busiest" value={report.busiest ? report.busiest.weekday : '-'} icon={BarChart3} tone="blue" hint={report.busiest ? `${report.busiest.hour} (${report.busiest.tickets} tickets)` : undefined} />
      </div>

      {report.topReasons.length > 0 && (
        <Card title="What patients said could be better">
          <ul className="space-y-1 text-sm text-ink-700">
            {report.topReasons.map((r) => (
              <li key={r.tag}>
                <strong className="text-navy-900">{r.label}</strong>: {r.count}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {report.points.map((p) => (
        <Card key={p.servicePointId} title={p.name}>
          <dl className="grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Served" value={p.served} />
            <Stat label="Not here" value={p.noShows} />
            <Stat label="Average wait" value={minutesText(p.avgWaitMinutes)} />
            <Stat label="Median wait" value={minutesText(p.medianWaitMinutes)} />
            <Stat label="Time with staff" value={minutesText(p.avgServiceMinutes)} />
            <Stat label="Rating" value={p.avgRating !== null ? `${p.avgRating} (${p.ratings})` : '-'} />
          </dl>
          {p.waitBands.some((b) => b.answers > 0) && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="mb-1 text-left text-xs font-semibold uppercase tracking-wider text-ink-500">Rating by how long they waited</caption>
                <thead>
                  <tr className="text-ink-500">
                    <th className="py-1 pr-4 font-medium">Waited</th>
                    <th className="py-1 pr-4 font-medium">Answers</th>
                    <th className="py-1 font-medium">Average rating</th>
                  </tr>
                </thead>
                <tbody>
                  {p.waitBands.map((b) => (
                    <tr key={b.label} className="border-t border-slate-100">
                      <td className="py-1 pr-4">{b.label}</td>
                      <td className="py-1 pr-4">{b.answers}</td>
                      <td className="py-1">{b.avgRating ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {p.findings.length > 0 && (
            <ul className="mt-4 list-disc space-y-1 rounded-xl bg-cream-100 py-3 pl-8 pr-4 text-sm text-ink-700">
              {p.findings.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          )}
        </Card>
      ))}

      {report.byHour.length > 0 && (
        <Card title="Tickets by hour">
          <ul className="space-y-1.5">
            {report.byHour.map((h) => (
              <li key={h.hour} className="flex items-center gap-3 text-sm">
                <span className="w-24 flex-none text-ink-500">{h.hour}</span>
                <span className="h-3 rounded-full bg-navy-700" style={{ width: `${(h.tickets / maxHour) * 70}%` }} aria-hidden />
                <span className="text-navy-900">{h.tickets}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className="font-semibold text-navy-900">{value}</dd>
    </div>
  );
}

function FeedbackTab() {
  const [points, setPoints] = useState<QmsServicePoint[]>([]);
  const [pointId, setPointId] = useState('');
  const [rows, setRows] = useState<QmsFeedbackItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    qmsApi.servicePoints().then((r) => setPoints(r.servicePoints)).catch(() => undefined);
  }, []);
  useEffect(() => {
    setRows(null);
    qmsApi
      .feedback(pointId || undefined)
      .then((r) => setRows(r.feedback))
      .catch((err) => setError(errorText(err)));
  }, [pointId]);

  return (
    <div className="space-y-4">
      <div className="max-w-xs">
        <label htmlFor="qms-fb-point" className={field.label}>Patients who went through</label>
        <select id="qms-fb-point" className={field.input} value={pointId} onChange={(e) => setPointId(e.target.value)}>
          <option value="">Any service point</option>
          {points.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {!rows ? (
        !error && <SkeletonList rows={4} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-ink-500">No feedback yet.</p>
      ) : (
        <Card bodyClassName="p-0">
          <ul className="divide-y divide-slate-100">
            {rows.map((f) => (
              <li key={f.id} className="px-5 py-4">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className={`font-semibold ${f.rating <= 2 ? 'text-red-700' : f.rating >= 4 ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {'★'.repeat(f.rating)}
                    <span className="text-slate-300">{'★'.repeat(5 - f.rating)}</span>
                  </span>
                  <span className="text-navy-900">Ticket {f.ticket}</span>
                  <span className="text-ink-500">{f.day}</span>
                  <span className="text-ink-500">{f.servicePoints.join(' → ')}</span>
                </p>
                {f.tags.length > 0 && <p className="mt-1 text-sm text-ink-700">Could be better: {f.tags.join(', ')}</p>}
                {f.comment && <p className="mt-1 rounded-lg bg-cream-100 px-3 py-2 text-sm text-ink-700">“{f.comment}”</p>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
