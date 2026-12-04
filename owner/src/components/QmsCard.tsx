import { useState } from 'react';
import { api, ApiError, ClinicDetail } from '../lib/api';
import { Button, Card, ErrorText } from './ui';

/**
 * ACISI QMS (queue management) for one clinic. Only the ACISI owner
 * switches it on. "Queue-only" is for a client that keeps its own hospital
 * system: its staff then see only the queue, login and staff settings,
 * never patient records. Changing queue-only logs the clinic's staff out.
 */
export function QmsCard({ clinic, onChanged }: { clinic: ClinicDetail; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { enabled, qmsOnly } = clinic.qms;

  async function change(next: { enabled?: boolean; qmsOnly?: boolean }, confirmText?: string): Promise<void> {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(true);
    setError(null);
    try {
      await api.setClinicQms(clinic.id, next);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Queue management (ACISI QMS)">
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-stone-700">{enabled ? 'Queue is on for this clinic.' : 'Queue is off for this clinic.'}</p>
          <Button tone={enabled ? 'danger' : 'default'} disabled={busy || qmsOnly} onClick={() => void change({ enabled: !enabled })}>
            {busy ? 'Saving…' : enabled ? 'Switch off' : 'Switch on'}
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-stone-700">{qmsOnly ? 'Queue-only client: staff see only the queue.' : 'Full ACISI clinic.'}</p>
          <Button
            tone={qmsOnly ? 'default' : 'danger'}
            disabled={busy}
            onClick={() =>
              void change(
                { qmsOnly: !qmsOnly },
                qmsOnly
                  ? `Make ${clinic.name} a full ACISI clinic again? Its staff will be logged out and can then use patient records.`
                  : `Make ${clinic.name} a queue-only client? Its staff will be logged out and will then see only the queue, never patient records.`,
              )
            }
          >
            {busy ? 'Saving…' : qmsOnly ? 'Make full clinic' : 'Make queue-only'}
          </Button>
        </div>
        <p className="text-xs text-stone-500">Queue tickets hold a number, the service points and times, and an optional phone number deleted at the end of the day. Any change logs the clinic's staff out; they see it when they log in again.</p>
        {error && <ErrorText>{error}</ErrorText>}
      </div>
    </Card>
  );
}
