/**
 * ACISI QMS load test: a hospital-sized queue (default 15 calling points)
 * driven through the real HTTP API, with every screen refreshing as often as
 * the real pages do (desk and board every 5 s, alerts every 15 s, waiting-room
 * TVs every 4 s, each patient's ticket page every 8 s).
 *
 *   npm run loadtest:qms -- seed                 # make the test hospital (prints nothing secret)
 *   npm run loadtest:qms -- run [options]        # drive it, print latency per request
 *   npm run loadtest:qms -- cleanup              # remove the test hospital again
 *
 * Options for run: --base-url http://localhost:3000  --minutes 5
 *   --waiting 150 (patients already in the queue at the start)
 *   --arrivals-per-hour 200  --service-seconds 90 (time per patient per room)
 *   --tvs 4  --pid <app process id, for memory and CPU>
 *
 * Seeds its own clinic ("ACISI load test, delete me"), queue-only, with
 * staff sessions written straight into Redis (no PINs, no SMS: tickets
 * have no phone numbers). Runbook: "Load test (ACISI QMS)". Refuses a
 * remote base URL unless --allow-remote is given.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { prisma } from '../../src/db/prisma';
import { redis } from '../../src/config/redis';
import { createDashboardSession, SESSION_COOKIE_NAME } from '../../src/dashboard/session';

const CLINIC_NAME = 'ACISI load test, delete me';
const STATE_FILE = path.join(process.env.LOADTEST_STATE_DIR ?? process.cwd(), '.qms-loadtest.json');

/** The lines of the test hospital and how many desks call at each: 15 in all. */
const LINES = [
  { name: 'Registration', kind: 'RECEPTION', desks: 3 },
  { name: 'Triage', kind: 'TRIAGE', desks: 3 },
  { name: 'Doctor', kind: 'DOCTOR', desks: 5 },
  { name: 'Lab', kind: 'LAB', desks: 2 },
  { name: 'Cashier', kind: 'CASHIER', desks: 1 },
  { name: 'Pharmacy', kind: 'PHARMACY', desks: 1 },
];
/** Registration -> Triage -> Doctor -> Cashier -> Pharmacy -> end; Lab -> Cashier. */
const NEXT: Record<string, string | null> = { Registration: 'Triage', Triage: 'Doctor', Doctor: 'Cashier', Lab: 'Cashier', Cashier: 'Pharmacy', Pharmacy: null };
/** Share of doctor visits sent to the lab first. */
const LAB_SHARE = 0.3;

interface Desk { token: string; line: string; label: string; servicePointId: string }
interface State { clinicId: string; screenCode: string; adminToken: string; desks: Desk[]; points: Record<string, string> }

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (n: number) => crypto.randomBytes(n).toString('hex');

/* ------------------------------------------------------------------ seed */

