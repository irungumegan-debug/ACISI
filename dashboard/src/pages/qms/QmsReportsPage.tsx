import { useEffect, useState } from 'react';
import { BarChart3, BellRing, CheckCircle2, HeartHandshake, Lightbulb, MessageSquareText, Send, Star } from 'lucide-react';
import { qmsApi, QmsAnalysisSettings, QmsFeedbackItem, QmsReport, QmsServicePoint, QmsSummaryEvery, QmsWeeklySummary } from '../../lib/api';
import { btn, Card, field, PageHeader, SkeletonList, StatCard } from '../../components/ui';
import { addDays, errorText, kenyaToday, minutesText, Notice } from './qmsShared';
import { AspectScorecard, BandTable, Findings, RatingBars, StrengthsAndFixes, Trend } from './qmsInsight';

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
      {tab !== 'feedback' && <AnalysisSchedule />}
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
        <SendAnalysis from={week} to={addDays(week, 6) > kenyaToday() ? kenyaToday() : addDays(week, 6)} />
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {!data ? (
        !error && <SkeletonList rows={3} />
      ) : (
        <>
          <Card title="Summary" icon={MessageSquareText}>
            <p className="text-[15px] leading-relaxed text-ink-700">{data.text}</p>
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
        {data && <SendAnalysis from={data.from} to={data.to} />}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {data ? <ReportView report={data} /> : !error && <SkeletonList rows={3} />}
    </div>
  );
}

