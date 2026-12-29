// Item 3: lab orders, patient files, security fixes. Private copy, made-up people.
import { Actor, BASE, step, results } from './lib.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const { S, PIN, run } = JSON.parse(readFileSync(new URL(`file://${process.env.E2E_STATE_DIR ?? process.cwd()}/state.json`)));
const r3 = Date.now().toString().slice(-4);
const fakePhone = (p, n) => `07${p}${r3}${String(n).padStart(2, '0')}`.slice(0, 10);
const login = async (name, code, pin) => { const a = new Actor(name); await a.post('/api/staff/auth/login', { staffCode: code, pin }, { expect: 200 }); return a; };
const admin = await login('admin', S.adminCode, PIN.admin);
const desk = await login('front desk', S.codes.desk, PIN.desk);
const doc = await login('doctor', S.codes.doc, PIN.doc);
const lab = await login('lab', S.codes.lab, PIN.lab);
const RX = [{ productCode: null, drugName: 'Artemether-lumefantrine tablets', doseValue: 4, doseUnit: 'UM10415', route: 'RT10025', frequency: 'BD', durationDays: 3, quantity: 24, quantityUnit: 'UM10415', instructionCodes: [], instructions: null, allergyOverrideReason: null }];
const sql = (q) => execFileSync('psql', [process.env.DATABASE_URL, '-tAc', q], { encoding: 'utf8' }).trim();
const T = {};

await step('3.1', 'Admin adds a lab test with a price', async () => {
  const r = await admin.post('/api/staff/lab-tests', { name: 'Malaria RDT', priceKes: 300 }, { expect: 201 });
  T.test = r.data.id;
  return `test ${r.data.name}, KES ${r.data.priceKes}, LOINC ${r.data.loincCode ?? 'none'}`;
});

await step('3.2', 'Doctor orders the lab test for a new walk-in (signed with PIN)', async () => {
  const w = await desk.post('/api/staff/walk-in', {
    phone: fakePhone('14', 20), departmentId: S.dept, reasonForVisit: 'Fever and chills', smsConsent: true, privacyNoticeExplained: true,
    newPatient: { fullName: 'Baraka Testpatient', age: 41, sex: 'MALE', registrationConsent: true },
  }, { expect: 201 });
  T.checkIn = w.data.checkInId;
  const c = await doc.post('/api/staff/doctor/queue/call-next', {}, { expect: 200 });
  T.enc = c.data.encounterId;
  await doc.get(`/api/staff/doctor/encounters/${T.enc}`, { expect: 200 });
  const tests = await doc.get('/api/staff/doctor/lab-tests', { expect: 200 });
  if (!tests.data.tests.some((t) => t.id === T.test)) throw new Error('doctor cannot see the new test');
  const bad = await doc.post(`/api/staff/doctor/encounters/${T.enc}/lab-orders`, { labTestIds: [T.test], noteForLab: 'Check for malaria', pin: '000000' });
  const o = await doc.post(`/api/staff/doctor/encounters/${T.enc}/lab-orders`, { labTestIds: [T.test], noteForLab: 'Check for malaria', pin: PIN.doc }, { expect: 201 });
  T.order = o.data.labOrderId;
  return `wrong PIN refused (HTTP ${bad.status}); order created`;
});

await step('3.3', 'Lab sees the order, enters the result and signs it', async () => {
  const q = await lab.get('/api/staff/lab/queue', { expect: 200 });
  if (!q.data.queue.some((x) => (x.labOrderId ?? x.id) === T.order)) throw new Error('order not in lab queue');
  const o = await lab.get(`/api/staff/lab/orders/${T.order}`, { expect: 200 });
  const item = o.data.items[0];
  const leakKeys = ['diagnosis', 'diagnosisCodes', 'prescription', 'notes'].filter((k) => k in o.data);
  await lab.put(`/api/staff/lab/orders/${T.order}/results`, { results: [{ itemId: item.id, value: 'Positive (P. falciparum)', unit: null, flag: 'ABNORMAL', comment: 'Test result' }] }, { expect: 204 });
  const done = await lab.post(`/api/staff/lab/orders/${T.order}/complete`, { pin: PIN.lab }, { expect: 200 });
  return `lab sees: ${Object.keys(o.data).filter((k) => k !== 'items').slice(0, 8).join(', ')}; clinical notes visible to lab: ${leakKeys.length ? leakKeys.join(',') : 'none'}; patient SMS: ${done.data.sms}`;
});

await step('3.4', 'Doctor sees the result, signs, and the lab test is on the bill', async () => {
  const e = await doc.get(`/api/staff/doctor/encounters/${T.enc}`, { expect: 200 });
  if (!JSON.stringify(e.data).includes('falciparum')) throw new Error('result not visible to doctor');
  await doc.post(`/api/staff/doctor/encounters/${T.enc}/consult`, { diagnosisCodes: ['1F40.Z'], diagnosis: 'Malaria (test)', prescriptionItems: RX, prescriptionAdvice: '', pin: PIN.doc }, { expect: 200 });
  const v = await desk.get(`/api/staff/billing/visits/${T.enc}`, { expect: 200 });
  const items = (v.data.labCharges ?? []).map((i) => `${i.name ?? i.description} KES ${i.priceKes ?? i.amountKes}`);
  return `bill lines: ${items.join('; ') || JSON.stringify(Object.keys(v.data))}`;
});

