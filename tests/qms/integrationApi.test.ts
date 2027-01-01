/** ACISI QMS API (/api/qms/v1): keys, clinic scoping, no phone numbers out. */
import express from 'express';
import request from 'supertest';

const ticketRow = {
  id: 't-1',
  clinicId: 'clinic-a',
  number: 47,
  day: '2026-12-25',
  status: 'WAITING',
  servicePointId: 'sp-1',
  calledDeskLabel: null,
  priority: false,
  source: 'API',
  qmsExternalRef: 'VISIT-123',
  qmsPhone: '+254712345678',
  publicCode: 'abcdefgh',
  joinedLineAt: new Date('2026-12-25T06:00:00Z'),
  calledAt: null,
  closedAt: null,
  arrivedAt: null,
};
const prismaMock = {
  qmsApiKey: { findUnique: jest.fn(), update: jest.fn() },
  clinic: { findUnique: jest.fn() },
  qmsServicePoint: { findMany: jest.fn(), findUnique: jest.fn() },
  qmsTicket: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
};
jest.mock('../../src/db/prisma', () => ({ prisma: prismaMock }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('../../src/config/redis', () => require('../helpers/fakeRedis').fakeRedisModule());
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
const createTicket = jest.fn();
const closeCancelled = jest.fn();
jest.mock('../../src/qms/ticketService', () => ({
  ...jest.requireActual('../../src/qms/ticketService'),
  createTicket: (...a: unknown[]) => createTicket(...a),
  closeCancelled: (...a: unknown[]) => closeCancelled(...a),
  peopleAhead: jest.fn(async () => 3),
  estimateWaitMinutes: jest.fn(async () => 12),
}));

import { qmsApiRouter } from '../../src/qms/integration/apiRouter';
import { hashKey, QMS_API_RATE_PER_MINUTE } from '../../src/qms/integration/apiKeys';

const KEY = `acisi_qms_${'A'.repeat(40)}`;
const app = express();
app.use(express.json());
app.use('/api/qms/v1', qmsApiRouter);
const api = (method: 'get' | 'post', path: string, key: string | null = KEY) => {
  const r = request(app)[method](`/api/qms/v1${path}`);
  return key ? r.set('Authorization', `Bearer ${key}`) : r;
};

beforeEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../helpers/fakeRedis').resetFakeRedis();
  jest.clearAllMocks();
  prismaMock.qmsApiKey.findUnique.mockImplementation(async ({ where }: { where: { keyHash: string } }) =>
    where.keyHash === hashKey(KEY) ? { id: 'key-1', clinicId: 'clinic-a', revokedAt: null, lastUsedAt: new Date() } : null,
  );
  prismaMock.clinic.findUnique.mockResolvedValue({ isActive: true, qmsEnabled: true });
  prismaMock.qmsServicePoint.findUnique.mockResolvedValue({ name: 'Registration' });
  prismaMock.qmsTicket.findUnique.mockResolvedValue(ticketRow);
});

describe('authentication', () => {
  it('refuses a call without a key, with a malformed key, or with an unknown key', async () => {
    expect((await api('get', '/queue', null)).status).toBe(401);
    expect((await api('get', '/queue', 'nonsense')).status).toBe(401);
    expect((await api('get', '/queue', `acisi_qms_${'B'.repeat(40)}`)).status).toBe(401);
  });

  it('refuses a removed key', async () => {
    prismaMock.qmsApiKey.findUnique.mockResolvedValue({ id: 'key-1', clinicId: 'clinic-a', revokedAt: new Date(), lastUsedAt: null });
    expect((await api('get', '/queue')).status).toBe(401);
  });

  it("refuses a key whose clinic's queue is switched off", async () => {
    prismaMock.clinic.findUnique.mockResolvedValue({ isActive: true, qmsEnabled: false });
    expect((await api('get', '/queue')).status).toBe(401);
  });

  it(`allows ${QMS_API_RATE_PER_MINUTE} requests a minute per key, then 429`, async () => {
    prismaMock.qmsServicePoint.findMany.mockResolvedValue([]);
    prismaMock.qmsTicket.findMany.mockResolvedValue([]);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { fakeRedis } = require('../helpers/fakeRedis');
    const bucket = `qms-api:rate:key-1:${Math.floor(Date.now() / 60_000)}`;
    await fakeRedis.set(bucket, String(QMS_API_RATE_PER_MINUTE), 'EX', 120);
    expect((await api('get', '/queue')).status).toBe(429);
  });
});