async function seed(): Promise<void> {
  if (fs.existsSync(STATE_FILE)) throw new Error(`${STATE_FILE} exists: run cleanup first.`);
  const screenCode = crypto.randomBytes(6).toString('hex').slice(0, 6).replace(/[01il]/g, 'a');
  const clinic = await prisma.clinic.create({
    data: { name: CLINIC_NAME, ussdCode: `LT${rand(3)}`, inviteCode: `LT-${rand(4)}`, qmsEnabled: true, qmsOnly: true, qmsScreenCode: screenCode },
  });
  const points: Record<string, string> = {};
  for (const [i, l] of LINES.entries()) {
    const p = await prisma.qmsServicePoint.create({ data: { clinicId: clinic.id, name: l.name, kind: l.kind, sortOrder: i } });
    points[l.name] = p.id;
  }
  for (const l of LINES) {
    const next = NEXT[l.name];
    if (next) await prisma.qmsServicePoint.update({ where: { id: points[l.name] }, data: { nextServicePointId: points[next] } });
  }
  const pinHash = '$2b$10$loadtest.no.login.possible.with.this.hash.xxxxxxxxxxxxx';
  const makeStaff = async (role: 'ADMIN' | 'RECEPTIONIST' | 'CLINICIAN', name: string) =>
    prisma.staff.create({ data: { clinicId: clinic.id, staffCode: `LT-${rand(4)}`, phoneNumber: `+2547${String(crypto.randomInt(0, 1e8)).padStart(8, '0')}`, name, pinHash, role } });
  const session = (s: { id: string; staffCode: string; name: string; role: string }) =>
    createDashboardSession({ staffId: s.id, staffCode: s.staffCode, staffName: s.name, role: s.role, clinicId: clinic.id, clinicName: CLINIC_NAME, departmentId: null, qmsOnly: true, qmsEnabled: true });
  const admin = await makeStaff('ADMIN', 'Load test admin');
  const desks: Desk[] = [];
  for (const l of LINES) {
    for (let d = 1; d <= l.desks; d++) {
      const s = await makeStaff(l.name === 'Registration' || l.name === 'Cashier' ? 'RECEPTIONIST' : 'CLINICIAN', `${l.name} ${d}`);
      const label = `${l.name} ${d}`;
      await prisma.qmsDesk.create({ data: { staffId: s.id, clinicId: clinic.id, servicePointId: points[l.name], label } });
      desks.push({ token: await session(s), line: l.name, label, servicePointId: points[l.name] });
    }
  }
  const state: State = { clinicId: clinic.id, screenCode, adminToken: await session(admin), desks, points };
  fs.writeFileSync(STATE_FILE, JSON.stringify(state), { mode: 0o600 });
  console.log(`Seeded "${CLINIC_NAME}": ${LINES.length} lines, ${desks.length} desks. State in ${STATE_FILE} (session tokens: keep private, delete with cleanup).`);
}

/* --------------------------------------------------------------- cleanup */

async function cleanup(): Promise<void> {
  const clinics = await prisma.clinic.findMany({ where: { name: CLINIC_NAME }, select: { id: true } });
  for (const { id } of clinics) {
    const tickets = await prisma.qmsTicket.findMany({ where: { clinicId: id }, select: { id: true } });
    const ids = tickets.map((t) => t.id);
    await prisma.qmsFeedbackRoom.deleteMany({ where: { feedback: { ticketId: { in: ids } } } }).catch(() => undefined);
    await prisma.qmsFeedback.deleteMany({ where: { ticketId: { in: ids } } }).catch(() => undefined);
    await prisma.qmsTicketStep.deleteMany({ where: { ticketId: { in: ids } } });
    await prisma.qmsAlert.deleteMany({ where: { clinicId: id } });
    await prisma.qmsTicket.updateMany({ where: { clinicId: id }, data: { returnServicePointId: null } }).catch(() => undefined);
    await prisma.qmsTicket.deleteMany({ where: { clinicId: id } });
    await prisma.qmsDesk.deleteMany({ where: { clinicId: id } });
    await prisma.qmsServicePoint.updateMany({ where: { clinicId: id }, data: { nextServicePointId: null } });
    await prisma.qmsServicePoint.deleteMany({ where: { clinicId: id } });
    try {
      await prisma.staff.deleteMany({ where: { clinicId: id } });
      await prisma.clinic.delete({ where: { id } });
      console.log(`Removed test clinic ${id}.`);
    } catch {
      // Rows elsewhere (for example the audit log) still point at it: keep it, switched off.
      await prisma.staff.updateMany({ where: { clinicId: id }, data: { isActive: false } }).catch(() => undefined);
      await prisma.clinic.update({ where: { id }, data: { isActive: false, qmsEnabled: false } });
      console.log(`Test clinic ${id}: queue data removed; the clinic is kept, switched off, because other records point at it.`);
    }
  }
  if (fs.existsSync(STATE_FILE)) {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as State;
    for (const t of [state.adminToken, ...state.desks.map((d) => d.token)]) await redis.del(`dashboard:session:${t}`);
    fs.unlinkSync(STATE_FILE);
  }
}

