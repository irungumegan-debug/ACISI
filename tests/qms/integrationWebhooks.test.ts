/** ACISI QMS integration: webhook address checks, signing, event mapping, delivery bookkeeping. */
const findUnique = jest.fn();
const update = jest.fn();
jest.mock('../../src/db/prisma', () => ({ prisma: { qmsWebhook: { findUnique: (...a: unknown[]) => findUnique(...a), update: (...a: unknown[]) => update(...a) } } }));
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/config/env', () => ({ env: { ...jest.requireActual('../../src/config/env').env, QMS_API_ENABLED: true } }));

import { deliverQueued, eventForAction, isPublicAddress, postSigned, QMS_WEBHOOK_DISABLE_AFTER, signPayload, verifySignature, webhookUrlProblem } from '../../src/qms/integration/webhooks';
import { recordAuditEvent } from '../../src/services/auditService';

describe('webhook addresses', () => {
  it.each([
    ['https://his.example.ac.ke/acisi/events', null],
    ['https://203.0.113.10:8443/hook', null],
    ['http://his.example.ac.ke/hook', 'The address must start with https://'],
    ['https://user:pw@his.example.ac.ke/hook', 'The address must not contain a user name or password.'],
    ['https://localhost/hook', 'The address must be on the public internet.'],
    ['https://10.0.0.5/hook', 'The address must be on the public internet.'],
    ['https://169.254.169.254/latest', 'The address must be on the public internet.'],
    ['https://[::1]/hook', 'The address must be on the public internet.'],
    ['https://acisi.co.ke/api/x', 'The address must be your own system, not ACISI.'],
    ['not a url', 'That is not a web address.'],
  ])('%s', (url, problem) => {
    expect(webhookUrlProblem(url)).toBe(problem);
  });

  it.each([
    ['8.8.8.8', true],
    ['41.90.64.1', true],
    ['10.1.2.3', false],
    ['172.20.0.1', false],
    ['192.168.1.1', false],
    ['127.0.0.1', false],
    ['100.64.0.1', false],
    ['169.254.1.1', false],
    ['0.0.0.0', false],
    ['224.0.0.1', false],
    ['::1', false],
    ['fd00::1', false],
    ['fe80::1', false],
    ['::ffff:10.0.0.1', false],
    ['::ffff:8.8.8.8', true],
    ['2001:4860:4860::8888', true],
  ])('%s is public: %s', (ip, expected) => {
    expect(isPublicAddress(ip)).toBe(expected);
  });

  it('never posts to an address that is not allowed', async () => {
    await expect(postSigned('https://127.0.0.1/hook', 'whsec_x', 'ping', 'd-1', '{}')).resolves.toEqual({ ok: false, result: 'refused: address not allowed' });
  });

  it('refuses a public-looking name that resolves to a local address (checked on the address used)', async () => {
    await expect(postSigned('https://localtest.me/hook', 'whsec_x', 'ping', 'd-1', '{}')).resolves.toMatchObject({ ok: false });
  });
});

describe('signatures', () => {
  const secret = 'whsec_test';
  const body = '{"event":"ticket.called"}';

  it('signs "<t>.<body>" with HMAC-SHA256 and verifies', () => {
    const header = signPayload(secret, body, 1_800_000_000);
    expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
    expect(verifySignature(secret, body, header, 1_800_000_010)).toBe(true);
  });

  it('rejects another body, another secret, or an old signature', () => {
    const header = signPayload(secret, body, 1_800_000_000);
    expect(verifySignature(secret, `${body} `, header, 1_800_000_000)).toBe(false);
    expect(verifySignature('whsec_other', body, header, 1_800_000_000)).toBe(false);
    expect(verifySignature(secret, body, header, 1_800_000_000 + 301)).toBe(false);
    expect(verifySignature(secret, body, 'garbage', 1_800_000_000)).toBe(false);
  });
});

describe('events', () => {
  it.each([
    ['QMS_TICKET_CREATED', 'ticket.created'],
    ['QMS_TICKET_CALLED', 'ticket.called'],
    ['QMS_TICKET_RECALLED', 'ticket.called'],
    ['QMS_TICKET_SENT_ON', 'ticket.moved'],
    ['QMS_TICKET_PUT_BACK', 'ticket.waiting'],
    ['QMS_TICKET_DONE', 'ticket.done'],
    ['QMS_TICKET_NO_SHOW', 'ticket.no_show'],
    ['QMS_TICKET_CANCELLED', 'ticket.cancelled'],
    ['QMS_SERVICE_POINT_CREATED', null],
  ])('%s sends %s', (action, event) => {
    expect(eventForAction(action)).toBe(event);
  });
});

describe('delivery bookkeeping', () => {
  const job = { webhookId: 'w-1', event: 'ticket.called' as const, deliveryId: 'd-1', body: '{}' };
  beforeEach(() => {
    findUnique.mockReset();
    update.mockReset().mockResolvedValue({});
    (recordAuditEvent as jest.Mock).mockReset();
  });

  it('skips a removed or switched-off address', async () => {
    findUnique.mockResolvedValue(null);
    await expect(deliverQueued(job, false)).resolves.toBeUndefined();
    findUnique.mockResolvedValue({ id: 'w-1', isActive: false });
    await expect(deliverQueued(job, false)).resolves.toBeUndefined();
    expect(update).not.toHaveBeenCalled();
  });

  it('counts a failure and throws so the queue tries again', async () => {
    findUnique.mockResolvedValue({ id: 'w-1', clinicId: 'c-1', isActive: true, url: 'https://10.0.0.1/x', signingSecret: 's', failuresInRow: 2 });
    await expect(deliverQueued(job, false)).rejects.toThrow('webhook delivery failed');
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ failuresInRow: 3, lastResult: 'refused: address not allowed' }) }));
  });

  it('does not throw on the last attempt', async () => {
    findUnique.mockResolvedValue({ id: 'w-1', clinicId: 'c-1', isActive: true, url: 'https://10.0.0.1/x', signingSecret: 's', failuresInRow: 0 });
    await expect(deliverQueued(job, true)).resolves.toBeUndefined();
  });

  it(`switches the address off after ${QMS_WEBHOOK_DISABLE_AFTER} failures in a row, and records it`, async () => {
    findUnique.mockResolvedValue({ id: 'w-1', clinicId: 'c-1', isActive: true, url: 'https://10.0.0.1/x', signingSecret: 's', failuresInRow: QMS_WEBHOOK_DISABLE_AFTER - 1 });
    await expect(deliverQueued(job, false)).resolves.toBeUndefined();
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isActive: false }) }));
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'QMS_WEBHOOK_DISABLED' }));
  });
});
