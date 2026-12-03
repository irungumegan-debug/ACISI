import { Router } from 'express';
import { z } from 'zod';
import { InvalidPhoneNumberError, toE164 } from '../utils/phone';
import { pinPolicyError } from '../utils/pinPolicy';
import { InvalidDepartmentError, InvalidInviteCodeError, registerStaffViaInviteCode } from '../services/staffService';

export const staffRegistrationRouter = Router();

const registerSchema = z.object({
  name: z.string().min(1),
  phoneNumber: z.string().min(1),
  inviteCode: z.string().min(1),
  pin: z.string().min(1),
  role: z.enum(['RECEPTIONIST', 'CLINICIAN', 'DOCTOR', 'LAB_TECHNICIAN', 'PHARMACIST']),
  /** Required when role is DOCTOR; see GET /api/clinics/invite-code/:code/departments. */
  departmentId: z.string().optional(),
  /** Optional work email (contact only). */
  email: z.string().trim().email('Please enter a valid email address').max(254).optional().or(z.literal('')),
  /** "I have read and accept the confidentiality undertaking" — required. */
  acceptConfidentiality: z.boolean().optional(),
});

/**
 * Doctor and front-desk staff signup — both require a valid clinic invite
 * code (see clinicService.registerClinic for how one is minted). Never
 * creates an ADMIN; that role only comes from clinic self-registration.
 */
staffRegistrationRouter.post('/', async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    const emailIssue = parsed.error.issues.find((i) => i.path[0] === 'email');
    res.status(400).json({ error: emailIssue?.message ?? 'Please fill in all required fields with a valid PIN' });
    return;
  }

  let phoneE164: string;
  try {
    phoneE164 = toE164(parsed.data.phoneNumber);
  } catch (err) {
    if (err instanceof InvalidPhoneNumberError) {
      res.status(400).json({ error: 'Invalid phone number' });
      return;
    }
    throw err;
  }

  const pinError = pinPolicyError(parsed.data.pin, { phoneNumber: phoneE164 });
  if (pinError) {
    res.status(400).json({ error: pinError });
    return;
  }

  if (parsed.data.acceptConfidentiality !== true) {
    res.status(400).json({ error: 'Please accept the confidentiality undertaking to create your account' });
    return;
  }

  try {
    const staff = await registerStaffViaInviteCode({
      name: parsed.data.name,
      phoneNumberE164: phoneE164,
      pin: parsed.data.pin,
      inviteCode: parsed.data.inviteCode,
      role: parsed.data.role,
      departmentId: parsed.data.departmentId,
      email: parsed.data.email || undefined,
      acceptedConfidentialityUndertaking: true,
    });

    res.status(201).json({ staffCode: staff.staffCode });
  } catch (err) {
    if (err instanceof InvalidInviteCodeError || err instanceof InvalidDepartmentError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if ((err as { code?: string })?.code === 'P2002') {
      res.status(409).json({ error: 'A staff account with that phone number already exists' });
      return;
    }
    throw err;
  }
});
