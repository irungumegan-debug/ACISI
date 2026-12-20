import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';

/**
 * acisi.co.ke/tv/<code> (or /screen/<code>): the clinic's waiting-room screen (a TV,
 * tablet or laptop). Shows the ticket being called, big ("047 -> Triage
 * 1"), the calls before it, and how many are waiting in each line, with a
 * chime. Ticket numbers and rooms only, never names. Refreshes every few
 * seconds. Browsers only play sound after a tap, so the screen asks for one.
 * Spoken calls (Queue setup -> Spoken calls): after the chime the device's
 * own voice says "Ticket number 47, please go to Triage 1".
 */

interface Call {
  id: string;
  ticket: string;
  to: string;
  calledAt: string;
  current: boolean;
  say: string;
}
type Voice = 'OFF' | 'EN';
interface ScreenView {
  clinicName: string;
  voice: Voice;
  calls: Call[];
  lines: { name: string; waiting: number }[];
  now: string;
}

const POLL_MS = 4000;
/** The newest call stays highlighted this long. */
const FRESH_MS = 30_000;
/** Rows in "Called earlier" (more would not fit a TV at a readable size). */
const EARLIER_ROWS = 6;
/** At most this many calls are spoken at once (if several were called together). */
const MAX_SPOKEN = 3;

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

const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;

function englishVoice(): SpeechSynthesisVoice | null {
  if (!canSpeak) return null;
  const voices = window.speechSynthesis.getVoices();
  for (const pref of ['en-KE', 'en-GB', 'en-US', 'en']) {
    const v = voices.find((x) => x.lang.replace('_', '-').toLowerCase().startsWith(pref.toLowerCase()));
    if (v) return v;
  }
  return null;
}

/** Queue one sentence. The browser speaks queued sentences one after another. */
function say(text: string): void {
  if (!canSpeak || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  const v = englishVoice();
  if (v) u.voice = v;
  u.lang = v?.lang ?? 'en-GB';
  u.rate = 0.9;
  window.speechSynthesis.speak(u);
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-KE', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Africa/Nairobi',
  });
}

function dateLine(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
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
  const voiceRef = useRef<Voice>('OFF');
  const soundRef = useRef(false);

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
          // After the chime, say the calls out loud (oldest first) if the clinic switched it on.
          if (soundRef.current && data.voice === 'EN') {
            const toSay = fresh.slice(0, MAX_SPOKEN).reverse();
            window.setTimeout(() => toSay.forEach((c) => say(c.say)), 1300);
          }
        }
      }
      voiceRef.current = data.voice === 'EN' ? 'EN' : 'OFF';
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
    // The button sits on the screen, so one tap reaches both: act once.
    if (soundRef.current) return;
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    audio.current = audio.current ?? new Ctx();
    void audio.current.resume();
    chime(audio.current);
    soundRef.current = true;
    setSoundOn(true);
    // A short test, so the clinic hears the voice is working (and browsers allow speech after this tap).
    if (voiceRef.current === 'EN') window.setTimeout(() => say('Sound is on.'), 1300);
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
  const earlier = (view?.calls.slice(latest ? 1 : 0) ?? []).slice(0, EARLIER_ROWS);

  return (
    <div className="qscreen" onClick={soundOn ? undefined : turnSoundOn}>
      <header className="qscreen-top">
        <span className="qscreen-clinic">{view?.clinicName ?? ''}</span>
        <span className="qscreen-when">
          <span className="qscreen-date">{view ? dateLine(view.now) : ''}</span>
          <span className="qscreen-time">{view ? clock(view.now) : ''}</span>
        </span>
      </header>

      <main className="qscreen-main">
        <section
          className={`qscreen-now${latest && flash === latest.id ? ' qscreen-flash' : ''}${latestFresh ? '' : ' qscreen-quiet'}`}
          aria-live="assertive"
        >
          <p className="qscreen-label">Now serving</p>
          {latest ? (
            <>
              <p className="qscreen-ticket">{latest.ticket}</p>
              <p className="qscreen-to">
                <span className="qscreen-to-word">Please go to</span>
                <span className="qscreen-to-room">{latest.to}</span>
              </p>
            </>
          ) : (
            <p className="qscreen-waiting">Please wait for your number to be called</p>
          )}
        </section>

        <section className="qscreen-side" aria-label="Called earlier">
          <div className="qscreen-table-head">
            <span>Ticket</span>
            <span>Go to</span>
          </div>
          {earlier.length === 0 ? (
            <p className="qscreen-empty">No earlier calls yet</p>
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

      <footer className="qscreen-bottom">
        <div className="qscreen-lines">
          {view?.lines.map((l) => (
            <span key={l.name} className="qscreen-line">
              <span className="qscreen-line-name">{l.name}</span>
              <strong>{l.waiting}</strong>
              <span className="qscreen-line-word">waiting</span>
            </span>
          ))}
        </div>
        <span className="qscreen-hint">Your SMS has a link to follow your number</span>
      </footer>

      {!soundOn && (
        <button type="button" className="qscreen-sound" onClick={turnSoundOn}>
          Tap anywhere to switch the sound on
        </button>
      )}
      {offline && <p className="qscreen-offline">No connection. Trying again…</p>}
      {soundOn && view?.voice === 'EN' && !canSpeak && (
        <p className="qscreen-voice-note">This device can’t speak calls: chime only.</p>
      )}
    </div>
  );
}
