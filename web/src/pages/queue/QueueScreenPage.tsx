import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';

/**
 * acisi.co.ke/screen/<code>: the clinic's waiting-room screen (a TV,
 * tablet or laptop). Shows each ticket as it is called, big ("047 ->
 * Room 2"), with a chime, and how many are waiting in each line. Ticket
 * numbers and rooms only, never names. Refreshes every few seconds.
 * Browsers only play sound after a tap, so the screen asks for one tap.
 */

interface Call {
  id: string;
  ticket: string;
  to: string;
  calledAt: string;
  current: boolean;
}
interface ScreenView {
  clinicName: string;
  calls: Call[];
  lines: { name: string; waiting: number }[];
  now: string;
}

const POLL_MS = 4000;
/** The newest call stays highlighted this long. */
const FRESH_MS = 30_000;

/** Two soft notes, like a doorbell. Made in the browser: nothing to download. */
function chime(ctx: AudioContext): void {
  const start = ctx.currentTime + 0.02;
  [
    { freq: 880, at: 0 },
    { freq: 660, at: 0.45 },
  ].forEach(({ freq, at }) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start + at);
    gain.gain.exponentialRampToValueAtTime(0.5, start + at + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + at + 1.1);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start + at);
    osc.stop(start + at + 1.2);
  });
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-KE', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Africa/Nairobi',
  });
}

export function QueueScreenPage() {
  const { code = '' } = useParams();
  const [view, setView] = useState<ScreenView | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [offline, setOffline] = useState(false);
  const [soundOn, setSoundOn] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const seen = useRef<Set<string> | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/qms/screen/${encodeURIComponent(code)}`, { cache: 'no-store' });
      if (res.status === 404) {
        setInvalid(true);
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as ScreenView;
      setOffline(false);
      setInvalid(false);
      // Chime once for each call not seen before (not for what was already on screen when it opened).
      const ids = data.calls.map((c) => c.id);
      if (seen.current) {
        const fresh = data.calls.filter((c) => !seen.current!.has(c.id));
        if (fresh.length > 0) {
          setFlash(fresh[0]!.id);
          if (audio.current) chime(audio.current);
        }
      }
      seen.current = new Set([...(seen.current ?? []), ...ids]);
      setView(data);
    } catch {
      setOffline(true);
    }
  }, [code]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 6000);
    return () => window.clearTimeout(t);
  }, [flash]);

  function turnSoundOn(): void {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    audio.current = audio.current ?? new Ctx();
    void audio.current.resume();
    chime(audio.current);
    setSoundOn(true);
    // Full screen where the device allows it; fine if it doesn't.
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  }

  if (invalid) {
    return (
      <div className="qscreen qscreen-center">
        <p className="qscreen-big-note">This screen link is not valid, or the queue is switched off.</p>
        <p className="qscreen-note">Ask the clinic admin for the link (Queue setup → Waiting-room screen).</p>
      </div>
    );
  }

  const now = view ? new Date(view.now).getTime() : Date.now();
  const latest = view?.calls[0];
  const latestFresh = latest && now - new Date(latest.calledAt).getTime() < FRESH_MS;
  const earlier = view?.calls.slice(latest ? 1 : 0) ?? [];

  return (
    <div className="qscreen" onClick={soundOn ? undefined : turnSoundOn}>
      <header className="qscreen-top">
        <span className="qscreen-clinic">{view?.clinicName ?? ''}</span>
        <span className="qscreen-time">{view ? clock(view.now) : ''}</span>
      </header>

      <main className="qscreen-main">
        <section
          className={`qscreen-now${latest && flash === latest.id ? ' qscreen-flash' : ''}${latestFresh ? '' : ' qscreen-quiet'}`}
          aria-live="assertive"
        >
          <p className="qscreen-label">
            Now calling <span lang="sw">· Sasa tunaita</span>
          </p>
          {latest ? (
            <>
              <p className="qscreen-ticket">{latest.ticket}</p>
              <p className="qscreen-to">
                <span aria-hidden>→</span> {latest.to}
              </p>
            </>
          ) : (
            <p className="qscreen-to">Please wait to be called · Tafadhali subiri kuitwa</p>
          )}
        </section>

        <section className="qscreen-side" aria-label="Called earlier">
          <p className="qscreen-label">Called earlier · Walioitwa</p>
          {earlier.length === 0 ? (
            <p className="qscreen-note">—</p>
          ) : (
            <ol className="qscreen-list">
              {earlier.map((c) => (
                <li key={c.id} className={c.current ? '' : 'qscreen-done'}>
                  <span className="qscreen-list-ticket">{c.ticket}</span>
                  <span className="qscreen-list-to">{c.to}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </main>

      <footer className="qscreen-lines">
        {view?.lines.map((l) => (
          <span key={l.name} className="qscreen-line">
            {l.name}: <strong>{l.waiting}</strong> waiting
          </span>
        ))}
        <span className="qscreen-hint">Follow your number on your phone: the link is in your SMS.</span>
      </footer>

      {!soundOn && (
        <button type="button" className="qscreen-sound" onClick={turnSoundOn}>
          Tap anywhere to switch the sound on
        </button>
      )}
      {offline && <p className="qscreen-offline">No connection. Trying again…</p>}
    </div>
  );
}
