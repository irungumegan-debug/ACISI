export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(body.error ?? 'Something went wrong. Please try again.', res.status);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export interface VisitToday {
  encounterId: string;
  clinicName: string;
  departmentName: string;
  checkedInAt: string;
  stage: 'WAITING' | 'BACK_FROM_LAB' | 'WITH_DOCTOR' | 'AT_LAB' | 'READY_FOR_CHECKOUT' | 'COMPLETE';
  /** 1 = next; only while waiting. */
  queuePosition: number | null;
  feePending: boolean;
  /** When front desk checked the visit out (stage COMPLETE only). */
  checkedOutAt?: string | null;
}

export interface ClinicListItem {
  id: string;
  name: string;
}

export interface DepartmentListItem {
  id: string;
  name: string;
}

export type PatientIdType = 'NATIONAL_ID' | 'PASSPORT' | 'BIRTH_CERTIFICATE' | 'ALIEN_ID';

/** Optional ID document and next of kin, as edited in forms ('' = not entered). */
export interface PatientIdentity {
  idType: PatientIdType | '';
  idNumber: string;
  nextOfKinName: string;
  nextOfKinPhone: string;
}

export interface PatientSession {
  patientCode: string;
  firstName: string;
}

export type AppointmentStatus = 'REQUESTED' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED';

export interface OwnAppointment {
  id: string;
  clinicName: string;
  departmentName: string;
  scheduledFor: string;
  status: AppointmentStatus;
}

export type CheckInStatus = 'PENDING_PAYMENT' | 'PAID' | 'FAILED' | 'CANCELLED' | 'NO_FEE' | 'NEEDS_REVIEW';

export interface CheckInSummary {
  checkInId: string;
  status: CheckInStatus;
  clinicName: string;
  departmentName: string;
  /** 1 = next in line. Null when not known (not paid yet, or already with the doctor). */
  queuePosition: number | null;
  /** Pay later: already in the clinic's queue while the ACISI fee is confirmed. */
  inQueue?: boolean;
  /** "Resend prompt": null when there is nothing to pay; availableAt is when the button works (null = now). */
  promptResend?: { resendsLeft: number; availableAt: string | null } | null;
}

export interface FeeStatus {
  owedKes: number;
  oldestOwedAt: string | null;
  daysOwed: number;
  reminder: boolean;
  restricted: boolean;
  restrictionMessage: string | null;
}

export interface StaffSessionSummary {
  staffName: string;
  clinicName: string;
  role: 'RECEPTIONIST' | 'CLINICIAN' | 'DOCTOR' | 'ADMIN' | 'LAB_TECHNICIAN' | 'PHARMACIST';
}

export interface SmsPreference {
  smsOptOut: boolean;
  updatedAt: string | null;
}

export interface SharingOverview {
  allowSharing: boolean;
  accessToday: { clinicName: string; until: string }[];
  decisions: { at: string; kind: 'ALLOWED' | 'NOT_ALLOWED' | 'ONE_DAY_CODE'; source: string; clinicName: string | null }[];
  openRequests: { requestId: string; clinicName: string; requestedAt: string }[];
}

export interface PatientFileItem {
  id: string;
  categoryLabel: string;
  documentDate: string;
  note: string | null;
  mimeType: string;
  patientUploaded: boolean;
}

export interface MyAllergy {
  id: string;
  substance: string;
  reaction: string | null;
  severity: 'MILD' | 'MODERATE' | 'SEVERE' | 'UNKNOWN';
  recordedAt: string;
  clinicName: string;
  removedAt: string | null;
}