describe('tickets', () => {
  it("takes a ticket for the key's own clinic and never returns the phone number", async () => {
    createTicket.mockResolvedValue({ id: 't-1', smsSent: true });
    const res = await api('post', '/tickets').send({ phone: '0712345678', externalRef: 'VISIT-123' });
    expect(res.status).toBe(201);
    expect(createTicket).toHaveBeenCalledWith(expect.objectContaining({ clinicId: 'clinic-a', source: 'API', apiKeyId: 'key-1', externalRef: 'VISIT-123' }));
    expect(res.body.ticket).toMatchObject({ id: 't-1', number: '047', status: 'WAITING', servicePoint: 'Registration', externalRef: 'VISIT-123', peopleAhead: 3, estimatedWaitMinutes: 12, link: 'acisi.co.ke/q/abcdefgh' });
    expect(JSON.stringify(res.body)).not.toContain('712345678');
  });

  it('refuses an externalRef that could hold a name (spaces, other characters)', async () => {
    const res = await api('post', '/tickets').send({ externalRef: 'Jane Wanjiru' });
    expect(res.status).toBe(400);
    expect(createTicket).not.toHaveBeenCalled();
  });

  it("does not show another clinic's ticket", async () => {
    prismaMock.qmsTicket.findFirst.mockResolvedValue(null);
    const res = await api('get', '/tickets/t-other');
    expect(res.status).toBe(404);
    expect(prismaMock.qmsTicket.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 't-other', clinicId: 'clinic-a' } }));
  });

  it('cancels a waiting ticket, and refuses a closed one', async () => {
    prismaMock.qmsTicket.findFirst.mockResolvedValueOnce(ticketRow);
    expect((await api('post', '/tickets/t-1/cancel')).status).toBe(200);
    expect(closeCancelled).toHaveBeenCalledWith(ticketRow);
    prismaMock.qmsTicket.findFirst.mockResolvedValueOnce({ ...ticketRow, status: 'DONE' });
    expect((await api('post', '/tickets/t-1/cancel')).status).toBe(409);
  });
});

describe('queue', () => {
  it('counts waiting patients per line and lists called numbers, for the key\'s clinic only', async () => {
    prismaMock.qmsServicePoint.findMany.mockResolvedValue([{ id: 'sp-1', name: 'Registration' }, { id: 'sp-2', name: 'Triage' }]);
    prismaMock.qmsTicket.findMany.mockResolvedValue([
      ticketRow,
      { ...ticketRow, id: 't-2', number: 48, status: 'CALLED', servicePointId: 'sp-2', calledDeskLabel: 'Triage 1', calledAt: new Date('2026-12-25T06:10:00Z') },
    ]);
    const res = await api('get', '/queue');
    expect(res.status).toBe(200);
    expect(prismaMock.qmsTicket.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ clinicId: 'clinic-a' }) }));
    expect(res.body.lines).toEqual([
      { servicePointId: 'sp-1', name: 'Registration', waiting: 1, onTheWay: 0, called: [] },
      { servicePointId: 'sp-2', name: 'Triage', waiting: 0, onTheWay: 0, called: [{ id: 't-2', number: '048', calledTo: 'Triage 1', calledAt: '2026-12-25T06:10:00.000Z' }] },
    ]);
  });

  it('answers 404 in JSON for an unknown endpoint', async () => {
    const res = await api('get', '/nothing');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('not_found');
  });
});
