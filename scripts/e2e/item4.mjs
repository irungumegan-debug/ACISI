// Item 4: ACISI QMS from start to finish, as a queue-only hospital. Private copy, made-up people.
import { Actor, step, results } from './lib.mjs';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const run = Date.now().toString().slice(-4);
const fakePhone = (n) => `0715${run}${String(n).padStart(2, '0')}`;
const sql = (q) => execFileSync('psql', [process.env.DATABASE_URL, '-tAc', q], { encoding: 'utf8' }).trim();
const pub = new Actor('public');
const admin = new Actor('admin');
const desk = new Actor('desk');
const room = new Actor('doctor room');
const Q = {};
const ticketCode = (r) => r.data?.code ?? r.data?.publicCode ?? r.data?.ticket?.code ?? (r.data?.link ?? r.data?.url ?? '').split('/').pop();

await step('4.0', 'Queue-only hospital: sign up, switched to ACISI QMS only (as the owner console does)', async () => {
  const r = await pub.post('/api/clinics/register', {
    name: `E2E Queue Hospital ${run}`, county: 'Nairobi', adminName: 'Queue Admin', adminPhoneNumber: fakePhone(1), adminPin: '471936',
    departments: [{ name: 'General', code: 'GEN', consultationFeeKes: null }], acceptLegal: true, acceptConfidentiality: true,
  }, { expect: 201 });
  Object.assign(Q, { invite: r.data.inviteCode, adminCode: r.data.staffCode });
  sql(`update clinics set "qmsEnabled" = true, "qmsOnly" = true where "inviteCode" = '${Q.invite}'`);
  await admin.post('/api/staff/auth/login', { staffCode: Q.adminCode, pin: '471936' }, { expect: 200 });
  const a = await admin.get('/api/staff/checkins/today');
  const p = await admin.get('/api/staff/patients?q=a');
  if (a.status < 400 || p.status < 400) throw new Error(`queue-only admin reached patient records: ${a.status}/${p.status}`);
  return `patient records refused for queue-only staff: check-ins HTTP ${a.status}, patients HTTP ${p.status}`;
});

await step('4.1', 'Admin sets up two rooms: Registration, then Doctor', async () => {
  const reg = await admin.post('/api/staff/qms/service-points', { name: 'Registration', kind: 'RECEPTION', sortOrder: 1 }, { expect: 201 });
  const docRoom = await admin.post('/api/staff/qms/service-points', { name: 'Doctor', kind: 'DOCTOR', sortOrder: 2 }, { expect: 201 });
  Q.reg = reg.data.id ?? reg.data.servicePoint?.id; Q.doc = docRoom.data.id ?? docRoom.data.servicePoint?.id;
  await admin.call('PATCH', `/api/staff/qms/service-points/${Q.reg}`, { nextServicePointId: Q.doc }, { expect: 200 });
  const poster = await admin.get('/api/staff/qms/join-poster', { expect: 200 });
  const screen = await admin.get('/api/staff/qms/screen', { expect: 200 });
  Q.join = poster.data.joinCode ?? poster.data.code ?? (poster.data.link ?? poster.data.url ?? '').split('/').pop();
  Q.screen = screen.data.code ?? screen.data.screenCode ?? (screen.data.link ?? screen.data.url ?? '').split('/').pop();
  if (!Q.join || !Q.screen) throw new Error(`poster ${JSON.stringify(poster.data).slice(0, 150)} screen ${JSON.stringify(screen.data).slice(0, 150)}`);
  return 'rooms created, Registration → Doctor; poster and TV links ready';
});

