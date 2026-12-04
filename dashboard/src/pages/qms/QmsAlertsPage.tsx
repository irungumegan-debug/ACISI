import { useEffect, useState } from 'react';
import { AlertTriangle, Check } from 'lucide-react';
import { qmsApi } from '../../lib/api';
import { btn, Card, EmptyState, PageHeader, SkeletonList } from '../../components/ui';
import { errorText, Notice, usePolling } from './qmsShared';

const KIND_LABEL: Record<string, string> = {
  LINE_STUCK: 'Line not moving',
  LONG_WAIT: 'Long wait',
  NO_SHOW_AFTER_LONG_WAIT: 'Left after a long wait',
  LOW_RATING: 'Low rating',
  WARNING_WORDS: 'Worrying comment',
  LOW_RATING_CLUSTER: 'Several low ratings',
};

/** Same-day queue alerts (plain rules, see src/qms/alertService.ts). */
export function QmsAlertsPage() {
  const [showAll, setShowAll] = useState(false);
  const { data, error, reload } = usePolling(() => qmsApi.alerts(showAll), 15000);
  const [actionError, setActionError] = useState<string | null>(null);
  useEffect(reload, [showAll, reload]);

  return (
    <>
      <PageHeader
        title="Queue alerts"
        subtitle="Raised the same day: a line nobody is calling from, very long waits, low ratings and worrying comments."
        actions={
          <button type="button" className={btn.secondary} onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Show open only' : 'Show dealt-with too'}
          </button>
        }
      />
      {(error || actionError) && <div className="mb-4"><Notice tone="error">{actionError ?? error}</Notice></div>}
      {!data ? (
        <SkeletonList rows={3} />
      ) : data.alerts.length === 0 ? (
        <EmptyState icon={Check} tone="success" title="No alerts">Nothing needs attention right now.</EmptyState>
      ) : (
        <Card bodyClassName="p-0">
          <ul className="divide-y divide-slate-100">
            {data.alerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
                <div className="flex min-w-0 gap-3">
                  <AlertTriangle size={18} aria-hidden className={a.resolvedAt ? 'mt-0.5 flex-none text-slate-400' : 'mt-0.5 flex-none text-amber-600'} />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-navy-900">
                      {KIND_LABEL[a.kind] ?? a.kind}
                      <span className="ml-2 font-normal text-ink-500">
                        {new Date(a.createdAt).toLocaleString('en-KE', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </p>
                    <p className="mt-0.5 text-sm text-ink-700">{a.message}</p>
                  </div>
                </div>
                {a.resolvedAt ? (
                  <span className="text-xs text-ink-500">Dealt with</span>
                ) : (
                  <button
                    type="button"
                    className={btn.secondary}
                    onClick={() => {
                      setActionError(null);
                      qmsApi.resolveAlert(a.id).then(reload).catch((err) => setActionError(errorText(err)));
                    }}
                  >
                    <Check size={15} aria-hidden /> Dealt with
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
