// Item 1: walk-in check-in, remote check-in, checkout, on a private copy with made-up people.
import { Actor, step, check, results } from './lib.mjs';
import { writeFileSync } from 'node:fs';

const run = Date.now().toString().slice(-5);
const PIN = { admin: '482913', desk: '519374', doc: '627184', lab: '736295' };
const fakePhone = (n) => `0712${run.slice(-4)}${String(n).padStart(2, "0")}`; // made-up numbers

const pub = new Actor('public');
const admin = new Actor('admin');
const desk = new Actor('front desk');
const doc = new Actor('doctor');
const lab = new Actor('lab');
const patient = new Actor('patient');
const S = {};
const VITALS = { temperatureC: 37.2, pulse: 78, systolic: 122, diastolic: 80 };

await step('1.0', 'Register a test clinic (public sign-up)', async () => {
  const r = await pub.post('/api/clinics/register', {
    name: `E2E Test Clinic ${run}`, county: 'Nairobi', adminName: 'Test Admin', adminPhoneNumber: fakePhone(1), adminPin: PIN.admin,
    departments: [{ name: 'General', code: 'GEN', consultationFeeKes: 500 }], acceptLegal: true, acceptConfidentiality: true,
  }, { expect: 201 });
  Object.assign(S, { invite: r.data.inviteCode, adminCode: r.data.staffCode });
  const d = await pub.get(`/api/clinics/invite-code/${encodeURIComponent(S.invite)}/departments`, { expect: 200 });
  S.dept = d.data.departments[0].id;
  return `clinic created, department ${d.data.departments[0].name}`;
});

async function addStaff(actor, role, name, phoneN, pin, extra = {}) {
  const r = await pub.post('/api/staff/register', { name, phoneNumber: fakePhone(phoneN), inviteCode: S.invite, pin, role, acceptConfidentiality: true, ...extra }, { expect: 201 });
  const l = await actor.post('/api/staff/auth/login', { staffCode: r.data.staffCode, pin }, { expect: 200 });
  return { code: r.data.staffCode, login: l.data };
}

await step('1.1', 'Admin, front desk, doctor and lab staff log in', async () => {
  const a = await admin.post('/api/staff/auth/login', { staffCode: S.adminCode, pin: PIN.admin }, { expect: 200 });
  const f = await addStaff(desk, 'RECEPTIONIST', 'Test Desk', 2, PIN.desk);
  const d = await addStaff(doc, 'DOCTOR', 'Dr Test', 3, PIN.doc, { departmentId: S.dept });
  const l = await addStaff(lab, 'LAB_TECHNICIAN', 'Test Lab', 4, PIN.lab);
  S.codes = { desk: f.code, doc: d.code, lab: l.code };
  return `roles: ${[a.data.role, f.login.role, d.login.role, l.login.role].join(', ')}${a.data.mfaRequired || d.login.mfaRequired ? ' (MFA asked)' : ' (PIN only, within the 14-day set-up window)'}`;
});

await step('1.2', 'Walk-in: front desk checks in a new made-up patient', async () => {
  const look = await desk.get(`/api/staff/walk-in/lookup?phone=${fakePhone(10)}`, { expect: 200 });
  const r = await desk.post('/api/staff/walk-in', {
    phone: fakePhone(10), departmentId: S.dept, reasonForVisit: 'Headache for two days', smsConsent: true, privacyNoticeExplained: true,
    newPatient: { fullName: 'Amani Testpatient', age: 34, sex: 'FEMALE', registrationConsent: true },
  }, { expect: 201 });
  Object.assign(S, { checkIn1: r.data.checkInId, patientCode: r.data.patientCode });
  return `lookup found: ${look.data.found ?? look.data.patient ? 'yes' : 'no'}; new patient ${r.data.isNewPatient}, department ${r.data.departmentName}`;
});

await step('1.3', 'Walk-in appears on the front desk list and the doctor queue', async () => {
  const t = await desk.get('/api/staff/checkins/today', { expect: 200 });
  const mine = t.data.checkIns.find((c) => c.id === S.checkIn1 || c.checkInId === S.checkIn1);
  if (!mine) throw new Error('not on /checkins/today');
  const q = await doc.get('/api/staff/doctor/queue', { expect: 200 });
  if (!q.data.queue.length) throw new Error('doctor queue empty');
  return `front desk status ${mine.checkInStatus}; doctor queue length ${q.data.queue.length}`;
});

await step('1.4', 'Doctor calls next, records vitals and signs the consultation (ICD-11 code)', async () => {
  const c = await doc.post('/api/staff/doctor/queue/call-next', {}, { expect: 200 });
  S.enc1 = c.data.encounterId;
  if (!S.enc1) throw new Error('call next returned no encounter: ' + JSON.stringify(c.data));
  await doc.get(`/api/staff/doctor/encounters/${S.enc1}`, { expect: 200 });
  const v = await doc.post(`/api/staff/vitals/encounters/${S.enc1}`, VITALS);
  const s = await doc.post(`/api/staff/doctor/encounters/${S.enc1}/consult`, {
    diagnosisCodes: ['8A80.Z'], diagnosis: 'Tension-type headache (test)', prescriptionItems: [{ productCode: null, drugName: 'Paracetamol 500 mg tablets', doseValue: 1, doseUnit: 'UM10415', route: 'RT10025', frequency: 'TDS', durationDays: 3, quantity: 9, quantityUnit: 'UM10415', instructionCodes: [], instructions: null, allergyOverrideReason: null }], prescriptionAdvice: 'Rest and fluids', pin: PIN.doc,
  }, { expect: 200 });
  if (v.status !== 200 && v.status !== 201) throw new Error("vitals " + v.status + " " + JSON.stringify(v.data)); return `encounter ${s.data.status}; vitals saved (${v.status})`;
});

