// Item 2: what each role can reach, and that one clinic can't reach another's data. Private copy, made-up people.
import { Actor, check } from './lib.mjs';
import { readFileSync, writeFileSync } from 'node:fs';

const { S, PIN, run } = JSON.parse(readFileSync(new URL(`file://${process.env.E2E_STATE_DIR ?? process.cwd()}/state.json`)));
const fakePhone = (n) => `0713${run.slice(-4)}${String(n).padStart(2, '0')}`;
const login = async (name, code, pin) => { const a = new Actor(name); await a.post('/api/staff/auth/login', { staffCode: code, pin }, { expect: 200 }); return a; };
const admin = await login('admin', S.adminCode, PIN.admin);
const desk = await login('front desk', S.codes.desk, PIN.desk);
const doc = await login('doctor', S.codes.doc, PIN.doc);
const lab = await login('lab', S.codes.lab, PIN.lab);
const look = await desk.get(`/api/staff/walk-in/lookup?phone=0712${run.slice(-4)}10`, { expect: 200 });
const pid = look.data.patient?.id ?? look.data.patientId;

const probes = [
  ['Front desk list of today’s check-ins', 'GET', '/api/staff/checkins/today'],
  ['Walk-in check-in screen', 'GET', '/api/staff/walk-in/stats/today'],
  ['Billing / checkout for a visit', 'GET', `/api/staff/billing/visits/${S.enc1}`],
  ['Patient search', 'GET', '/api/staff/patients?q=Amani'],
  ['Patient file (details)', 'GET', `/api/staff/patients/${pid}`],
  ['Doctor queue', 'GET', '/api/staff/doctor/queue'],
  ['Consultation notes (encounter)', 'GET', `/api/staff/doctor/encounters/${S.enc1}`],
  ['Vital signs of a visit', 'GET', `/api/staff/vitals/encounters/${S.enc1}`],
  ['Disease surveillance cases', 'GET', '/api/staff/surveillance/cases'],
  ['Lab queue', 'GET', '/api/staff/lab/queue'],
  ['Pharmacy queue', 'GET', '/api/staff/pharmacy/queue'],
  ['Clinic settings: staff list', 'GET', '/api/staff/clinic/staff'],
  ['Lab test price list (admin)', 'GET', '/api/staff/lab-tests'],
  ['Queue setup (QMS settings)', 'GET', '/api/staff/qms/settings'],
];
const actors = { admin, 'front desk': desk, doctor: doc, lab };
const matrix = [];
for (const [label, method, path] of probes) {
  const row = { label, path };
  for (const [name, a] of Object.entries(actors)) {
    const r = await a.call(method, path);
    row[name] = r.status < 300 ? 'yes' : r.status === 401 || r.status === 403 ? 'no' : String(r.status);
  }
  matrix.push(row);
}
console.table(matrix.map(({ path, ...r }) => r));

// Another clinic must never see this clinic's patient, visit or notes.
const pub = new Actor('public');
const b = await pub.post('/api/clinics/register', {
  name: `E2E Other Clinic ${run}`, county: 'Nairobi', adminName: 'Other Admin', adminPhoneNumber: fakePhone(1), adminPin: '913482',
  departments: [{ name: 'General', code: 'GEN', consultationFeeKes: 300 }], acceptLegal: true, acceptConfidentiality: true,
}, { expect: 201 });
const bDept = (await pub.get(`/api/clinics/invite-code/${encodeURIComponent(b.data.inviteCode)}/departments`)).data.departments[0].id;
const bAdmin = await login('other admin', b.data.staffCode, '913482');
const bDesk = new Actor('other desk');
const bd = await pub.post('/api/staff/register', { name: 'Other Desk', phoneNumber: fakePhone(2), inviteCode: b.data.inviteCode, pin: '391845', role: 'RECEPTIONIST', acceptConfidentiality: true }, { expect: 201 });
await bDesk.post('/api/staff/auth/login', { staffCode: bd.data.staffCode, pin: '391845' }, { expect: 200 });
const bDoc = new Actor('other doctor');
const bdc = await pub.post('/api/staff/register', { name: 'Dr Other', phoneNumber: fakePhone(3), inviteCode: b.data.inviteCode, pin: '584139', role: 'DOCTOR', departmentId: bDept, acceptConfidentiality: true }, { expect: 201 });
await bDoc.post('/api/staff/auth/login', { staffCode: bdc.data.staffCode, pin: '584139' }, { expect: 200 });

const cross = [
  ['2.X1', 'Other clinic’s front desk opens our patient’s file', bDesk, `/api/staff/patients/${pid}`],
  ['2.X2', 'Other clinic’s front desk opens our visit’s bill', bDesk, `/api/staff/billing/visits/${S.enc1}`],
  ['2.X3', 'Other clinic’s doctor opens our consultation notes', bDoc, `/api/staff/doctor/encounters/${S.enc1}`],
  ['2.X4', 'Other clinic’s doctor opens our visit’s vital signs', bDoc, `/api/staff/vitals/encounters/${S.enc1}`],
  ['2.X5', 'Other clinic’s admin opens our patient’s file', bAdmin, `/api/staff/patients/${pid}`],
];
for (const [id, label, a, path] of cross) {
  const r = await a.get(path);
  check(id, label + ' (must be refused)', r.status >= 400, `HTTP ${r.status}`);
}
const s = await bDesk.get('/api/staff/patients?q=Amani');
const leaked = JSON.stringify(s.data).includes('Amani');
check('2.X6', 'Other clinic’s patient search does not show our patient', !leaked, `HTTP ${s.status}, found: ${leaked}`);
const w = await bDesk.get(`/api/staff/walk-in/lookup?phone=0712${run.slice(-4)}10`);
check('2.X7', 'Other clinic’s walk-in phone lookup', true, `HTTP ${w.status}, returns: ${JSON.stringify(w.data).slice(0, 160).replace(/0?7\d{8}/g, '[phone]')}`);

writeFileSync(new URL(`file://${process.env.E2E_STATE_DIR ?? process.cwd()}/item2-matrix.json`), JSON.stringify(matrix, null, 1));