/* ------------------------------------------------------------------- run */

const samples = new Map<string, number[]>();
const errors = new Map<string, number>();
let base = 'http://localhost:3000';
let running = true;

async function call(label: string, method: string, url: string, token: string | null, body?: unknown): Promise<unknown> {
  const started = performance.now();
  try {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: { ...(token ? { Cookie: `${SESSION_COOKIE_NAME}=${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    const ms = performance.now() - started;
    if (!samples.has(label)) samples.set(label, []);
    samples.get(label)!.push(ms);
    if (res.status >= 400) {
      errors.set(`${label} HTTP ${res.status}`, (errors.get(`${label} HTTP ${res.status}`) ?? 0) + 1);
      return null;
    }
    return text ? JSON.parse(text) : null;
  } catch (err) {
    const key = `${label} ${err instanceof Error ? err.name : 'error'}`;
    errors.set(key, (errors.get(key) ?? 0) + 1);
    return null;
  }
}

/** Polls every `ms` (first poll at a random moment, as real screens open at different times). */
async function poller(ms: number, fn: () => Promise<unknown>, until: () => boolean = () => running): Promise<void> {
  await sleep(Math.random() * ms);
  while (until()) {
    await fn();
    await sleep(ms);
  }
}

const openTickets = new Set<string>();
let created = 0;
let finished = 0;

async function newTicket(state: State, token: string): Promise<void> {
  const t = (await call('POST tickets (new ticket)', 'POST', '/api/staff/qms/tickets', token, {})) as { publicCode?: string; code?: string } | null;
  const code = t?.publicCode ?? t?.code;
  if (!code) return;
  created++;
  openTickets.add(code);
  void poller(8000, () => call('GET /api/qms/t/:code (patient page)', 'GET', `/api/qms/t/${code}`, null).then((r) => {
    const status = (r as { status?: string } | null)?.status;
    if (status && ['DONE', 'NO_SHOW', 'CANCELLED'].includes(status)) openTickets.delete(code);
  }), () => running && openTickets.has(code));
  void state;
}

async function deskWorker(state: State, desk: Desk, serviceMs: number): Promise<void> {
  void poller(5000, () => call('GET desk', 'GET', '/api/staff/qms/desk', desk.token));
  if (desk.line === 'Registration') void poller(5000, () => call('GET board', 'GET', '/api/staff/qms/board', desk.token));
  await sleep(Math.random() * 3000);
  while (running) {
    const r = (await call('POST desk/call-next', 'POST', '/api/staff/qms/desk/call-next', desk.token)) as { called?: { id: string } | null } | null;
    const called = r?.called;
    if (!called) {
      await sleep(5000);
      continue;
    }
    // Serving time varies around the average (half to one and a half times).
    await sleep(serviceMs * (0.5 + Math.random()));
    if (!running) break;
    let body: unknown = { action: 'NEXT' };
    if (desk.line === 'Doctor' && Math.random() < LAB_SHARE) body = { action: 'SEND', sendToServicePointId: state.points.Lab };
    if (desk.line === 'Pharmacy') body = { action: 'END' };
    await call('POST tickets/:id/finish (done)', 'POST', `/api/staff/qms/tickets/${called.id}/finish`, desk.token, body);
    if (desk.line === 'Pharmacy') finished++;
  }
}

function pct(sorted: number[], p: number): number {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0;
}

function procSample(pid: number): { rssMb: number; cpuTicks: number } | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024;
    return { rssMb: rss, cpuTicks: Number(stat[11]) + Number(stat[12]) };
  } catch {
    return null;
  }
}

async function run(): Promise<void> {
  base = arg('base-url', 'http://localhost:3000').replace(/\/$/, '');
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base) && !process.argv.includes('--allow-remote')) {
    throw new Error('Refusing a remote base URL without --allow-remote (see the runbook first).');
  }
  const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as State;
  const minutes = Number(arg('minutes', '5'));
  const waiting = Number(arg('waiting', '150'));
  const perHour = Number(arg('arrivals-per-hour', '200'));
  const serviceMs = Number(arg('service-seconds', '90')) * 1000;
  const tvs = Number(arg('tvs', '4'));
  const pid = Number(arg('pid', '0'));
  const front = state.desks.find((d) => d.line === 'Registration')!;

  console.log(`Base ${base}: ${state.desks.length} desks, ${tvs} TVs, ${waiting} patients waiting at the start, ${perHour} new patients an hour, ${serviceMs / 1000} s per patient per room, ${minutes} min.`);
  for (let i = 0; i < waiting; i++) await newTicket(state, front.token);
  samples.clear();
  errors.clear();

  const startCpu = pid ? procSample(pid) : null;
  const t0 = Date.now();
  let peakRss = 0;
  let maxOpen = openTickets.size;
  const monitor = setInterval(() => {
    const s = pid ? procSample(pid) : null;
    if (s) peakRss = Math.max(peakRss, s.rssMb);
    maxOpen = Math.max(maxOpen, openTickets.size);
  }, 1000);

  for (const d of state.desks) void deskWorker(state, d, serviceMs);
  for (let i = 0; i < tvs; i++) void poller(4000, () => call('GET /api/qms/screen/:code (TV)', 'GET', `/api/qms/screen/${state.screenCode}`, null));
  void poller(15000, () => call('GET alerts', 'GET', '/api/staff/qms/alerts', state.adminToken));
  const arrivals = (async () => {
    while (running) {
      await sleep((3600_000 / Math.max(perHour, 1)) * -Math.log(1 - Math.random()));
      if (running) await newTicket(state, front.token);
    }
  })();

  await sleep(minutes * 60_000);
  running = false;
  clearInterval(monitor);
  await Promise.race([arrivals, sleep(2000)]);
  const seconds = (Date.now() - t0) / 1000;
  const endCpu = pid ? procSample(pid) : null;

  let total = 0;
  console.log('\nRequest                                   count   req/s   p50 ms   p95 ms   p99 ms   max ms');
  for (const [label, xs] of [...samples.entries()].sort()) {
    const s = [...xs].sort((a, b) => a - b);
    total += s.length;
    console.log(`${label.padEnd(40)} ${String(s.length).padStart(6)} ${(s.length / seconds).toFixed(1).padStart(7)} ${pct(s, 50).toFixed(0).padStart(8)} ${pct(s, 95).toFixed(0).padStart(8)} ${pct(s, 99).toFixed(0).padStart(8)} ${s[s.length - 1].toFixed(0).padStart(8)}`);
  }
  console.log(`All requests: ${total} in ${seconds.toFixed(0)} s (${(total / seconds).toFixed(1)} a second).`);
  console.log(`Tickets: ${created} created in all, ${finished} visits finished during the run, most open at once: ${maxOpen}.`);
  const errorCount = [...errors.values()].reduce((a, b) => a + b, 0);
  console.log(errorCount ? `Errors: ${errorCount}\n${[...errors.entries()].map(([k, v]) => `  ${k}: ${v}`).join('\n')}` : 'Errors: none');
  if (startCpu && endCpu) {
    const hz = 100;
    console.log(`App process: peak memory ${peakRss.toFixed(0)} MB; CPU ${(((endCpu.cpuTicks - startCpu.cpuTicks) / hz / seconds) * 100).toFixed(0)}% of one core on average.`);
  }
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (cmd === 'seed') await seed();
  else if (cmd === 'run') await run();
  else if (cmd === 'cleanup') await cleanup();
  else throw new Error('Use: seed | run [options] | cleanup');
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    redis.disconnect();
    // Patient pollers may still be sleeping: end now.
    setTimeout(() => process.exit(process.exitCode ?? 0), 100).unref();
  });