await step('1.5', 'Checkout: front desk bills, takes cash, checks the patient out', async () => {
  const v = await desk.get(`/api/staff/billing/visits/${S.enc1}`, { expect: 200 });
  const items = v.data.bill?.items?.length ? v.data.bill.items : [{ kind: 'CONSULTATION', description: 'Consultation', amountKes: 500 }];
  const b = await desk.put(`/api/staff/billing/visits/${S.enc1}/bill`, { items, discountKes: 0, discountReason: null }, { expect: 200 });
  const bill = b.data.bill;
  const p = await desk.post(`/api/staff/billing/bills/${bill.id}/payments`, { method: 'CASH', tenderedKes: 1000, idempotencyKey: crypto.randomUUID() }, { expect: 201 });
  const out = await desk.post(`/api/staff/checkins/${S.checkIn1}/checkout`, { deliveryMethod: 'sms' }, { expect: 200 });
  return `bill KES ${bill.totalKes}; payment status ${p.data.billStatus}, change ${p.data.changeKes}; visit ${out.data.status}`;
});

await step('1.6', 'Patient portal: setup code from the desk, patient sets a PIN and logs in', async () => {
  const look = await desk.get(`/api/staff/walk-in/lookup?phone=${fakePhone(10)}`, { expect: 200 });
  const pid = look.data.patient?.id ?? look.data.patientId;
  if (!pid) throw new Error('lookup gave no patient id: ' + JSON.stringify(Object.keys(look.data)));
  const code = await desk.post(`/api/staff/phone-verification/patients/${pid}/setup-code`, { phoneConfirmedInPerson: true }, { expect: 201 });
  await patient.post('/api/patients/reset-pin', { identifier: code.data.patientCode, code: code.data.code, newPin: '835201' }, { expect: 200 });
  const l = await patient.post('/api/patients/login', { identifier: code.data.patientCode, pin: '835201' }, { expect: 200 });
  return `patient logged in (${Object.keys(l.data).slice(0, 4).join(', ')})`;
});

await step('1.7', 'Remote check-in from the portal is free: KES 0, no M-Pesa prompt', async () => {
  const clinics = await patient.get('/api/clinics', { expect: 200 });
  const clinic = clinics.data.clinics.find((c) => c.name.startsWith('E2E Test Clinic ' + run));
  const r = await patient.post('/api/patients/checkin', { clinicId: clinic.id, departmentId: S.dept, privacyNoticeAcknowledged: true });
  if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.data)}`);
  S.checkIn2 = r.data.checkInId;
  if (r.data.amountKes !== 0) throw new Error('amount ' + r.data.amountKes);
  const fees = await patient.get('/api/patients/fees', { expect: 200 });
  return `status ${r.data.status}, amount KES ${r.data.amountKes}, owed KES ${fees.data.owedKes}`;
});

await step('1.8', 'Remote check-in reaches the front desk list and the doctor queue', async () => {
  const t = await desk.get('/api/staff/checkins/today', { expect: 200 });
  const mine = t.data.checkIns.find((c) => (c.id ?? c.checkInId) === S.checkIn2);
  if (!mine) throw new Error('remote check-in missing from front desk list');
  const q = await doc.get('/api/staff/doctor/queue', { expect: 200 });
  return `front desk status ${mine.checkInStatus}; doctor queue length ${q.data.queue.length}`;
});

await step('1.9', 'Remote visit: doctor consults, front desk checks out', async () => {
  const c = await doc.post('/api/staff/doctor/queue/call-next', {}, { expect: 200 });
  if (!c.data.encounterId) throw new Error('nobody to call: ' + JSON.stringify(c.data));
  await doc.post(`/api/staff/doctor/encounters/${c.data.encounterId}/consult`, {
    diagnosisCodes: ['8A80.Z'], diagnosis: 'Follow-up (test)', prescriptionItems: [{ productCode: null, drugName: 'Paracetamol 500 mg tablets', doseValue: 1, doseUnit: 'UM10415', route: 'RT10025', frequency: 'TDS', durationDays: 3, quantity: 9, quantityUnit: 'UM10415', instructionCodes: [], instructions: null, allergyOverrideReason: null }], prescriptionAdvice: '', pin: PIN.doc,
  }, { expect: 200 });
  const v = await desk.get(`/api/staff/billing/visits/${c.data.encounterId}`, { expect: 200 });
  const items = v.data.bill?.items?.length ? v.data.bill.items : [{ kind: 'CONSULTATION', description: 'Consultation', amountKes: 500 }];
  const b = await desk.put(`/api/staff/billing/visits/${c.data.encounterId}/bill`, { items, discountKes: 0, discountReason: null }, { expect: 200 });
  await desk.post(`/api/staff/billing/bills/${b.data.bill.id}/payments`, { method: 'CASH', tenderedKes: b.data.bill.totalKes, idempotencyKey: crypto.randomUUID() }, { expect: 201 });
  const out = await desk.post(`/api/staff/checkins/${S.checkIn2}/checkout`, { deliveryMethod: 'sms' }, { expect: 200 });
  return `visit ${out.data.status}`;
});

writeFileSync(new URL(`file://${process.env.E2E_STATE_DIR ?? process.cwd()}/state.json`), JSON.stringify({ S, PIN, run }, null, 1));
writeFileSync(new URL(`file://${process.env.E2E_STATE_DIR ?? process.cwd()}/item1-results.json`), JSON.stringify(results, null, 1));
