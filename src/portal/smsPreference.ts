import { Router } from 'express';
import { z } from 'zod';
import { requirePatientSession, AuthenticatedPatientRequest } from './auth';
import { getSmsPreference, setSmsPreference } from '../services/smsPreferenceService';

/** Account tab: the patient turns service SMS off or on (Privacy Notice, "What messages do we send you?"). */
export const portalSmsPreferenceRouter = Router();

portalSmsPreferenceRouter.use(requirePatientSession);

const patientIdOf = (req: unknown) => (req as AuthenticatedPatientRequest).patientSession.patientId;

portalSmsPreferenceRouter.get('/', async (req, res) => {
  res.json(await getSmsPreference(patientIdOf(req)));
});

const schema = z.object({ smsOptOut: z.boolean() });

portalSmsPreferenceRouter.put('/', async (req, res) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'smsOptOut must be true or false' });
    return;
  }
  res.json(await setSmsPreference(patientIdOf(req), parsed.data.smsOptOut));
});
