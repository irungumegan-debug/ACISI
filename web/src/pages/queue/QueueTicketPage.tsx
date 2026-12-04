import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Lang, savedLang, saveLang, TEXT } from './queueText';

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
  feedback: { canGive: boolean; given: boolean; tags: { key: string; label: string }[] };
}

const POLL_MS = 8000;

export function QueueTicketPage() {
  const { code = '' } = useParams();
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
      return <p className="qms-status qms-closed">{t.noShow}</p>;
    default:
      return <p className="qms-status qms-closed">{t.cancelled}</p>;
  }
}

function FeedbackForm({ code, view, lang, onSent }: { code: string; view: TicketView; lang: Lang; onSent: () => void }) {
  const t = TEXT[lang];
  const [rating, setRating] = useState(0);
  const [tags, setTags] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(view.feedback.given);

  if (sent) {
    return (
      <div className="qms-card">
        <p className="qms-status qms-done" style={{ marginTop: 0 }}>
          {t.thanks}
        </p>
      </div>
    );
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
        body: JSON.stringify({ rating, tags, comment: comment.trim() || null }),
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
    <form className="qms-card" onSubmit={(e) => void submit(e)}>
      <h2 className="qms-h2">{t.howWas}</h2>
      <p className="qms-note" style={{ textAlign: 'left', marginTop: 0 }}>
        {t.oneMinute}
      </p>
      <div className="qms-stars" role="group" aria-label={t.howWas}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" className="qms-star" aria-pressed={rating >= n} aria-label={`${n} / 5`} onClick={() => setRating(n)}>
            ★
          </button>
        ))}
      </div>
      <div className="qms-scale" aria-hidden>
        <span>{t.bad}</span>
        <span>{t.good}</span>
      </div>

      <p className="qms-field">{t.couldBeBetter}</p>
      <div className="qms-tags">
        {view.feedback.tags.map((tag) => {
          const on = tags.includes(tag.key);
          return (
            <button
              key={tag.key}
              type="button"
              className="qms-tag"
              aria-pressed={on}
              onClick={() => setTags((prev) => (on ? prev.filter((x) => x !== tag.key) : [...prev, tag.key]))}
            >
              {t.tags[tag.key] ?? tag.label}
            </button>
          );
        })}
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
    </form>
  );
}
