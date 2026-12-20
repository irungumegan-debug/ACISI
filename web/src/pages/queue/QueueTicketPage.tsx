import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { forgetRemoteTicket, Lang, rememberRemoteTicket, savedLang, saveLang, TEXT } from './queueText';

/**
 * acisi.co.ke/q/<code>: the patient's live ticket (no login). Shows their
 * number, how many are ahead and where to go when called, then the
 * feedback form once the visit is finished. Refreshes itself.
 */

interface TicketView {
  clinicName: string;
  ticket: string;
  status: 'WAITING' | 'CALLED' | 'DONE' | 'NO_SHOW' | 'CANCELLED';
  servicePoint: string;
  peopleAhead: number | null;
  staffAway: boolean;
  calledTo: string | null;
  feedback: { canGive: boolean; given: boolean; canAddMore: boolean; moreAdded: boolean; rooms: FeedbackRoom[] };
  remote: {
    arrived: boolean;
    travelMinutes: number | null;
    estimateMinutes: number | null;
    leaveNow: boolean;
    graceEndsAt: string | null;
    ended: boolean;
  } | null;
}

interface FeedbackRoom {
  servicePointId: string;
  name: string;
  kind: string;
  aspects: { key: string; label: string }[];
}

interface RoomAnswer {
  rating: number;
  praise: string[];
  issues: string[];
}

const POLL_MS = 8000;

