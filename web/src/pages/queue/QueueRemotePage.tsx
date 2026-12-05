import { FormEvent, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Lang, savedLang, saveLang, TEXT } from './queueText';

/**
 * acisi.co.ke/r/<code>: check in from home. The patient gives a phone number
 * and their travel time; their number and live link come by SMS only (a
 * made-up number gets nothing). Their place is held, and they are called
 * once they have scanned the poster at the clinic. No location is asked.
 */

interface RemoteStatus {
  clinicName: string;
  open: boolean;
  opens: string;
  closes: string;
  full: boolean;
  travelChoices: number[];
}

export function QueueRemotePage() {
  const { code = '' } = useParams();
  const [lang, setLang] = useState<Lang>(savedLang);
  const t = TEXT[lang];
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [phone, setPhone] = useState('');
  const [travel, setTravel] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ ticket: string; phone: string } | null>(null);

  useEffect(() => {
    fetch(`/api/qms/remote/${encodeURIComponent(code)}`, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const body = (await res.json()) as RemoteStatus;
        setStatus(body);
        document.title = `${TEXT[savedLang()].remoteTitle} – ${body.clinicName}`;
      })
      .catch(() => setInvalid(true));
  }, [code]);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!travel) {
      setError(t.remoteTravel);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/qms/remote/${encodeURIComponent(code)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone.trim(), travelMinutes: travel }),
      });
      const body = (await res.json().catch(() => ({}))) as { ticket?: string; phone?: string; error?: string };
      if (!res.ok || !body.ticket) {
        setError(body.error ?? 'Something went wrong. Please try again.');
        return;
      }
      setDone({ ticket: body.ticket, phone: body.phone ?? '' });
    } catch {
      setError(t.offline);
    } finally {
      setBusy(false);
    }
  }

  function toggleLang(): void {
    const next = lang === 'en' ? 'sw' : 'en';
    setLang(next);
    saveLang(next);
  }

  const closedText = status && !status.open ? t.remoteClosed(status.opens, status.closes) : status?.full ? t.remoteFull : null;

  return (
    <div className="qms-page">
      <div className="qms-wrap">
        <div className="qms-top">
          <p className="qms-clinic">{status?.clinicName ?? ''}</p>
          <button type="button" className="qms-lang" onClick={toggleLang} lang={lang === 'en' ? 'sw' : 'en'}>
            {t.switchTo}
          </button>
        </div>
        {invalid ? (
          <div className="qms-card">
            <p className="qms-status qms-closed" style={{ marginTop: 0 }}>
              {t.remoteInvalid}
            </p>
          </div>
        ) : done ? (
          <div className="qms-card">
            <p className="qms-label">{t.remoteDoneTitle}</p>
            <p className="qms-number">{done.ticket}</p>
            <p className="qms-status qms-done">{t.remoteDone(done.ticket, done.phone)}</p>
            <p className="qms-note qms-remote-note">{t.scanOnArrival}</p>
          </div>
        ) : closedText ? (
          <div className="qms-card">
            <h1 className="qms-h2">{t.remoteTitle}</h1>
            <p className="qms-status qms-closed">{closedText}</p>
          </div>
        ) : (
          <form className="qms-card" onSubmit={(e) => void submit(e)}>
            <h1 className="qms-h2">{t.remoteTitle}</h1>
            <p className="qms-note" style={{ textAlign: 'left', marginTop: 0 }}>
              {t.remoteSub}
            </p>
            <label className="qms-field">
              {t.remotePhone}
              <input className="qms-input" type="tel" inputMode="tel" autoComplete="tel" placeholder="07XX XXX XXX" value={phone} onChange={(e) => setPhone(e.target.value)} required />
            </label>
            <p className="qms-note" style={{ textAlign: 'left' }}>
              {t.remotePhoneHint}
            </p>
            <p className="qms-q" id="travel-q">
              {t.remoteTravel}
            </p>
            <div className="qms-seg qms-seg-wrap" role="group" aria-labelledby="travel-q">
              {(status?.travelChoices ?? []).map((m) => (
                <button key={m} type="button" aria-pressed={travel === m} onClick={() => setTravel(m)}>
                  {t.minutes(m)}
                </button>
              ))}
            </div>
            <p className="qms-note qms-remote-note">{t.remoteHow}</p>
            {error && (
              <p className="qms-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="qms-btn" disabled={busy || !status}>
              {busy ? t.remoteSending : t.remoteSend}
            </button>
          </form>
        )}
        <p className="qms-foot">Queue by ACISI</p>
      </div>
    </div>
  );
}
