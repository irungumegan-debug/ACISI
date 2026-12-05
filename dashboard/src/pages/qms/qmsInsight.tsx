import { Lightbulb, ThumbsDown, ThumbsUp } from 'lucide-react';
import { QmsAspectFinding, QmsAspectScore, QmsBand, QmsImproveItem } from '../../lib/api';

/** Pieces of the feedback analysis shared by Queue reports and My desk. */

/** "▲ 0.4 on the period before", or nothing when there's no comparison. */
export function Trend({ now, before, unit = '' }: { now: number | null; before: number | null; unit?: string }) {
  if (now === null || before === null) return null;
  const d = Math.round((now - before) * 10) / 10;
  if (d === 0) return <span className="text-xs text-ink-500">same as before</span>;
  return (
    <span className={`text-xs font-semibold ${d > 0 ? 'text-emerald-700' : 'text-red-700'}`}>
      {d > 0 ? '▲' : '▼'} {Math.abs(d)}
      {unit} on the period before ({before})
    </span>
  );
}

/** How many patients gave 5, 4, 3, 2 and 1 stars. */
export function RatingBars({ distribution }: { distribution: number[] }) {
  const total = distribution.reduce((a, b) => a + b, 0);
  if (!total) return null;
  return (
    <ul className="space-y-1" aria-label="Ratings">
      {[5, 4, 3, 2, 1].map((stars) => {
        const n = distribution[stars - 1] ?? 0;
        return (
          <li key={stars} className="flex items-center gap-2 text-xs">
            <span className="w-8 flex-none text-ink-500">{stars} ★</span>
            <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100">
              <span
                className={`block h-full rounded-full ${stars >= 4 ? 'bg-emerald-500' : stars === 3 ? 'bg-amber-400' : 'bg-red-500'}`}
                style={{ width: `${(n / total) * 100}%` }}
              />
            </span>
            <span className="w-8 flex-none text-right text-navy-900">{n}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** For each thing patients were asked about: how many praised it and how many complained. */
export function AspectScorecard({ aspects, answers }: { aspects: QmsAspectScore[]; answers: number }) {
  if (!answers || !aspects.some((a) => a.praised || a.complained)) return null;
  const max = Math.max(1, ...aspects.map((a) => Math.max(a.praised, a.complained)));
  return (
    <div>
      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-500">What patients said, by topic</p>
      <ul className="space-y-2">
        {aspects.map((a) => (
          <li key={a.key} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2 text-sm">
            <span className="truncate text-ink-700" title={a.label}>
              {a.label}
            </span>
            <span className="flex items-center justify-end gap-1.5">
              <span className="text-xs text-red-700">{a.complained || ''}</span>
              <span className="h-2.5 rounded-l-full bg-red-500" style={{ width: `${(a.complained / max) * 100}%` }} aria-hidden />
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 rounded-r-full bg-emerald-500" style={{ width: `${(a.praised / max) * 100}%` }} aria-hidden />
              <span className="text-xs text-emerald-700">{a.praised || ''}</span>
            </span>
            <span className="sr-only">
              {a.complained} said could be better, {a.praised} said went well
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-1 grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_minmax(0,1fr)] gap-2 text-xs text-ink-500" aria-hidden>
        <span />
        <span className="text-right">could be better</span>
        <span>went well</span>
      </p>
    </div>
  );
}

/** "Keep doing" and "Work on" lists for one room. */
export function StrengthsAndFixes({ strengths, toImprove }: { strengths: QmsAspectFinding[]; toImprove: QmsImproveItem[] }) {
  if (!strengths.length && !toImprove.length) return null;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="rounded-xl bg-emerald-50 p-4">
        <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-emerald-900">
          <ThumbsUp size={16} aria-hidden /> Keep doing
        </p>
        {strengths.length ? (
          <ul className="space-y-1 text-sm text-emerald-950">
            {strengths.map((s) => (
              <li key={s.key}>
                <strong>{s.label}</strong>: praised by {s.count} ({s.share}%)
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-emerald-900/80">Nothing stands out yet.</p>
        )}
      </div>
      <div className="rounded-xl bg-amber-50 p-4">
        <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-amber-900">
          <ThumbsDown size={16} aria-hidden /> Work on
        </p>
        {toImprove.length ? (
          <ul className="space-y-2.5 text-sm text-amber-950">
            {toImprove.map((t) => (
              <li key={t.key}>
                <strong>{t.label}</strong>: {t.count} patients ({t.share}%)
                {t.ratingWith != null && t.ratingWithout != null && (
                  <span className="text-amber-900/80">; they rate it {t.ratingWith} instead of {t.ratingWithout}</span>
                )}
                <span className="mt-0.5 flex gap-1.5 text-amber-900/90">
                  <Lightbulb size={14} className="mt-0.5 flex-none" aria-hidden /> {t.suggestion}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-amber-900/80">No common complaint yet.</p>
        )}
      </div>
    </div>
  );
}

/** Average rating by groups (how long they waited, time with staff). */
export function BandTable({ caption, head, bands }: { caption: string; head: string; bands: QmsBand[] }) {
  if (!bands.some((b) => b.answers > 0)) return null;
  return (
    <table className="w-full text-left text-sm">
      <caption className="mb-1 text-left text-xs font-semibold uppercase tracking-wider text-ink-500">{caption}</caption>
      <thead>
        <tr className="text-ink-500">
          <th className="py-1 pr-4 font-medium">{head}</th>
          <th className="py-1 pr-4 text-right font-medium">Answers</th>
          <th className="py-1 text-right font-medium">Rating</th>
        </tr>
      </thead>
      <tbody>
        {bands.map((b) => (
          <tr key={b.label} className="border-t border-slate-100">
            <td className="py-1 pr-4">{b.label}</td>
            <td className="py-1 pr-4 text-right">{b.answers}</td>
            <td className="py-1 text-right">{b.avgRating ?? '-'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Findings({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="list-disc space-y-1 rounded-xl bg-cream-100 py-3 pl-8 pr-4 text-sm text-ink-700">
      {items.map((f, i) => (
        <li key={i}>{f}</li>
      ))}
    </ul>
  );
}