export function QueueTicketPage() {
  const { code = '' } = useParams();
  const [search] = useSearchParams();
  const justArrived = search.get('arrived') === '1';
  const [lang, setLang] = useState<Lang>(savedLang);
  const t = TEXT[lang];
  const [view, setView] = useState<TicketView | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [offline, setOffline] = useState(false);
  const lastStatus = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/qms/t/${encodeURIComponent(code)}`, { cache: 'no-store' });
      if (res.status === 404) {
        setNotFound(true);
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as TicketView;
      if (data.status === 'CALLED' && lastStatus.current && lastStatus.current !== 'CALLED') {
        try {
          navigator.vibrate?.([300, 150, 300, 150, 300]);
        } catch {
          // Not every phone can vibrate from a web page.
        }
      }
      lastStatus.current = data.status;
      // A ticket from home is remembered on this phone until the patient arrives,
      // so scanning the poster at the entrance checks them in.
      if (data.remote && !data.remote.arrived && data.status === 'WAITING') rememberRemoteTicket(code);
      else if (data.remote) forgetRemoteTicket();
      setView(data);
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, [code]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && (lastStatus.current === null || lastStatus.current === 'WAITING' || lastStatus.current === 'CALLED')) void load();
    }, POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  useEffect(() => {
    if (!view) return;
    document.title = view.status === 'CALLED' ? `▶ ${view.ticket}: ${t.calledTitle}` : `${t.yourNumber} ${view.ticket} – ${view.clinicName}`;
  }, [view, t]);

  function toggleLang(): void {
    const next = lang === 'en' ? 'sw' : 'en';
    setLang(next);
    saveLang(next);
  }

  return (
    <div className="qms-page">
      <div className="qms-wrap">
        <div className="qms-top">
          <p className="qms-clinic">{view?.clinicName ?? ''}</p>
          <button type="button" className="qms-lang" onClick={toggleLang} lang={lang === 'en' ? 'sw' : 'en'}>
            {t.switchTo}
          </button>
        </div>

        {notFound ? (
          <div className="qms-card">
            <p className="qms-status qms-closed">{t.notFound}</p>
          </div>
        ) : !view ? (
          <div className="qms-card" role="status" aria-label="Loading">
            <p className="qms-number" style={{ opacity: 0.2 }}>···</p>
          </div>
        ) : (
          <>
            <div className="qms-card">
              <p className="qms-label">{t.yourNumber}</p>
              <p className="qms-number">{view.ticket}</p>
              <p className="qms-point">
                {t.for} <strong>{view.servicePoint}</strong>
              </p>
              {justArrived && view.remote?.arrived && view.status === 'WAITING' && <p className="qms-status qms-done">{t.arrivedWelcome}</p>}
              <div aria-live="polite">
                <StatusBox view={view} lang={lang} />
              </div>
              {offline && <p className="qms-note">{t.offline}</p>}
            </div>
            {view.status === 'DONE' && (view.feedback.canGive || view.feedback.given) && (
              <FeedbackForm code={code} view={view} lang={lang} onSent={() => void load()} />
            )}
            {view.status === 'DONE' && !view.feedback.canGive && !view.feedback.given && (
              <p className="qms-note">{t.feedbackClosed}</p>
            )}
          </>
        )}
        <p className="qms-foot">
          Queue by ACISI
        </p>
      </div>
    </div>
  );
}

function StatusBox({ view, lang }: { view: TicketView; lang: Lang }) {
  const t = TEXT[lang];
  const r = view.remote;
  if (r && !r.arrived && view.status === 'WAITING') {
    if (r.graceEndsAt) {
      const by = new Date(r.graceEndsAt).toLocaleTimeString(lang === 'sw' ? 'sw-KE' : 'en-KE', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' });
      return (
        <>
          <p className="qms-status qms-called" role="alert">
            {t.yourTurnCome}
            <small>{t.arriveBy(by)}</small>
          </p>
          <p className="qms-note qms-remote-note">{t.scanOnArrival}</p>
        </>
      );
    }
    return (
      <>
        <p className={`qms-status ${r.leaveNow ? 'qms-called' : 'qms-wait'}`}>
          {view.peopleAhead ? (
            <>
              <span className="qms-ahead">{view.peopleAhead}</span>
              {t.ahead(view.peopleAhead)}
            </>
          ) : (
            t.youAreNext
          )}
          <small>
            {r.leaveNow ? <strong>{t.leaveNow}</strong> : <>{t.aboutMinutes(r.estimateMinutes ?? 0)} {t.textWhenLeave}</>}
          </small>
        </p>
        <p className="qms-note qms-remote-note">
          <strong>{t.onTheWay}.</strong> {t.scanOnArrival}
        </p>
      </>
    );
  }
  switch (view.status) {
    case 'WAITING':
      if (view.staffAway) {
        return (
          <p className="qms-status qms-away">
            {view.peopleAhead ? (
              <span className="qms-ahead">{view.peopleAhead}</span>
            ) : null}
            {view.peopleAhead ? t.ahead(view.peopleAhead) : t.youAreNext}
            <small>{t.nobodyServing}</small>
          </p>
        );
      }
      return (
        <p className="qms-status qms-wait">
          {view.peopleAhead ? (
            <>
              <span className="qms-ahead">{view.peopleAhead}</span>
              {t.ahead(view.peopleAhead)}
            </>
          ) : (
            t.youAreNext
          )}
          <small>
            {t.stayClose} {t.smsWhenTurn}
          </small>
        </p>
      );
    case 'CALLED':
      return (
        <p className="qms-status qms-called" role="alert">
          {t.calledTitle}
          <small>{t.goTo}</small>
          <strong>{view.calledTo ?? view.servicePoint}</strong>
        </p>
      );
    case 'DONE':
      return <p className="qms-status qms-done">{t.done}</p>;
    case 'NO_SHOW':
      return <p className="qms-status qms-closed">{r?.ended ? t.remoteEnded : t.noShow}</p>;
    default:
      return <p className="qms-status qms-closed">{t.cancelled}</p>;
  }
}

function Stars({ value, onChange, label, small, lang }: { value: number; onChange: (n: number) => void; label: string; small?: boolean; lang: Lang }) {
  const t = TEXT[lang];
  return (
    <div className={`qms-stars${small ? ' qms-stars-sm' : ''}`} role="group" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" className="qms-star" aria-pressed={value >= n} aria-label={t.stars(n)} onClick={() => onChange(n)}>
          ★
        </button>
      ))}
    </div>
  );
}

function FeedbackForm({ code, view, lang, onSent }: { code: string; view: TicketView; lang: Lang; onSent: () => void }) {
  const t = TEXT[lang];
  const [rating, setRating] = useState(0);
  const [rooms, setRooms] = useState<Record<string, RoomAnswer>>({});
  const [gotHelp, setGotHelp] = useState<string | null>(null);
  const [recommend, setRecommend] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(view.feedback.given);
  const aspectLabel = (a: { key: string; label: string }) => (lang === 'sw' ? (t.aspects[a.key] ?? a.label) : a.label);

  if (sent) {
    return (
      <div className="qms-card">
        <p className="qms-status qms-done" style={{ marginTop: 0 }}>
          {t.thanks}
        </p>
        {(view.feedback.canAddMore || view.feedback.moreAdded || !view.feedback.given) && (
          <AddMore code={code} lang={lang} alreadyAdded={view.feedback.moreAdded} onSent={onSent} />
        )}
      </div>
    );
  }

  function rateRoom(id: string, n: number): void {
    setRooms((prev) => ({ ...prev, [id]: { praise: [], issues: [], ...prev[id], rating: n } }));
  }

  /** Tap an aspect in one row; it leaves the other row (it can't be both). */
  function toggle(id: string, key: string, row: 'praise' | 'issues'): void {
    setRooms((prev) => {
      const r = prev[id];
      if (!r) return prev;
      const other = row === 'praise' ? 'issues' : 'praise';
      const on = r[row].includes(key);
      return { ...prev, [id]: { ...r, [row]: on ? r[row].filter((x) => x !== key) : [...r[row], key], [other]: r[other].filter((x) => x !== key) } };
    });
  }

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!rating) {
      setError(t.chooseRating);
      return;
    }
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/qms/t/${encodeURIComponent(code)}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rating,
          gotHelp,
          recommend,
          comment: comment.trim() || null,
          rooms: Object.entries(rooms).map(([servicePointId, r]) => ({ servicePointId, ...r })),
        }),
      });
      if (res.ok || res.status === 409) {
        setSent(true);
        onSent();
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setError(body.error ?? 'Something went wrong. Please try again.');
    } catch {
      setError(t.offline);
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)}>
      {view.feedback.rooms.length > 0 && (
        <div className="qms-card">
          <h2 className="qms-h2">{t.roomsTitle}</h2>
          <p className="qms-note" style={{ textAlign: 'left', marginTop: 0 }}>
            {t.roomsHint} {t.oneMinute}
          </p>
          {view.feedback.rooms.map((room) => {
            const answer = rooms[room.servicePointId];
            return (
              <div key={room.servicePointId} className="qms-room">
                <p className="qms-room-name">{room.name}</p>
                <Stars small lang={lang} label={room.name} value={answer?.rating ?? 0} onChange={(n) => rateRoom(room.servicePointId, n)} />
                {answer && (
                  <>
                    {(['praise', 'issues'] as const).map((row) => (
                      <div key={row}>
                        <p className="qms-row-label">{row === 'praise' ? t.wentWell : t.couldBeBetterShort}</p>
                        <div className="qms-tags">
                          {room.aspects.map((a) => (
                            <button
                              key={a.key}
                              type="button"
                              className={`qms-tag ${row === 'praise' ? 'good' : 'bad'}`}
                              aria-pressed={answer[row].includes(a.key)}
                              onClick={() => toggle(room.servicePointId, a.key, row)}
                            >
                              {aspectLabel(a)}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="qms-card">
        <h2 className="qms-h2">{t.overallTitle}</h2>
        <Stars lang={lang} label={t.overallTitle} value={rating} onChange={setRating} />
        <div className="qms-scale" aria-hidden>
          <span>{t.bad}</span>
          <span>{t.good}</span>
        </div>

        <p className="qms-q">{t.gotHelp}</p>
        <div className="qms-seg" role="group" aria-label={t.gotHelp}>
          {(['YES', 'PARTLY', 'NO'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={gotHelp === v} onClick={() => setGotHelp(gotHelp === v ? null : v)}>
              {v === 'YES' ? t.yes : v === 'PARTLY' ? t.partly : t.no}
            </button>
          ))}
        </div>

        <p className="qms-q">{t.recommend}</p>
        <div className="qms-nps" role="group" aria-label={t.recommend}>
          {Array.from({ length: 11 }, (_, n) => (
            <button key={n} type="button" aria-pressed={recommend === n} onClick={() => setRecommend(recommend === n ? null : n)}>
              {n}
            </button>
          ))}
        </div>
        <div className="qms-scale" style={{ marginTop: 6 }}>
          <span>{t.notLikely}</span>
          <span>{t.veryLikely}</span>
        </div>

        <label className="qms-field">
          {t.comment}
          <textarea className="qms-textarea" maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
        </label>
        {error && (
          <p className="qms-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="qms-btn" disabled={sending}>
          {sending ? t.sending : t.send}
        </button>
      </div>
    </form>
  );
}

/** "Add more feedback": once, after sending, on the same link while feedback is open. */
function AddMore({ code, lang, alreadyAdded, onSent }: { code: string; lang: Lang; alreadyAdded: boolean; onSent: () => void }) {
  const t = TEXT[lang];
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(alreadyAdded);

  if (done) return <p className="qms-note">{t.addMoreThanks}</p>;
  if (!open) {
    return (
      <button type="button" className="qms-btn" style={{ marginTop: 12 }} onClick={() => setOpen(true)}>
        {t.addMore}
      </button>
    );
  }

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!text.trim()) {
      setError(t.addMoreEmpty);
      return;
    }
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/qms/t/${encodeURIComponent(code)}/feedback/more`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.trim() }),
      });
      if (res.ok || res.status === 409) {
        setDone(true);
        onSent();
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setError(body.error ?? 'Something went wrong. Please try again.');
    } catch {
      setError(t.offline);
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} style={{ marginTop: 12, textAlign: 'left' }}>
      <p className="qms-note" style={{ textAlign: 'left', marginTop: 0 }}>
        {t.addMoreHint}
      </p>
      <label className="qms-field">
        {t.addMoreLabel}
        <textarea className="qms-textarea" maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      </label>
      {error && (
        <p className="qms-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="qms-btn" disabled={sending}>
        {sending ? t.sending : t.addMoreSend}
      </button>
    </form>
  );
}
