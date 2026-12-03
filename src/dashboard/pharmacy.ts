import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { AuthenticatedRequest, isFrontDeskRole, requireAdmin, requireStaffSession } from './auth';
import {
  completePharmacyOrder,
  getCheckoutPharmacy,
  getPharmacyQueue,
  getPharmacySetting,
  openPharmacyOrder,
  PharmacyError,
  sendToPharmacy,
  setPharmacyEnabled,
  verifyPrescription,
} from '../services/pharmacyService';
import { loadPrescriptionDocument, renderPrescriptionPdf } from '../services/prescriptionDocument';
import { recordAuditEvent } from '../services/auditService';

function session(req: unknown) {
  return (req as AuthenticatedRequest).dashboardSession;
}

export function sendPharmacyError(err: unknown, res: Response): boolean {
  if (err instanceof PharmacyError) {
    res.status(err.status).json({ error: err.message });
    return true;
  }
  return false;
}

// --- The pharmacy queue (pharmacists only, like the lab queue) -----------------------

export const pharmacyRouter = Router();
pharmacyRouter.use(requireStaffSession);

function requirePharmacist(req: Request, res: Response, next: NextFunction): void {
  if (session(req).role !== 'PHARMACIST') {
    res.status(403).json({ error: 'Pharmacist access required' });
    return;
  }
  next();
}
pharmacyRouter.use(requirePharmacist);

pharmacyRouter.get('/queue', async (req, res) => {
  res.json(await getPharmacyQueue(session(req).clinicId));
});

pharmacyRouter.get('/orders/:id', async (req, res) => {
  const { clinicId, staffId } = session(req);
  try {
    res.json(await openPharmacyOrder(req.params.id as string, clinicId, staffId));
  } catch (err) {
    if (!sendPharmacyError(err, res)) throw err;
  }
});

const completeSchema = z.object({
  outcome: z.enum(['DISPENSED', 'PARTLY_DISPENSED']),
  notGivenItemIds: z.array(z.string().min(1)).max(30).optional(),
  note: z.string().max(2000).nullish(),
});

/** "Mark as dispensed" / "Partly dispensed" (with the medicines not given and a note). */
pharmacyRouter.post('/orders/:id/complete', async (req, res) => {
  const parsed = completeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Choose dispensed or partly dispensed' });
    return;
  }
  const { clinicId, staffId } = session(req);
  try {
    res.json(await completePharmacyOrder({ orderId: req.params.id as string, clinicId, staffId, ...parsed.data }));
  } catch (err) {
    if (!sendPharmacyError(err, res)) throw err;
  }
});

// --- Clinic setting (admin), next to the lab's test list in Settings ----------------------

export const pharmacyAdminRouter = Router();
pharmacyAdminRouter.use(requireStaffSession, requireAdmin);

pharmacyAdminRouter.get('/', async (req, res) => {
  res.json(await getPharmacySetting(session(req).clinicId));
});

pharmacyAdminRouter.put('/', async (req, res) => {
  const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Choose on or off' });
    return;
  }
  const { clinicId, staffId } = session(req);
  res.json(await setPharmacyEnabled({ clinicId, staffId, enabled: parsed.data.enabled }));
});

// --- Prescriptions at the front desk (checkout, send, verify, print) ------------------------

export const prescriptionsRouter = Router();
prescriptionsRouter.use(requireStaffSession);

function requireFrontDesk(req: Request, res: Response, next: NextFunction): void {
  if (!isFrontDeskRole(session(req).role)) {
    res.status(403).json({ error: 'Front desk only' });
    return;
  }
  next();
}

/** Front desk and the pharmacy: both may verify a prescription their clinic issued. */
function requireFrontDeskOrPharmacist(req: Request, res: Response, next: NextFunction): void {
  const { role } = session(req);
  if (!isFrontDeskRole(role) && role !== 'PHARMACIST') {
    res.status(403).json({ error: 'Front desk or pharmacy only' });
    return;
  }
  next();
}

prescriptionsRouter.get('/encounters/:encounterId/pharmacy', requireFrontDesk, async (req, res) => {
  try {
    res.json(await getCheckoutPharmacy(req.params.encounterId as string, session(req).clinicId));
  } catch (err) {
    if (!sendPharmacyError(err, res)) throw err;
  }
});

prescriptionsRouter.post('/encounters/:encounterId/send-to-pharmacy', requireFrontDesk, async (req, res) => {
  const { clinicId, staffId } = session(req);
  try {
    res.json(await sendToPharmacy({ encounterId: req.params.encounterId as string, clinicId, staffId }));
  } catch (err) {
    if (!sendPharmacyError(err, res)) throw err;
  }
});

/** Look up a prescription by its reference (own clinic's only). */
prescriptionsRouter.get('/verify', requireFrontDeskOrPharmacist, async (req, res) => {
  const ref = typeof req.query.ref === 'string' ? req.query.ref.slice(0, 40) : '';
  const { clinicId, staffId } = session(req);
  try {
    res.json(await verifyPrescription({ ref, clinicId, staffId }));
  } catch (err) {
    if (!sendPharmacyError(err, res)) throw err;
  }
});

/** The prescription PDF, for a visit at this clinic (e.g. to print for a patient without a phone). */
prescriptionsRouter.get('/encounters/:encounterId/pdf', requireFrontDeskOrPharmacist, async (req, res) => {
  const { clinicId, staffId } = session(req);
  const data = await loadPrescriptionDocument({ encounterId: req.params.encounterId as string, clinicId });
  if (!data) {
    res.status(404).json({ error: 'Prescription not found' });
    return;
  }
  const pdf = await renderPrescriptionPdf(data);
  await recordAuditEvent({
    actorType: 'STAFF',
    actorId: staffId,
    staffId,
    clinicId,
    action: 'PRESCRIPTION_PDF_DOWNLOADED',
    entityType: 'Encounter',
    entityId: req.params.encounterId as string,
  });
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="ACISI-prescription-${data.prescriptionRef}.pdf"`,
    'Cache-Control': 'no-store',
  });
  res.send(pdf);
});