await step('4.2', 'Staff sign up with the invite code and open their desks', async () => {
  const d = await pub.post('/api/staff/register', { name: 'Queue Desk', phoneNumber: fakePhone(2), inviteCode: Q.invite, pin: '582047', role: 'RECEPTIONIST', acceptConfidentiality: true }, { expect: 201 });
  const r = await pub.post('/api/staff/register', { name: 'Queue Nurse', phoneNumber: fakePhone(3), inviteCode: Q.invite, pin: '693158', role: 'RECEPTIONIST', acceptConfidentiality: true }, { expect: 201 });
  await desk.post('/api/staff/auth/login', { staffCode: d.data.staffCode, pin: '582047' }, { expect: 200 });
  await room.post('/api/staff/auth/login', { staffCode: r.data.staffCode, pin: '693158' }, { expect: 200 });
  await desk.put('/api/staff/qms/desk', { servicePointId: Q.reg, label: 'Registration 1', status: 'AVAILABLE' }, { expect: 200 });
  await room.put('/api/staff/qms/desk', { servicePointId: Q.doc, label: 'Room 2', status: 'AVAILABLE' }, { expect: 200 });
  return 'two desks open';
});

await step('4.3', 'Five patients join from the QR poster (two give a phone number for SMS)', async () => {
  Q.t = [];
  for (let i = 0; i < 5; i++) {
    const r = await pub.post(`/api/qms/join/${Q.join}`, { phone: i < 2 ? fakePhone(10 + i) : null });
    if (r.status >= 300) throw new Error(`join ${i}: ${r.status} ${JSON.stringify(r.data)}`);
    Q.t.push(ticketCode(r));
  }
  const view = await pub.get(`/api/qms/t/${Q.t[4]}`, { expect: 200 });
  Q.keys = Object.keys(view.data);
  return `tickets ${Q.t.length}; 5th ticket page: number ${view.data.number}, ahead ${view.data.peopleAhead ?? view.data.ahead ?? '?'}, status ${view.data.status}`;
});

await step('4.4', 'Call next: the first ticket is called, everyone’s position moves up live', async () => {
  const before = (await pub.get(`/api/qms/t/${Q.t[4]}`)).data;
  const c = await desk.post('/api/staff/qms/desk/call-next', {}, { expect: 200 });
  const after = (await pub.get(`/api/qms/t/${Q.t[4]}`)).data;
  const first = (await pub.get(`/api/qms/t/${Q.t[0]}`)).data;
  const b = before.peopleAhead ?? before.ahead, a = after.peopleAhead ?? after.ahead;
  if (!(a < b)) throw new Error(`position did not move: ${b} -> ${a}`);
  Q.called = c.data.called?.id;
  return `called ${c.data.called?.number}; 1st ticket status ${first.status} to "${first.calledTo ?? first.deskLabel ?? ''}"; 5th ticket ahead ${b} → ${a}`;
});

await step('4.5', 'TV screen shows the called number and room, never a name or phone number', async () => {
  const s = await pub.get(`/api/qms/screen/${Q.screen}`, { expect: 200 });
  const txt = JSON.stringify(s.data);
  const leak = /07\d{8}|\+254|Testpatient|phone/i.test(txt);
  if (leak) throw new Error('screen data contains a name or phone: ' + txt.slice(0, 200));
  return `screen data: ${txt.slice(0, 160)}`;
});

await step('4.6', 'Done at Registration sends the patient to the Doctor line; the doctor room calls and finishes', async () => {
  await desk.post(`/api/staff/qms/tickets/${Q.called}/finish`, { action: 'NEXT' }, { expect: 200 });
  const mid = (await pub.get(`/api/qms/t/${Q.t[0]}`)).data;
  const c = await room.post('/api/staff/qms/desk/call-next', {}, { expect: 200 });
  const id = c.data.called?.id;
  await room.post(`/api/staff/qms/tickets/${id}/finish`, { action: 'END' }, { expect: 200 });
  const end = (await pub.get(`/api/qms/t/${Q.t[0]}`)).data;
  return `after Registration: ${mid.status} at ${mid.servicePoint ?? mid.servicePointName ?? '?'}; after Doctor: ${end.status}; feedback open: ${Boolean(end.feedback?.open ?? end.feedbackOpen ?? end.canGiveFeedback)}`;
});