export const api = {
  /** Visits in progress today (any check-in channel), with the live place in the queue. */
  getVisitToday() {
    return request<{ visits: VisitToday[] }>('/patients/visit-today');
  },
  getMyAllergies() {
    return request<{ allergies: MyAllergy[] }>('/patients/allergies');
  },
  getMyFiles() {
    return request<{ files: PatientFileItem[] }>('/patients/files');
  },
  async uploadMyFile(file: File, meta: { category: string; documentDate: string; note: string }) {
    const form = new FormData();
    form.append('category', meta.category);
    form.append('documentDate', meta.documentDate);
    if (meta.note.trim()) form.append('note', meta.note.trim());
    form.append('file', file);
    const res = await fetch('/api/patients/files', { method: 'POST', credentials: 'include', body: form });
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(body.error ?? 'Upload failed. Please try again.', res.status);
    }
    return (await res.json()) as PatientFileItem;
  },
  myFileUrl(fileId: string) {
    return `/api/patients/files/${encodeURIComponent(fileId)}`;
  },
  // ---- Clinics ----

  listClinics() {
    return request<{ clinics: ClinicListItem[] }>('/clinics');
  },

  registerClinic(input: {
    name: string;
    county?: string;
    adminName: string;
    adminPhoneNumber: string;
    adminPin: string;
    departments: { name: string; code: string; consultationFeeKes: number | null }[];
    /** "I accept the Terms of Service and have read the Privacy Notice" — required by the server. */
    acceptLegal: boolean;
    adminEmail?: string;
    /** The admin's confidentiality undertaking — required by the server. */
    acceptConfidentiality: boolean;
  }) {
    return request<{ clinicName: string; inviteCode: string; staffCode: string }>('/clinics/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getDepartmentsByClinic(clinicId: string) {
    return request<{ departments: DepartmentListItem[] }>(`/clinics/${encodeURIComponent(clinicId)}/departments`);
  },

  getDepartmentsByInviteCode(inviteCode: string) {
    return request<{ clinicName: string; departments: DepartmentListItem[] }>(
      `/clinics/invite-code/${encodeURIComponent(inviteCode)}/departments`,
    );
  },

  // ---- Staff / doctor ----
  registerStaff(input: {
    name: string;
    phoneNumber: string;
    inviteCode: string;
    pin: string;
    role: 'RECEPTIONIST' | 'DOCTOR' | 'LAB_TECHNICIAN' | 'PHARMACIST';
    departmentId?: string;
    email?: string;
    /** Required by the server. */
    acceptConfidentiality: boolean;
  }) {
    return request<{ staffCode: string }>('/staff/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  /** Logged in, or (admins and doctors) a 6-digit code was sent by SMS: then call staffVerifyLoginCode. */
  staffLogin(staffCode: string, pin: string) {
    return request<StaffSessionSummary | { mfaRequired: true; challengeId: string; method?: 'authenticator' | 'setup' | 'sms'; phoneHint?: string }>('/staff/auth/login', {
      method: 'POST',
      body: JSON.stringify({ staffCode, pin }),
    });
  },

  staffVerifyLoginCode(challengeId: string, code: string, rememberDevice: boolean) {
    return request<StaffSessionSummary>('/staff/auth/login/verify', {
      method: 'POST',
      body: JSON.stringify({ challengeId, code, rememberDevice }),
    });
  },

  // ---- Patients ----
  registerPatient(input: {
    firstName: string;
    lastName: string;
    phoneNumber: string;
    dateOfBirth?: string;
    /** Optional; left out = "Prefer not to say" (stored as UNKNOWN). Same options as walk-in. */
    sex?: 'FEMALE' | 'MALE' | 'OTHER';
    crossClinicConsent: boolean;
    email?: string;
    /** "I accept the Terms of Service and have read the Privacy Notice" — required by the server. */
    acceptLegal: boolean;
    /** Optional ID document and next of kin. */
    identity?: PatientIdentity;
  }) {
    // No account yet: the phone is verified first (SMS code, or at the clinic).
    return request<{ pendingId: string; smsSent: boolean; message?: string }>('/patients/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  /** Step 2: confirms the phone. Returns a one-time token for step 3; no account yet. */
  verifySignup(pendingId: string, code: string) {
    return request<{ phoneVerified: true; pinSetupToken: string }>('/patients/register/verify', {
      method: 'POST',
      body: JSON.stringify({ pendingId, code }),
    });
  },

  /** Step 3, after the phone is verified: choose the PIN. Creates the account and logs in. */
  setSignupPin(pendingId: string, pinSetupToken: string, pin: string) {
    return request<PatientSession>('/patients/register/pin', { method: 'POST', body: JSON.stringify({ pendingId, pinSetupToken, pin }) });
  },

  resendSignupCode(pendingId: string) {
    return request<{ smsSent: boolean; message?: string }>('/patients/register/resend', { method: 'POST', body: JSON.stringify({ pendingId }) });
  },

  patientLogin(identifier: string, pin: string) {
    return request<PatientSession>('/patients/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, pin }),
    });
  },

  /** Real activity (typing, clicking): keeps the session from the inactivity logoff. */
  patientPingActivity() {
    return request<void>('/patients/activity', { method: 'POST' });
  },

  patientLogout() {
    return request<void>('/patients/logout', { method: 'POST' });
  },

  /** Permanently deletes the logged-in patient's account. Requires their PIN again. */
  // ---- Unpaid ACISI check-in fee ----
  getFees() {
    return request<FeeStatus>('/patients/fees');
  },

  payFees() {
    return request<{ checkInId: string; amountKes: number }>('/patients/fees/pay', { method: 'POST' });
  },

  // ---- SMS preference (Account tab) ----
  getSmsPreference() {
    return request<SmsPreference>('/patients/sms-preference');
  },

  setSmsPreference(smsOptOut: boolean) {
    return request<SmsPreference>('/patients/sms-preference', { method: 'PUT', body: JSON.stringify({ smsOptOut }) });
  },

  // ---- Sharing records with other clinics ----
  getSharing() {
    return request<SharingOverview>('/patients/sharing');
  },

  setSharing(allowSharing: boolean) {
    return request<SharingOverview>('/patients/sharing', { method: 'PUT', body: JSON.stringify({ allowSharing }) });
  },

  showSharingCode(requestId: string) {
    return request<{ code: string; expiresAt: string; clinicName: string }>(
      `/patients/sharing/requests/${encodeURIComponent(requestId)}/code`,
      { method: 'POST' },
    );
  },

  deletePatientAccount(pin: string) {
    return request<void>('/patients/account/delete', { method: 'POST', body: JSON.stringify({ pin }) });
  },

  patientMe() {
    return request<PatientSession>('/patients/me');
  },

  forgotPatientPin(identifier: string) {
    return request<{ message: string }>('/patients/forgot-pin', {
      method: 'POST',
      body: JSON.stringify({ identifier }),
    });
  },

  forgotStaffPin(staffCode: string) {
    return request<{ message: string }>('/staff/auth/forgot-pin', {
      method: 'POST',
      body: JSON.stringify({ staffCode }),
    });
  },

  resetStaffPin(staffCode: string, code: string, newPin: string) {
    return request<{ message: string }>('/staff/auth/reset-pin', {
      method: 'POST',
      body: JSON.stringify({ staffCode, code, newPin }),
    });
  },

  resetPatientPin(identifier: string, code: string, newPin: string) {
    return request<{ message: string }>('/patients/reset-pin', {
      method: 'POST',
      body: JSON.stringify({ identifier, code, newPin }),
    });
  },

  /** Starts a check-in, or hands back the patient's check-in already in progress at this clinic today (existing: true). */
  patientCheckIn(clinicId: string, departmentId: string, privacyNoticeAcknowledged: boolean, identity?: PatientIdentity) {
    return request<CheckInSummary & { existing: boolean }>('/patients/checkin', {
      method: 'POST',
      body: JSON.stringify({ clinicId, departmentId, privacyNoticeAcknowledged, identity }),
    });
  },

  /** Polled after the M-Pesa prompt is sent, until the check-in is PAID or FAILED. */
  getCheckIn(checkInId: string) {
    return request<CheckInSummary>(`/patients/checkin/${encodeURIComponent(checkInId)}`);
  },

  /** Sends the M-Pesa prompt for this check-in again (at most 3 times per check-in). */
  resendCheckInPrompt(checkInId: string) {
    return request<CheckInSummary>(`/patients/checkin/${encodeURIComponent(checkInId)}/resend-prompt`, { method: 'POST' });
  },

  /** The patient's own ID document and next of kin (null when not on file). */
  getPatientDetails() {
    return request<{ idType: PatientIdType | null; idNumber: string | null; nextOfKinName: string | null; nextOfKinPhone: string | null }>(
      '/patients/details',
    );
  },

  /** Whether checking in at this clinic needs the Privacy Notice checkbox (first check-in there, or a new notice version). */
  getCheckInPrivacyNotice(clinicId: string) {
    return request<{ acknowledgmentRequired: boolean; clinicName: string; version: string }>(
      `/patients/checkin/privacy-notice?clinicId=${encodeURIComponent(clinicId)}`,
    );
  },

  /** Whether the portal must ask the patient to accept the current Terms before anything else. */
  getPatientLegalStatus() {
    return request<{ termsAcceptanceRequired: boolean }>('/patients/legal');
  },

  acceptPatientTerms() {
    return request<{ termsAcceptanceRequired: boolean }>('/patients/legal/accept', { method: 'POST', body: JSON.stringify({ accept: true }) });
  },

  getPatientRecords() {
    return request<{ history: VisitHistoryEntry[] }>('/patients/records');
  },

  bookAppointment(clinicId: string, departmentId: string, scheduledFor: string) {
    return request<{ appointmentId: string; status: AppointmentStatus }>('/patients/appointments', {
      method: 'POST',
      body: JSON.stringify({ clinicId, departmentId, scheduledFor }),
    });
  },

  getMyAppointments() {
    return request<{ appointments: OwnAppointment[] }>('/patients/appointments');
  },

  cancelAppointment(appointmentId: string) {
    return request<{ appointmentId: string; status: AppointmentStatus }>(
      `/patients/appointments/${encodeURIComponent(appointmentId)}/cancel`,
      { method: 'POST' },
    );
  },

  /** Not a fetch — same-origin browser navigation already carries the session cookie, so this just builds the href for a plain download link. */
  recordDownloadUrl(encounterId: string) {
    return `/api/patients/records/${encodeURIComponent(encounterId)}/download`;
  },

  prescriptionPdfUrl(encounterId: string) {
    return `/api/patients/records/${encodeURIComponent(encounterId)}/prescription.pdf`;
  },

  allRecordsDownloadUrl() {
    return '/api/patients/records/download-all';
  },
};

export interface VisitHistoryEntry {
  encounterId: string;
  clinicName: string;
  departmentName: string;
  visitedAt: string;
  diagnosis: string | null;
  /** ICD-11 coded diagnoses (WHO code and title); empty for older visits. */
  diagnosisCodes?: { code: string; title: string }[];
  prescription: string | null;
  /** Signed lab results, shown once the visit is checked out. */
  labResults?: {
    testName: string;
    value: string | null;
    unit: string | null;
    flag: 'NORMAL' | 'ABNORMAL' | 'CRITICAL' | null;
    comment: string | null;
  }[];
  /** COMPLETE once front desk has checked the visit out. */
  visitStatus?: 'IN_PROGRESS' | 'COMPLETE';
  checkedOutAt?: string | null;
  doctorName?: string | null;
  prescriptionItems?: PrescriptionDrug[];
  prescriptionDownloadable?: boolean;
  prescriptionRef?: string | null;
  pharmacy?: { status: 'SENT_TO_PHARMACY' | 'DISPENSED' | 'PARTLY_DISPENSED'; sentAt: string; dispensedAt: string | null; note: string | null } | null;
}

export interface PrescriptionDrug {
  id: string;
  drugName: string;
  dose: string;
  route: string;
  frequency: string;
  duration: string | null;
  quantity: string | null;
  instructions: string | null;
  text: string;
  dispenseStatus: string | null;
}