/** "Send me this analysis": the dates on screen, by SMS (and email) to the admin who asks. */
function SendAnalysis({ from, to }: { from: string; to: string }) {
  const [state, setState] = useState<{ sending: boolean; message: string | null; error: string | null }>({ sending: false, message: null, error: null });
  useEffect(() => setState({ sending: false, message: null, error: null }), [from, to]);

  async function send(): Promise<void> {
    setState({ sending: true, message: null, error: null });
    try {
      const r = await qmsApi.sendAnalysis(from, to);
      const where = [r.sms ? 'by SMS to your phone' : null, r.email ? 'the full analysis to your email' : null].filter(Boolean).join(', and ');
      setState({ sending: false, error: null, message: `Sent ${where}.${!r.hasEmail ? ' (No email copy: there is no work email on your account, or email is not set up.)' : ''}` });
    } catch (err) {
      setState({ sending: false, message: null, error: errorText(err) });
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <button type="button" className={btn.secondary} onClick={() => void send()} disabled={state.sending}>
        <Send className="h-4 w-4" aria-hidden />
        {state.sending ? 'Sending…' : 'Send me this analysis'}
      </button>
      {state.message && (
        <span className="text-sm text-emerald-800" role="status">
          {state.message}
        </span>
      )}
      {state.error && (
        <span className="text-sm text-red-700" role="alert">
          {state.error}
        </span>
      )}
    </div>
  );
}

/** How often admins get the analysis automatically. */
function AnalysisSchedule() {
  const [settings, setSettings] = useState<QmsAnalysisSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    qmsApi.analysisSettings().then(setSettings).catch((err) => setError(errorText(err)));
  }, []);

  async function change(every: QmsSummaryEvery): Promise<void> {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      setSettings(await qmsApi.saveAnalysisSettings(every));
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  if (!settings) return error ? <div className="mb-5"><Notice tone="error">{error}</Notice></div> : null;
  return (
    <div className="mb-5 print:hidden">
      <Card title="Analysis by SMS" icon={BellRing}>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="qms-every" className={field.label}>
              Send the analysis to clinic admins
            </label>
            <select id="qms-every" className={field.input} value={settings.every} disabled={saving} onChange={(e) => void change(e.target.value as QmsSummaryEvery)}>
              {settings.options.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          {saved && (
            <span className="pb-3 text-sm text-emerald-800" role="status">
              Saved.
            </span>
          )}
        </div>
        <p className="mt-3 text-sm text-ink-500">
          {settings.every === 'OFF'
            ? 'Nothing is sent automatically. Use "Send me this analysis" whenever you want it.'
            : `Goes from 7:00 am to the clinic's ${settings.admins} admin${settings.admins === 1 ? '' : 's'} by SMS${settings.adminsWithEmail ? `, with the full analysis by email to ${settings.adminsWithEmail} who have a work email` : ''}. Skipped when the queue had no patients.`}{' '}
          Patients' comments are never sent; read them under Feedback.
        </p>
        {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
      </Card>
    </div>
  );
}

const GOT_HELP_LABEL = { YES: 'Got the help they came for', PARTLY: 'Partly got the help', NO: 'Did not get the help' } as const;

function ReportView({ report }: { report: QmsReport; previousAvgRating?: number | null }) {
  const maxHour = Math.max(1, ...report.byHour.map((h) => h.tickets));
  const help = report.gotHelp;
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard label="Patients" value={report.tickets} icon={BarChart3} tone="gold" hint={`${report.finished} finished, ${report.noShows} not here, ${report.cancelled} cancelled${report.remote ? `; ${report.remote.joined} checked in from home (${report.remote.arrived} arrived, ${report.remote.notArrived} did not come in time)` : ''}`} />
        <StatCard
          label="Visit rating"
          value={report.avgRating ?? '-'}
          icon={Star}
          tone="success"
          hint={report.previousAvgRating != null ? `Period before: ${report.previousAvgRating}` : 'Out of 5, whole visit'}
        />
        <StatCard
          label="Would recommend"
          value={report.nps ? report.nps.score : '-'}
          icon={HeartHandshake}
          tone="blue"
          hint={report.nps ? `${report.nps.promoters} keen, ${report.nps.detractors} unhappy of ${report.nps.answers}${report.previousNps !== null ? ` · before: ${report.previousNps}` : ''}` : 'Score from -100 to 100'}
        />
        <StatCard
          label="Got the help they came for"
          value={help ? `${Math.round((help.yes / help.answers) * 100)}%` : '-'}
          icon={CheckCircle2}
          tone="info"
          hint={help ? `${help.partly} partly, ${help.no} no, of ${help.answers}` : undefined}
        />
        <StatCard label="Feedback" value={report.feedbackCount} icon={MessageSquareText} tone="warning" hint={report.feedbackRate !== null ? `${report.feedbackRate}% of finished visits` : undefined} />
      </div>

      {(report.priorities.length > 0 || report.keepDoing.length > 0 || report.findings.length > 0) && (
        <Card title="What the feedback says" icon={Lightbulb}>
          <div className="space-y-4">
            <Findings items={report.findings} />
            <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-500">Work on first</p>
                {report.priorities.length ? (
                  <ol className="space-y-3">
                    {report.priorities.map((p, i) => (
                      <li key={`${p.servicePointId}-${p.label}`} className="flex gap-3 text-sm">
                        <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-amber-100 text-xs font-bold text-amber-900">{i + 1}</span>
                        <span>
                          <strong className="text-navy-900">
                            {p.room}: {p.label.toLowerCase()}
                          </strong>{' '}
                          <span className="text-ink-500">
                            ({p.count} patients, {p.share}%{p.ratingWith != null && p.ratingWithout != null ? `; rated ${p.ratingWith} vs ${p.ratingWithout}` : ''})
                          </span>
                          <span className="block text-ink-700">{p.suggestion}</span>
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-sm text-ink-500">No complaint comes up often enough yet.</p>
                )}
              </div>
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-500">Keep doing</p>
                {report.keepDoing.length ? (
                  <ul className="space-y-1.5 text-sm">
                    {report.keepDoing.map((k) => (
                      <li key={`${k.room}-${k.label}`}>
                        <strong className="text-navy-900">
                          {k.room}: {k.label.toLowerCase()}
                        </strong>{' '}
                        <span className="text-ink-500">
                          ({k.count} patients, {k.share}%)
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-ink-500">Nothing stands out yet.</p>
                )}
              </div>
            </div>
            <p className="text-xs text-ink-500">
              Worked out by fixed rules. A topic is named once at least 5 patients and 15% of a room&apos;s answers mention it; ranked by how often it comes up and how much it lowers the rating.
            </p>
          </div>
        </Card>
      )}

      <Card title="Rooms at a glance" bodyClassName="p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-ink-500">
              <tr>
                <th className="px-5 py-2 font-medium">Room</th>
                <th className="px-3 py-2 text-right font-medium">Rating</th>
                <th className="px-3 py-2 text-right font-medium">Answers</th>
                <th className="px-3 py-2 text-right font-medium">Rated 1-2</th>
                <th className="px-3 py-2 text-right font-medium">Avg wait</th>
                <th className="px-3 py-2 text-right font-medium">With staff</th>
                <th className="px-3 py-2 font-medium">Most praised</th>
                <th className="px-5 py-2 font-medium">Most complaints</th>
              </tr>
            </thead>
            <tbody>
              {report.points.map((p) => {
                const praised = [...p.aspects].sort((a, b) => b.praised - a.praised)[0];
                const complained = [...p.aspects].sort((a, b) => b.complained - a.complained)[0];
                return (
                  <tr key={p.servicePointId} className="border-t border-slate-100">
                    <td className="px-5 py-2 font-semibold text-navy-900">
                      <a href={`#room-${p.servicePointId}`} className="hover:underline">
                        {p.name}
                      </a>
                    </td>
                    <td className="px-3 py-2 text-right">{p.avgRating ?? '-'}</td>
                    <td className="px-3 py-2 text-right">{p.answers}</td>
                    <td className={`px-3 py-2 text-right ${p.lowShare >= 20 ? 'font-semibold text-red-700' : ''}`}>{p.answers ? `${p.lowShare}%` : '-'}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">{minutesText(p.avgWaitMinutes)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">{minutesText(p.avgServiceMinutes)}</td>
                    <td className="px-3 py-2 text-emerald-800">{praised && praised.praised ? `${praised.label} (${praised.praised})` : '-'}</td>
                    <td className="px-5 py-2 text-red-800">{complained && complained.complained ? `${complained.label} (${complained.complained})` : '-'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {report.points.map((p) => (
        <Card key={p.servicePointId} title={<span id={`room-${p.servicePointId}`}>{p.name}</span>}>
          <div className="space-y-5">
            <dl className="grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
              <Stat label="Served" value={p.served} />
              <Stat label="Not here" value={p.noShows} />
              <Stat label="Average wait" value={minutesText(p.avgWaitMinutes)} />
              <Stat label="Median wait" value={minutesText(p.medianWaitMinutes)} />
              <Stat label="Time with staff" value={minutesText(p.avgServiceMinutes)} />
              <div>
                <dt className="text-xs text-ink-500">Rating ({p.answers} answers)</dt>
                <dd className="font-semibold text-navy-900">{p.avgRating ?? '-'}</dd>
                <dd>
                  <Trend now={p.avgRating} before={p.previousAvgRating} />
                </dd>
              </div>
            </dl>
            {p.answers > 0 && (
              <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                <RatingBars distribution={p.distribution} />
                <AspectScorecard aspects={p.aspects} answers={p.answers} />
              </div>
            )}
            <StrengthsAndFixes strengths={p.strengths} toImprove={p.toImprove} />
            <div className="grid gap-6 md:grid-cols-2">
              <BandTable caption="Rating by how long they waited" head="Waited" bands={p.waitBands} />
              <BandTable caption="Rating by time with staff" head="With staff" bands={p.serviceBands} />
            </div>
            <Findings items={p.findings} />
          </div>
        </Card>
      ))}

      {report.byHour.length > 0 && (
        <Card title="Patients by hour">
          {report.busiest && (
            <p className="mb-3 text-sm text-ink-500">
              Busiest: {report.busiest.weekday} {report.busiest.hour} ({report.busiest.tickets} patients).
            </p>
          )}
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
        <label htmlFor="qms-fb-point" className={field.label}>Room</label>
        <select id="qms-fb-point" className={field.input} value={pointId} onChange={(e) => setPointId(e.target.value)}>
          <option value="">All rooms</option>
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
                {(f.gotHelp || f.recommend !== null) && (
                  <p className="mt-1 text-sm text-ink-500">
                    {f.gotHelp && GOT_HELP_LABEL[f.gotHelp]}
                    {f.gotHelp && f.recommend !== null && ' · '}
                    {f.recommend !== null && `Would recommend: ${f.recommend}/10`}
                  </p>
                )}
                {f.rooms.length > 0 && (
                  <ul className="mt-2 space-y-1 text-sm">
                    {f.rooms.map((r) => (
                      <li key={r.name} className="flex flex-wrap gap-x-2">
                        <span className="w-28 flex-none font-semibold text-navy-900">{r.name}</span>
                        <span className={r.rating <= 2 ? 'text-red-700' : r.rating >= 4 ? 'text-emerald-700' : 'text-amber-700'}>{'★'.repeat(r.rating)}</span>
                        {r.praise.length > 0 && <span className="text-emerald-800">+ {r.praise.join(', ')}</span>}
                        {r.issues.length > 0 && <span className="text-red-800">− {r.issues.join(', ')}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {f.tags.length > 0 && <p className="mt-1 text-sm text-ink-700">Could be better: {f.tags.join(', ')}</p>}
                {f.comment && <p className="mt-1 rounded-lg bg-cream-100 px-3 py-2 text-sm text-ink-700">“{f.comment}”</p>}
                {f.moreComment && (
                  <div className="mt-1 rounded-lg border border-cream-200 bg-white px-3 py-2 text-sm text-ink-700">
                    <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">
                      Added later{f.moreAddedAt ? `, ${new Date(f.moreAddedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Nairobi' })}` : ''}
                    </p>
                    <p className="mt-0.5">“{f.moreComment}”</p>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