await step('4.7', 'Patient gives feedback: whole visit and each room', async () => {
  const view = (await pub.get(`/api/qms/t/${Q.t[0]}`)).data;
  const rooms = view.feedback?.rooms ?? view.rooms ?? [];
  const f = await pub.post(`/api/qms/t/${Q.t[0]}/feedback`, {
    rating: 4, comment: 'Quick service, friendly staff (test)', gotHelp: 'YES', recommend: 9,
    rooms: rooms.map((r) => ({ servicePointId: r.servicePointId ?? r.id, rating: 5, praise: [], issues: [] })),
  });
  if (f.status >= 300) throw new Error(`${f.status} ${JSON.stringify(f.data)}`);
  const again = await pub.post(`/api/qms/t/${Q.t[0]}/feedback`, { rating: 1 });
  const fb = await admin.get('/api/staff/qms/feedback', { expect: 200 });
  return `saved (HTTP ${f.status}); second try HTTP ${again.status}; rooms rated ${rooms.length}; manager feedback list HTTP ${fb.status}`;
});

await step('4.8', '“Not here”, then “Bring back”: the patient goes after the next 2 people', async () => {
  const c = await desk.post('/api/staff/qms/desk/call-next', {}, { expect: 200 });
  const id = c.data.called?.id;
  await desk.post(`/api/staff/qms/tickets/${id}/no-show`, {}, { expect: 200 });
  await desk.post(`/api/staff/qms/tickets/${id}/bring-back`, {}, { expect: 200 });
  const pos = await desk.get(`/api/staff/qms/tickets/${id}/position`, { expect: 200 });
  const ahead = pos.data.peopleAhead ?? pos.data.ahead ?? pos.data.position;
  if (ahead !== 2) throw new Error('people ahead after bring back: ' + JSON.stringify(pos.data));
  return `people ahead after bring back: ${ahead} (3 were waiting)`;
});

await step('4.9', 'Check in from home: free, place held, skipped by Call next until arrived', async () => {
  await admin.put('/api/staff/qms/remote', { enabled: true, opens: '00:00', closes: '23:59', dailyLimit: 50 }, { expect: 200 });
  const rc = await admin.get('/api/staff/qms/remote', { expect: 200 });
  const code = rc.data.code ?? (rc.data.link ?? rc.data.url ?? '').split('/').pop();
  const r = await pub.post(`/api/qms/remote/${code}`, { phone: fakePhone(20), travelMinutes: 30 });
  if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.data)}`);
  const feeWords = /fee|kes|ksh|m-?pesa|pay/i.test(JSON.stringify(r.data));
  const remoteId = sql(`select id from qms_tickets where source = 'REMOTE' order by "createdAt" desc limit 1`);
  // Empty the Registration line apart from the patient on the way.
  const called = [];
  for (let i = 0; i < 6; i++) {
    const c = await desk.post('/api/staff/qms/desk/call-next', {});
    const id = c.data?.called?.id;
    if (!id) break;
    called.push(id);
    await desk.post(`/api/staff/qms/tickets/${id}/finish`, { action: 'END' });
  }
  const skipped = !called.includes(remoteId);
  if (!skipped) throw new Error('patient on the way was called before arriving');
  await desk.post(`/api/staff/qms/tickets/${remoteId}/arrived`, {}, { expect: 200 });
  const c = await desk.post('/api/staff/qms/desk/call-next', {}, { expect: 200 });
  const nowCalled = (c.data.called?.id) === remoteId;
  return `joined (HTTP ${r.status}), payment words in reply: ${feeWords}; skipped while away: ${skipped}; called once arrived: ${nowCalled}`;
});

writeFileSync(new URL(`file://${process.env.E2E_STATE_DIR ?? process.cwd()}/item4-results.json`), JSON.stringify(results, null, 1));
writeFileSync(new URL(`file://${process.env.E2E_STATE_DIR ?? process.cwd()}/state4.json`), JSON.stringify(Q, null, 1));
