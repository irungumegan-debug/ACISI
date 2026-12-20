import { FormEvent, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { forgetRemoteTicket, Lang, remoteTicketOnThisPhone, savedLang, saveLang, TEXT } from './queueText';

/**
 * acisi.co.ke/join/<code>: the clinic's QR poster. The patient takes a
 * number on their own phone (phone number optional), then goes to their
 * live ticket. The ticket is remembered on this phone while it is in the
 * queue, so a second scan shows the same number instead of taking a new
 * one; after the visit is finished, a scan offers a new number.
 *
 * Scanning it with a ticket taken from home (remembered on this phone, or
 * found by the phone number) checks the patient in as arrived: only the
 * poster on the clinic's wall leads here, so the scan proves they're there.
 */

type ArriveAnswer = { status: 'ARRIVED'; code: string } | { status: 'ENDED' } | { status: 'NONE' };

async function arrive(joinCode: string, body: { code?: string; phone?: string }): Promise<ArriveAnswer | { error: string }> {
  const res = await fetch(`/api/qms/join/${encodeURIComponent(joinCode)}/arrive`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as ArriveAnswer & { error?: string };
  return res.ok ? data : { error: data.error ?? 'Something went wrong. Please try again.' };
}

const SAVED_KEY = (joinCode: string) => `acisi-qms-ticket:${joinCode}`;

/** Kenya's date, so "today" matches the clinic's day. */
function kenyaToday(): string {
  return new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
}

function savedTicket(joinCode: string): string | null {
  try {
    const raw = localStorage.getItem(SAVED_KEY(joinCode));
    if (!raw) return null;
    const saved = JSON.parse(raw) as { code: string; day: string };
    return saved.day === kenyaToday() ? saved.code : null;
  } catch {
    return null;
  }
}

export function QueueJoinPage() {
  const { joinCode = '' } = useParams();
  const navigate = useNavigate();
  const [lang, setLang] = useState<Lang>(savedLang);
  const t = TEXT[lang];
  const [clinicName, setClinicName] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(() => savedTicket(joinCode));

  // The remembered ticket counts only while it is still in the queue: once the
  // visit is finished (or cancelled, or a no-show), scanning again offers a new number.
  useEffect(() => {
    if (!existing) return;
    let gone = false;
    fetch(`/api/qms/t/${encodeURIComponent(existing)}`, { cache: 'no-store' })
      .then(async (res) => {
        const view = res.ok ? ((await res.json()) as { status?: string }) : null;
        if (gone || (view && (view.status === 'WAITING' || view.status === 'CALLED'))) return;
        if (!view && res.status !== 404) return; // server trouble: keep showing it
        try {
          localStorage.removeItem(SAVED_KEY(joinCode));
        } catch {
          // Nothing to forget.
        }
        setExisting(null);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [existing, joinCode]);
  const [remoteNote, setRemoteNote] = useState<string | null>(null);
  const [homePhone, setHomePhone] = useState('');
  const [homeBusy, setHomeBusy] = useState(false);

  // Holding a ticket from home on this phone: this scan checks the patient in.
  useEffect(() => {
    const remoteCode = remoteTicketOnThisPhone();
    if (!remoteCode) return;
    void arrive(joinCode, { code: remoteCode }).then((answer) => {
      if ('status' in answer && answer.status === 'ARRIVED') {
        forgetRemoteTicket();
        navigate(`/q/${answer.code}?arrived=1`, { replace: true });
      } else if ('status' in answer && answer.status === 'ENDED') {
        forgetRemoteTicket();
        setRemoteNote(TEXT[savedLang()].remoteEnded);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinCode]);

  async function arriveByPhone(e: FormEvent): Promise<void> {
    e.preventDefault();
    setHomeBusy(true);
    setRemoteNote(null);
    try {
      const answer = await arrive(joinCode, { phone: homePhone.trim() });
      if ('error' in answer) setRemoteNote(answer.error);
      else if (answer.status === 'ARRIVED') {
        forgetRemoteTicket();
        navigate(`/q/${answer.code}?arrived=1`, { replace: true });
      } else setRemoteNote(answer.status === 'ENDED' ? t.remoteEnded : t.noRemoteTicket);
    } catch {
      setRemoteNote(t.offline);
    } finally {
      setHomeBusy(false);
    }
  }

  useEffect(() => {
    fetch(`/api/qms/join/${encodeURIComponent(joinCode)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const body = (await res.json()) as { clinicName: string };
        setClinicName(body.clinicName);
        document.title = `${t.joinTitle} – ${body.clinicName}`;
      })
      .catch(() => setInvalid(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinCode]);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/qms/join/${encodeURIComponent(joinCode)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone.trim() || null }),
      });
      const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
      if (!res.ok || !body.code) {
        setError(body.error ?? 'Something went wrong. Please try again.');
        return;
      }
      try {
        localStorage.setItem(SAVED_KEY(joinCode), JSON.stringify({ code: body.code, day: kenyaToday() }));
      } catch {
        // Not remembered; the SMS and the link still work.
      }
      navigate(`/q/${body.code}`, { replace: true });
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

  return (
    <div className="qms-page">
      <div className="qms-wrap">
        <div className="qms-top">
          <p className="qms-clinic">{clinicName ?? ''}</p>
          <button type="button" className="qms-lang" onClick={toggleLang}>
            {t.switchTo}
          </button>
        </div>
        {invalid ? (
          <div className="qms-card">
            <p className="qms-status qms-closed" style={{ marginTop: 0 }}>
              {t.joinInvalid}
            </p>
          </div>
        ) : existing ? (
          <div className="qms-card">
            <h1 className="qms-h2">{t.haveTicket}</h1>
            <button type="button" className="qms-btn" onClick={() => navigate(`/q/${existing}`)}>
              {t.showMine}
            </button>
            <button type="button" className="qms-btn qms-btn-light" onClick={() => setExisting(null)}>
              {t.getAnother}
            </button>
          </div>
        ) : (
          <form className="qms-card" onSubmit={(e) => void submit(e)}>
            <h1 className="qms-h2">{t.joinTitle}</h1>
            <p className="qms-note" style={{ textAlign: 'left', marginTop: 0 }}>
              {t.joinSub}
            </p>
            <label className="qms-field">
              {t.phone}
              <input className="qms-input" type="tel" inputMode="tel" autoComplete="tel" placeholder="07XX XXX XXX" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
            <p className="qms-note" style={{ textAlign: 'left' }}>
              {t.phoneHint}
            </p>
            {error && (
              <p className="qms-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="qms-btn" disabled={busy || !clinicName}>
              {busy ? t.getting : t.getNumber}
            </button>
            <p className="qms-note">{t.noSmartphone}</p>
          </form>
        )}
        {!invalid && (
          <form className="qms-card" onSubmit={(e) => void arriveByPhone(e)}>
            <h2 className="qms-h2">{t.fromHomeQ}</h2>
            <label className="qms-field">
              {t.fromHomeHint}
              <input className="qms-input" type="tel" inputMode="tel" autoComplete="tel" placeholder="07XX XXX XXX" value={homePhone} onChange={(e) => setHomePhone(e.target.value)} required />
            </label>
            {remoteNote && (
              <p className="qms-error" role="alert">
                {remoteNote}
              </p>
            )}
            <button type="submit" className="qms-btn qms-btn-light" disabled={homeBusy || !clinicName}>
              {t.imHere}
            </button>
          </form>
        )}
        <p className="qms-foot">
          Queue by ACISI
        </p>
      </div>
    </div>
  );
}
