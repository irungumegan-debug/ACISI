import { FormEvent, useEffect, useState } from 'react';
import {
  ArrowDown,
  Cable,
  ArrowUp,
  Copy,
  House,
  MessageSquareText,
  Monitor,
  Plus,
  Printer,
  QrCode,
  Route,
} from 'lucide-react';
import { qmsApi, QmsIntegration, QmsRemoteSettings, QmsScreenSettings, QmsScreenVoice, QmsServicePoint } from '../../lib/api';
import { Badge, btn, Card, field, PageHeader, SkeletonList } from '../../components/ui';
import { errorText, Notice } from './qmsShared';

/** Admin: the service points (lines) and the route between them, and the QR poster. */
export function QmsSetupPage() {
  const [points, setPoints] = useState<QmsServicePoint[] | null>(null);
  const [roomTypes, setRoomTypes] = useState<{ key: string; label: string; asks: string[] }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    qmsApi
      .servicePoints()
      .then((r) => {
        setPoints(r.servicePoints);
        setRoomTypes(r.roomTypes);
      })
      .catch((err) => setError(errorText(err)));
  useEffect(() => {
    void load();
  }, []);

  async function change(action: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
      await load();
    }
  }

  /** Swap order with the neighbour (renumbers all in steps of 10 so gaps never collide). */
  function moveBy(index: number, delta: -1 | 1): void {
    if (!points) return;
    const list = [...points];
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target]!, list[index]!];
    void change(async () => {
      for (let i = 0; i < list.length; i++) {
        if (list[i]!.sortOrder !== i * 10) await qmsApi.updateServicePoint(list[i]!.id, { sortOrder: i * 10 });
      }
    });
  }

  const active = points?.filter((p) => p.isActive) ?? [];

  return (
    <>
      <PageHeader title="Queue setup" subtitle="Your service points, the route patients follow, and the QR poster." />
      {error && <div className="mb-4"><Notice tone="error">{error}</Notice></div>}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-5">
          <Card title="Service points" icon={Route} bodyClassName="p-0">
            <p className="px-5 pt-4 text-sm text-ink-500">
              New tickets start at the first active one. "Then" is where <strong>Done</strong> sends the patient; leave it empty where the visit usually ends. The <strong>room type</strong> decides what patients are asked about that room in their feedback.
            </p>
            {!points ? (
              <div className="p-5"><SkeletonList rows={3} /></div>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100">
                {points.map((p, i) => (
                  <li key={p.id} className={`grid gap-3 px-5 py-3 sm:grid-cols-[auto_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center ${p.isActive ? '' : 'opacity-60'}`}>
                    <div className="flex gap-1">
                      <button type="button" aria-label={`Move ${p.name} up`} disabled={busy || i === 0} className="rounded-lg p-1.5 text-ink-500 hover:bg-slate-100 disabled:opacity-30" onClick={() => moveBy(i, -1)}>
                        <ArrowUp size={16} aria-hidden />
                      </button>
                      <button type="button" aria-label={`Move ${p.name} down`} disabled={busy || i === points.length - 1} className="rounded-lg p-1.5 text-ink-500 hover:bg-slate-100 disabled:opacity-30" onClick={() => moveBy(i, 1)}>
                        <ArrowDown size={16} aria-hidden />
                      </button>
                    </div>
                    <NameEditor point={p} disabled={busy} onSave={(name) => change(() => qmsApi.updateServicePoint(p.id, { name }))} />
                    <select
                      aria-label={`Room type of ${p.name}`}
                      className={`${field.input} min-h-9 py-1.5`}
                      disabled={busy}
                      value={p.kind}
                      onChange={(e) => change(() => qmsApi.updateServicePoint(p.id, { kind: e.target.value }))}
                    >
                      {roomTypes.map((t) => (
                        <option key={t.key} value={t.key}>{t.label}</option>
                      ))}
                    </select>
                    <label className="flex items-center gap-2 text-sm text-ink-500">
                      Then
                      <select
                        className={`${field.input} min-h-9 py-1.5`}
                        disabled={busy}
                        value={p.nextServicePointId ?? ''}
                        onChange={(e) => change(() => qmsApi.updateServicePoint(p.id, { nextServicePointId: e.target.value || null }))}
                      >
                        <option value="">Visit ends</option>
                        {points
                          .filter((o) => o.id !== p.id && o.isActive)
                          .map((o) => (
                            <option key={o.id} value={o.id}>{o.name}</option>
                          ))}
                      </select>
                    </label>
                    <div className="flex items-center gap-2">
                      {i === points.findIndex((x) => x.isActive) && <Badge tone="gold">First</Badge>}
                      <button
                        type="button"
                        disabled={busy}
                        className={btn.ghost}
                        onClick={() => change(() => qmsApi.updateServicePoint(p.id, { isActive: !p.isActive }))}
                      >
                        {p.isActive ? 'Switch off' : 'Switch on'}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <AddPoint points={active} disabled={busy} onAdd={(name, next) => change(() => qmsApi.createServicePoint({ name, nextServicePointId: next }))} />
          </Card>
          {active.length > 0 && (
            <p className="text-sm text-ink-500">
              Usual route: {routeText(active)}
            </p>
          )}
        </div>
        <div className="space-y-5">
          <PosterCard />
          <ScreenCard />
          <RemoteCard />
          <IntegrationCard />
          {roomTypes.length > 0 && (
            <Card title="Feedback questions by room type" icon={MessageSquareText}>
              <p className="mb-3 text-sm text-ink-500">
                After the visit, patients rate each room they went through and tap what went well and what could be better from that room&apos;s list.
              </p>
              <dl className="space-y-2 text-sm">
                {roomTypes.map((t) => (
                  <div key={t.key}>
                    <dt className="font-semibold text-navy-900">{t.label}</dt>
                    <dd className="text-ink-500">{t.asks.join(' · ')}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function routeText(active: QmsServicePoint[]): string {
  const byId = new Map(active.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const names: string[] = [];
  let p: QmsServicePoint | undefined = active[0];
  while (p && !seen.has(p.id)) {
    seen.add(p.id);
    names.push(p.name);
    p = p.nextServicePointId ? byId.get(p.nextServicePointId) : undefined;
  }
  return `${names.join(' → ')} → visit ends`;
}

function NameEditor({ point, disabled, onSave }: { point: QmsServicePoint; disabled: boolean; onSave: (name: string) => void }) {
  const [name, setName] = useState(point.name);
  useEffect(() => setName(point.name), [point.name]);
  return (
    <input
      aria-label="Service point name"
      className={`${field.input} min-h-9 py-1.5 font-semibold`}
      value={name}
      maxLength={40}
      disabled={disabled}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => name.trim() && name.trim() !== point.name && onSave(name.trim())}
    />
  );
}

function AddPoint({ points, disabled, onAdd }: { points: QmsServicePoint[]; disabled: boolean; onAdd: (name: string, next: string | null) => void }) {
  const [name, setName] = useState('');
  const [next, setNext] = useState('');
  function submit(e: FormEvent): void {
    e.preventDefault();
    if (!name.trim()) return;
    onAdd(name.trim(), next || null);
    setName('');
    setNext('');
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3 border-t border-slate-100 px-5 py-4">
      <div className="min-w-40 flex-1">
        <label htmlFor="qms-new-point" className={field.label}>New service point</label>
        <input id="qms-new-point" className={field.input} placeholder="e.g. Registration, Triage, Doctor, Lab, Cashier, Pharmacy" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      {points.length > 0 && (
        <div className="min-w-40">
          <label htmlFor="qms-new-next" className={field.label}>Then</label>
          <select id="qms-new-next" className={field.input} value={next} onChange={(e) => setNext(e.target.value)}>
            <option value="">Visit ends</option>
            {points.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
      )}
      <button type="submit" className={btn.primary} disabled={disabled || !name.trim()}>
        <Plus size={16} aria-hidden /> Add
      </button>
    </form>
  );
}

function PosterCard() {
  const [poster, setPoster] = useState<{ clinicName: string; url: string; qrDataUrl: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => qmsApi.joinPoster().then(setPoster).catch((err) => setError(errorText(err)));
  useEffect(() => {
    void load();
  }, []);

  function print(): void {
    if (!poster) return;
    const w = window.open('', '_blank');
    if (!w) return;
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    w.document.write(`<!DOCTYPE html><html><head><title>Queue poster</title><style>
      body{font-family:system-ui,sans-serif;text-align:center;margin:0;padding:40px;color:#0b1f3a}
      h1{font-size:44px;margin:0 0 8px} h2{font-size:28px;font-weight:600;margin:0 0 24px}
      img{width:70%;max-width:480px} p{font-size:22px;margin:10px 0} .sw{color:#555}
      .url{font-family:monospace;font-size:20px}</style></head><body>
      <h1>${esc(poster.clinicName)}</h1>
      <h2>Take a queue number on your phone</h2>
      <img src="${poster.qrDataUrl}" alt="">
      <p>Scan with your phone camera. Your number and your place in the line show on your phone.</p>
      <p class="sw">Piga picha ya msimbo huu kwa kamera ya simu yako upate namba yako ya foleni.</p>
      <p class="url">${esc(poster.url.replace(/^https:\/\//, ''))}</p>
      <p class="sw">No smartphone? Ask at the front desk for a number.</p>
      <p><strong>Checked in from home? Scan this when you arrive.</strong></p>
      <p class="sw">Ulijisajili ukiwa nyumbani? Skani msimbo huu ukifika.</p>
      </body></html>`);
    w.document.close();
    // Printed from here: the site's security policy blocks scripts inside the new window.
    const img = w.document.querySelector('img');
    const go = () => {
      w.focus();
      w.print();
    };
    if (img && !img.complete) img.addEventListener('load', go, { once: true });
    else window.setTimeout(go, 100);
  }

  return (
    <Card title="QR poster" icon={QrCode}>
      {error && <Notice tone="error">{error}</Notice>}
      {poster ? (
        <div className="text-center">
          <img src={poster.qrDataUrl} alt="QR code to take a queue number" className="mx-auto w-56" />
          <p className="mt-2 break-all text-sm text-ink-700">{poster.url}</p>
          <p className="mt-2 text-xs text-ink-500">Patients scan it, enter their phone if they want SMS, and get a number. Patients who checked in from home scan it when they arrive. Put it at the entrance.</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button type="button" className={btn.primary} onClick={print}>
              <Printer size={16} aria-hidden /> Print poster
            </button>
            <button
              type="button"
              className={btn.secondary}
              onClick={() => {
                if (!confirm('Make a new QR code? Printed posters with the old code stop working.')) return;
                void qmsApi.regenerateJoinPoster().then(load).catch((err) => setError(errorText(err)));
              }}
            >
              New code
            </button>
          </div>
        </div>
      ) : (
        !error && <SkeletonList rows={2} />
      )}
    </Card>
  );
}

/** The waiting-room screen: a link to open on a TV or tablet at the clinic (numbers and rooms only, with a chime). */
function ScreenCard() {
  const [screen, setScreen] = useState<QmsScreenSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savingVoice, setSavingVoice] = useState(false);
  const [voiceSaved, setVoiceSaved] = useState(false);
  const url = screen?.url ?? null;
  useEffect(() => {
    qmsApi
      .screenLink()
      .then(setScreen)
      .catch((err) => setError(errorText(err)));
  }, []);

  function changeVoice(voice: QmsScreenVoice): void {
    setSavingVoice(true);
    setVoiceSaved(false);
    setError(null);
    qmsApi
      .saveScreenVoice(voice)
      .then((r) => {
        setScreen(r);
        setVoiceSaved(true);
      })
      .catch((err) => setError(errorText(err)))
      .finally(() => setSavingVoice(false));
  }

  return (
    <Card title="Waiting-room screen" icon={Monitor}>
      {error && <Notice tone="error">{error}</Notice>}
      <p className="text-sm text-ink-500">
        Open this link on a TV, tablet or laptop in the waiting room and tap the screen once to switch the
        sound on. Each call shows big (&quot;047 → Room 2&quot;) with a chime, as the SMS goes out. Ticket
        numbers and rooms only, never names.
      </p>
      {url ? (
        <>
          <p className="mt-3 break-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-sm text-navy-900">
            {url}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <a className={btn.primary} href={url} target="_blank" rel="noreferrer">
              <Monitor size={16} aria-hidden /> Open screen
            </a>
            <button
              type="button"
              className={btn.secondary}
              onClick={() =>
                void navigator.clipboard.writeText(url).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 2000);
                })
              }
            >
              <Copy size={16} aria-hidden /> {copied ? 'Copied' : 'Copy link'}
            </button>
            <button
              type="button"
              className={btn.secondary}
              onClick={() => {
                if (!confirm('Make a new screen link? Screens open on the old link stop updating.')) return;
                void qmsApi
                  .regenerateScreenLink()
                  .then(setScreen)
                  .catch((err) => setError(errorText(err)));
              }}
            >
              New link
            </button>
          </div>
          <div className="mt-5">
            <label htmlFor="qms-screen-voice" className={field.label}>
              Spoken calls
            </label>
            <select
              id="qms-screen-voice"
              className={`${field.input} max-w-xs`}
              value={screen?.voice ?? 'OFF'}
              disabled={savingVoice}
              onChange={(e) => changeVoice(e.target.value as QmsScreenVoice)}
            >
              {screen?.voiceOptions.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
            <p className="mt-1 text-sm text-ink-500">
              After the chime, the screen says the call out loud: &quot;Ticket number 47, please go to Triage 1&quot;.
              It says the desk name each staff member sets on their queue desk (for example &quot;Triage 1&quot;). Number and room only, never a name.
              It uses the device&apos;s own voice: connect speakers for a big waiting room. Open screens switch within
              a few seconds; tap the screen once after opening it so the sound can play.
              {voiceSaved && <span className="ml-1 font-semibold text-emerald-700">Saved.</span>}
            </p>
          </div>
        </>
      ) : (
        !error && <SkeletonList rows={1} />
      )}
    </Card>
  );
}

/** Check in from home: on/off, hours, daily limit, and the link to share (never on the clinic wall). */
function RemoteCard() {
  const [settings, setSettings] = useState<QmsRemoteSettings | null>(null);
  const [form, setForm] = useState<{ enabled: boolean; opens: string; closes: string; dailyLimit: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const apply = (s: QmsRemoteSettings) => {
    setSettings(s);
    setForm({ enabled: s.enabled, opens: s.opens, closes: s.closes, dailyLimit: String(s.dailyLimit) });
  };
  useEffect(() => {
    qmsApi.remote().then(apply).catch((err) => setError(errorText(err)));
  }, []);

  async function save(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      apply(await qmsApi.saveRemote({ enabled: form.enabled, opens: form.opens, closes: form.closes, dailyLimit: Number(form.dailyLimit) }));
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Check in from home" icon={House}>
      {error && <Notice tone="error">{error}</Notice>}
      {!settings || !form ? (
        !error && <SkeletonList rows={3} />
      ) : (
        <form onSubmit={(e) => void save(e)} className="space-y-4">
          <p className="text-sm text-ink-500">
            Patients keep their place in the line from home. Their number comes by SMS (Safaricom numbers for now). They are called only after they scan the QR poster at the entrance, or the front desk presses Arrived. If their turn comes and they are not there, they have {settings.graceMinutes} minutes, then the ticket ends.
          </p>
          <label className="flex items-center gap-2 text-sm font-semibold text-navy-900">
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
            Allow checking in from home
          </label>
          <div className="grid grid-cols-3 gap-3">
            <label className={field.label}>
              Opens
              <input type="time" className={`${field.input} mt-1`} value={form.opens} onChange={(e) => setForm({ ...form, opens: e.target.value })} required />
            </label>
            <label className={field.label}>
              Closes
              <input type="time" className={`${field.input} mt-1`} value={form.closes} onChange={(e) => setForm({ ...form, closes: e.target.value })} required />
            </label>
            <label className={field.label}>
              Most a day
              <input type="number" min={1} max={1000} className={`${field.input} mt-1`} value={form.dailyLimit} onChange={(e) => setForm({ ...form, dailyLimit: e.target.value })} required />
            </label>
          </div>
          <div className="flex items-center gap-3">
            <button type="submit" className={btn.primary} disabled={busy}>
              Save
            </button>
            {saved && <span className="text-sm text-emerald-700">Saved.</span>}
            <span className="ml-auto text-xs text-ink-500">
              Today: {settings.joinedToday} from home, {settings.onTheWay} on the way
            </span>
          </div>
          {settings.enabled && (
            <div className="rounded-xl border border-slate-200 p-4 text-center">
              <img src={settings.qrDataUrl} alt="QR code to check in from home" className="mx-auto w-40" />
              <p className="mt-2 break-all text-sm text-ink-700">{settings.url}</p>
              <p className="mt-2 text-xs text-ink-500">
                Share this link on WhatsApp, your website or social media, or print the code on flyers. Don&apos;t put it on the wall inside the clinic: there, patients use the QR poster.
              </p>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <button type="button" className={btn.secondary} onClick={() => void navigator.clipboard?.writeText(settings.url)}>
                  <Copy size={16} aria-hidden /> Copy link
                </button>
                <button
                  type="button"
                  className={btn.secondary}
                  onClick={() => {
                    if (!confirm('Make a new link? The old link stops working; tickets already taken are kept.')) return;
                    void qmsApi.regenerateRemote().then(apply).catch((err) => setError(errorText(err)));
                  }}
                >
                  New link
                </button>
              </div>
            </div>
          )}
        </form>
      )}
    </Card>
  );
}

const shortDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

/** One secret shown once, with a copy button (an API key or a webhook signing secret). */
function SecretOnce({ label, value, onDone }: { label: string; value: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
      <p className="font-semibold text-navy-900">{label}</p>
      <p className="mt-1 text-ink-500">Copy it now and give it to your IT team. ACISI shows it only this once.</p>
      <p className="mt-2 break-all rounded bg-white px-2 py-1 font-mono text-navy-900">{value}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className={btn.secondary}
          onClick={() =>
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            })
          }
        >
          <Copy size={16} aria-hidden /> {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className={btn.secondary} onClick={onDone}>
          I have saved it
        </button>
      </div>
    </div>
  );
}

/** Queue setup → Connect your hospital system: API keys and webhook addresses (src/qms/integration/). */
function IntegrationCard() {
  const [data, setData] = useState<QmsIntegration | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [keyName, setKeyName] = useState('Hospital system');
  const [hookUrl, setHookUrl] = useState('');
  const [secret, setSecret] = useState<{ label: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    qmsApi
      .integration()
      .then(setData)
      .catch((err) => setError(errorText(err)));
  useEffect(() => {
    void load();
  }, []);

  function run(task: () => Promise<void>): void {
    setBusy(true);
    setError(null);
    setNotice(null);
    task()
      .then(load)
      .catch((err) => setError(errorText(err)))
      .finally(() => setBusy(false));
  }

  function addKey(e: FormEvent): void {
    e.preventDefault();
    run(async () => {
      const k = await qmsApi.createApiKey(keyName);
      setSecret({ label: `API key "${k.name}"`, value: k.key });
    });
  }

  function addHook(e: FormEvent): void {
    e.preventDefault();
    run(async () => {
      const h = await qmsApi.createWebhook(hookUrl);
      setHookUrl('');
      setSecret({ label: `Signing secret for ${h.url}`, value: h.signingSecret });
    });
  }

  const keys = data?.keys.filter((k) => !k.revokedAt) ?? [];
  return (
    <Card title="Connect your hospital system" icon={Cable}>
      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}
      <p className="text-sm text-ink-500">
        For your IT team, if your own system should take tickets or hear when numbers are called. It sees ticket
        numbers, lines and status only, never phone numbers. Most clinics don&apos;t need this.
      </p>
      {data && !data.enabled ? (
        <p className="mt-3 text-sm text-ink-500">Switched off on ACISI&apos;s server. Ask ACISI if your IT team needs it.</p>
      ) : data ? (
        <>
          <p className="mt-3 text-sm">
            Address for your system: <span className="font-mono text-navy-900">{data.baseUrl}</span>
          </p>
          {secret && <SecretOnce label={secret.label} value={secret.value} onDone={() => setSecret(null)} />}

          <h3 className="mt-4 text-sm font-semibold text-navy-900">Keys</h3>
          {keys.length === 0 ? (
            <p className="text-sm text-ink-500">No keys yet.</p>
          ) : (
            <ul className="mt-1 space-y-2 text-sm">
              {keys.map((k) => (
                <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
                  <span>
                    <span className="font-semibold">{k.name}</span> <span className="font-mono text-ink-500">{k.prefix}…</span>
                    <span className="block text-xs text-ink-500">Last used: {shortDate(k.lastUsedAt)}</span>
                  </span>
                  <button
                    type="button"
                    className={btn.secondary}
                    disabled={busy}
                    onClick={() => {
                      if (!confirm(`Remove the key "${k.name}"? Your system stops working with it at once.`)) return;
                      run(() => qmsApi.revokeApiKey(k.id).then(() => setNotice('Key removed.')));
                    }}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          {keys.length < data.maxKeys && (
            <form onSubmit={addKey} className="mt-2 flex flex-wrap items-end gap-2">
              <label className="min-w-0 flex-1">
                <span className={field.label}>Name of the new key</span>
                <input className={field.input} value={keyName} maxLength={60} onChange={(e) => setKeyName(e.target.value)} />
              </label>
              <button type="submit" className={btn.primary} disabled={busy || !keyName.trim()}>
                <Plus size={16} aria-hidden /> Make key
              </button>
            </form>
          )}

          <h3 className="mt-5 text-sm font-semibold text-navy-900">Send ticket events to</h3>
          {data.webhooks.length === 0 ? (
            <p className="text-sm text-ink-500">No address yet.</p>
          ) : (
            <ul className="mt-1 space-y-2 text-sm">
              {data.webhooks.map((h) => (
                <li key={h.id} className="rounded-lg bg-slate-50 px-3 py-2">
                  <p className="break-all font-mono text-navy-900">{h.url}</p>
                  <p className="text-xs text-ink-500">
                    {h.isActive ? <Badge tone="success">On</Badge> : <Badge tone="danger">Off</Badge>} Last try: {shortDate(h.lastAttemptAt)}
                    {h.lastResult ? ` (${h.lastResult})` : ''}
                    {h.failuresInRow > 0 ? `, ${h.failuresInRow} failed in a row` : ''}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={btn.secondary}
                      disabled={busy}
                      onClick={() => run(() => qmsApi.testWebhook(h.id).then((r) => (r.ok ? setNotice(`Test sent: your system answered ${r.result}.`) : setError(`Test failed: ${r.result}.`))))}
                    >
                      Send test
                    </button>
                    <button
                      type="button"
                      className={btn.secondary}
                      disabled={busy}
                      onClick={() => {
                        if (!confirm('Stop sending ticket events to this address?')) return;
                        run(() => qmsApi.deleteWebhook(h.id).then(() => setNotice('Address removed.')));
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {data.webhooks.length < data.maxWebhooks && (
            <form onSubmit={addHook} className="mt-2 flex flex-wrap items-end gap-2">
              <label className="min-w-0 flex-1">
                <span className={field.label}>Your system&apos;s address (https://…)</span>
                <input className={field.input} value={hookUrl} maxLength={500} placeholder="https://" onChange={(e) => setHookUrl(e.target.value)} />
              </label>
              <button type="submit" className={btn.primary} disabled={busy || !hookUrl.trim()}>
                <Plus size={16} aria-hidden /> Add address
              </button>
            </form>
          )}
          <p className="mt-3 text-xs text-ink-500">Your IT team&apos;s guide: ask ACISI for the &quot;ACISI QMS API&quot; document.</p>
        </>
      ) : (
        <SkeletonList rows={2} />
      )}
    </Card>
  );
}
