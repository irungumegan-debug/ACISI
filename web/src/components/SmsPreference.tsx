import { useEffect, useState } from 'react';
import { MessageSquareOff } from 'lucide-react';
import { api, ApiError, SmsPreference } from '../lib/api';

/**
 * Account tab: the patient's own switch for service SMS, as the Privacy
 * Notice promises ("change the setting in your patient portal"). Codes the
 * patient asks for (PIN reset, record-sharing code) are always sent.
 */
export function SmsPreferencePanel() {
  const [pref, setPref] = useState<SmsPreference | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getSmsPreference()
      .then(setPref)
      .catch(() => setError('Could not load your SMS setting.'));
  }, []);

  async function toggle(receive: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      setPref(await api.setSmsPreference(!receive));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel">
      <h2>
        <MessageSquareOff size={18} aria-hidden /> SMS messages
      </h2>
      <p>
        ACISI sends check-in confirmations, visit summaries, receipts and appointment reminders by SMS. If you turn this off,
        ask the clinic for a printed or on-screen receipt and summary. Codes you ask for, such as a PIN reset code, are still
        sent.
      </p>
      {pref && (
        <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontWeight: 600 }}>
          <input type="checkbox" checked={!pref.smsOptOut} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
          Send me SMS messages about my visits
        </label>
      )}
      {pref?.updatedAt && (
        <p style={{ fontSize: 14 }}>Last changed {new Date(pref.updatedAt).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' })}.</p>
      )}
      {error && <p className="error-text">{error}</p>}
    </div>
  );
}