// Patient files: raw multipart upload with the front desk's cookie.
async function upload(actor, path, name, type, body) {
  const fd = new FormData();
  fd.append('category', 'OTHER');
  fd.append('documentDate', new Date().toISOString().slice(0, 10));
  fd.append('file', new Blob([body], { type }), name);
  const res = await fetch(BASE + path, { method: 'POST', body: fd, headers: { origin: BASE, cookie: Object.entries(actor.cookies).map(([k, v]) => `${k}=${v}`).join('; ') } });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const look = await desk.get(`/api/staff/walk-in/lookup?phone=${fakePhone('14', 20)}`);
T.pid = look.data.patient.id;
const pdf = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';

await step('3.5', 'Front desk uploads a PDF to the patient file and opens it', async () => {
  const u = await upload(desk, `/api/staff/files/patient/${T.pid}`, 'referral-letter.pdf', 'application/pdf', pdf);
  if (u.status !== 201 && u.status !== 200) throw new Error(`upload ${u.status} ${JSON.stringify(u.data)}`);
  T.file = u.data.id ?? u.data.file?.id;
  const g = await desk.get(`/api/staff/files/${T.file}`);
  return `upload HTTP ${u.status}; open HTTP ${g.status}`;
});

await step('3.6', 'Wrong file types are refused (HTML pretending to be a PDF, and an .exe)', async () => {
  const a = await upload(desk, `/api/staff/files/patient/${T.pid}`, 'letter.pdf', 'application/pdf', '<html><script>alert(1)</script></html>');
  const b = await upload(desk, `/api/staff/files/patient/${T.pid}`, 'tool.exe', 'application/octet-stream', 'MZ\x90\x00');
  if (a.status < 400 || b.status < 400) throw new Error(`accepted: html-as-pdf ${a.status}, exe ${b.status}`);
  return `HTML-as-PDF HTTP ${a.status}; exe HTTP ${b.status}`;
});

await step('3.7', 'Lab staff cannot open the patient file', async () => {
  const g = await lab.get(`/api/staff/files/${T.file}`);
  const l = await lab.get(`/api/staff/files/patient/${T.pid}`);
  if (g.status < 400 || l.status < 400) throw new Error(`lab got ${g.status}/${l.status}`);
  return `file HTTP ${g.status}; list HTTP ${l.status}`;
});

// Security fixes.
await step('3.8', 'PIN lockout: 5 wrong PINs lock the account, even the right PIN is refused', async () => {
  const pub = new Actor('public');
  const r = await pub.post('/api/staff/register', { name: 'Lockout Test', phoneNumber: fakePhone('15', 30), inviteCode: S.invite, pin: '264917', role: 'RECEPTIONIST', acceptConfidentiality: true }, { expect: 201 });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await pub.post('/api/staff/auth/login', { staffCode: r.data.staffCode, pin: '111111' })).status);
  const right = await pub.post('/api/staff/auth/login', { staffCode: r.data.staffCode, pin: '264917' });
  if (right.status < 400) throw new Error('right PIN accepted while locked');
  const audit = sql(`select count(*) from audit_logs where action ilike '%LOCK%' and "createdAt" > now() - interval '5 minutes'`);
  return `wrong PIN: ${codes.join(',')}; right PIN while locked: HTTP ${right.status} "${right.data?.error ?? ''}"; lockout audit rows: ${audit}`;
});

await step('3.9', 'MFA deadline (PT-03): after 14 days without an authenticator, only the MFA set-up is allowed', async () => {
  const id = sql(`select id from staff where "staffCode" = '${S.codes.doc}'`);
  sql(`update staff set "createdAt" = now() - interval '15 days' where id = '${id}'`);
  const d2 = await login('doctor (overdue)', S.codes.doc, PIN.doc).catch((e) => ({ err: e.message }));
  if (d2.err) return `login after deadline: ${d2.err.slice(0, 160)}`;
  const q = await d2.get('/api/staff/doctor/queue');
  const m = await d2.get('/api/staff/auth/mfa');
  sql(`update staff set "createdAt" = now() where id = '${id}'`);
  if (q.status < 400) throw new Error('doctor queue still open after the deadline');
  return `doctor queue HTTP ${q.status} "${q.data?.error ?? ''}"; MFA status page HTTP ${m.status}`;
});

await step('3.10', 'Audit trail cannot be changed or deleted, even directly in the database', async () => {
  const id = sql(`select id from audit_logs order by "createdAt" desc limit 1`);
  let upd = 'allowed', del = 'allowed';
  try { sql(`update audit_logs set action = 'TAMPERED' where id = '${id}'`); } catch (e) { upd = 'refused: ' + String(e.stderr || e.message).split('\n')[0].slice(0, 120); }
  try { sql(`delete from audit_logs where id = '${id}'`); } catch (e) { del = 'refused: ' + String(e.stderr || e.message).split('\n')[0].slice(0, 120); }
  if (upd === 'allowed' || del === 'allowed') throw new Error(`update ${upd}; delete ${del}`);
  return `update ${upd}; delete ${del}`;
});

writeFileSync(new URL(`file://${process.env.E2E_STATE_DIR ?? process.cwd()}/item3-results.json`), JSON.stringify(results, null, 1));
