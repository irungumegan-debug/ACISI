# ACISI

USSD-first clinic management platform for small clinics in Kenya. See
`README.md` for setup and `docs/ARCHITECTURE.md` for the system design.

## Planned features

- **Outpatient first (owner, 24 Nov 2026):** ACISI is an outpatient system;
  inpatient care (admission, wards, beds, discharge) comes later. On the DHA
  portal, leave inpatient components unticked; documents describe ACISI as
  outpatient.

- **USSD check-in:** planned for Dec 2026 / early 2027. When live, add the
  USSD code to the walk-in invite SMS (see invite template:
  `buildWalkInInviteSms` in `src/services/smsTemplates.ts`).
- **Remote check-in is free for now (owner, 1 Dec 2026):** no check-in fee
  until patients are used to ACISI; the fee comes back later. Server switch
  `CHECKIN_FEE_ENABLED`, off by default: remote check-in is `NO_FEE`, KES 0,
  no M-Pesa prompt, nothing owed, no restrictions. Keep the fee code; don't
  delete it. Terms of Service updated 1 Dec 2026 (version 2026-12-01:
  "Checking in is free", refunds kept for fees paid before). Before
  switching back on: update the Terms again, SMS/portal notice to patients,
  30 days' notice to clinics (runbook "Remote check-in fee: off / on").
  Privacy Notice still describes the fee (owner chose to leave it; it
  over-describes, and changing it means DPIA/ODPC/DHA updates).
- **ACISI check-in fee on live M-Pesa: confirmed working 20 Nov 2026**
  (owner paid a real STK prompt from their phone; payment showed on
  acisi.co.ke). Production Daraja, Buy Goods till (runbook "Switching ACISI's
  M-Pesa to production"). Note: clinic checkout prompts switch off on a
  production server (`clinicStkConfigured`), so clinic checkout M-Pesa is
  cash/manual until the item below is done.
- **Clinic checkout payments (live):** Go live with M-Pesa STK push per clinic
  (production Daraja credentials or a payment provider like
  IntaSend/Pesapal/Paystack), and add live card payments. Currently sandbox
  only. (See `src/mpesa/clinicStk.ts`; `CLINIC_MPESA_ENV` only allows
  `sandbox` today.)

- **Launch 8 Jan 2027 is ACISI QMS only (owner, 29 Dec 2026):** ACISI
  Healthcare to be switched off and shown "coming soon"; separate QMS and
  Healthcare (plan and open questions in docs/testing/launch-2027-01-08.md).
  Consultations may be signed with no medicine (owner, 29 Dec). SMS log lines
  mask phones to first 2 + last 2 digits. SMS: Safaricom only for now; first
  thing after Strathmore pays: Airtel sender ID. Telkom not planned.
  DHA certification is for ACISI Healthcare only, not ACISI QMS (owner,
  1 Jan 2027): DHA gaps (G2-G4, G8) don't block QMS. Data protection
  (ODPC) still applies to QMS (phone numbers). Healthcare shows "Coming
  soon" on the home page (PR #90, live 1 Jan). Jangwani demo to be made
  queue-only (owner site). QMS free trial: 2 weeks (not built yet).
- **SMS provider: Mobile Sasa, live and confirmed working 23 Nov 2026**
  (PR #69 merged and deployed, token on the server; owner received the test
  SMS and a real OTP from "ACISI" and used it). Sender ID approved on
  Safaricom only. `src/services/mobileSasaClient.ts`, used by
  `sendSms` whenever `MOBILESASA_API_TOKEN` is set on the server (Africa's
  Talking kept for USSD). Non-Safaricom numbers are not tried
  (`MOBILESASA_SAFARICOM_ONLY`, default true); screens explain and offer the
  fallback (runbook "Switching SMS to Mobile Sasa"). Still to do (owner): confirm where Mobile
  Sasa stores message content (must stay in Kenya) and update the Privacy
  Notice, DPIA and ODPC records for the new processor; then optionally
  `STAFF_MFA_SMS_ENABLED=true`.
- **Staff PIN reset by clinic admin only (owner, 23 Nov 2026):** staff and
  doctors can't reset their own PIN by SMS; the clinic admin does it (Settings
  → Staff → Reset PIN). An admin's PIN: another admin of the clinic, else the
  owner with `npm run reset-staff-pin` (runbook "Resetting a staff PIN").
  Patients keep the SMS reset.
- **At least 2 admins per clinic (owner, 23 Nov 2026):** `MIN_CLINIC_ADMINS`.
  Reminder banner while a clinic has 1. Deactivating an admin is allowed
  down to 1 (owner: someone fired must lose access at once); only the last
  admin can't be deactivated. "Make admin" (`makeStaffAdmin`) promotes front desk / clinician / lab
  staff, never doctors (one role per account). Invite-code signup can't
  choose ADMIN, on purpose.
- **Multi-factor login (authenticator app), built 20 Nov 2026:** admins and
  doctors use an authenticator app (TOTP, `src/utils/totp.ts`,
  `src/services/staffMfaService.ts`); needs no SMS. Live only once deployed
  AND `STAFF_MFA_ENABLED=true` on the server (runbook "Turning on
  multi-factor login"). `STAFF_MFA_ENABLED=true` set on the server 24 Nov
  2026. Owner, 24 Nov: setup moved out of the login screen into Settings →
  Multi-factor login (doctors get a Settings page with just that); until set
  up, PIN-only login plus a reminder banner; once set up, the code is
  always asked. Owner confirmed it working 24 Nov 2026: DHA box ticked,
  DPIA action A2 done (v1.4).
  Owner, 29 Nov 2026 (pen test PT-03): 14-day deadline (`MFA_SETUP_GRACE_DAYS`;
  existing accounts by 15 Dec 2026); after it, PIN login still works but
  the server allows only Settings → Multi-factor login until set up.
  Owner password minimum raised to 12 (PT-01); owner-console MFA still to build.
- **Audit trail kept 7 years (owner, 29 Nov 2026)**, like the records it
  tracks: Privacy Notice 2026-11-29, DPIA v1.7, Audit Trail Specification
  v1.2 all say so. Automatic deletion is gap G7 (Q2 2027).
- **Patients can turn service SMS off in the portal** (Account tab, "SMS
  messages", `smsOptOut`), as the Privacy Notice promises (owner, 29 Nov 2026).
- **Security tests 29 Nov 2026:** internal pen test + vulnerability
  assessment, no critical findings; reports DHA-PTR / DHA-VAR-ACISI-2026-001
  (not in the repo; evidence zip in Drive "02 Test and DR records").

- **Pharmacy (built 3 Dec 2026, on branch until deployed):** follows the lab
  pattern: `PHARMACIST` staff role (invite-code signup, like
  `LAB_TECHNICIAN`), per-clinic switch `Clinic.pharmacyEnabled` (Settings →
  Pharmacy, off by default; off = checkout unchanged). Front desk "Send to
  pharmacy" at checkout → pharmacy queue → dispensed / partly dispensed
  (`src/services/pharmacyService.ts`). Patient's "Download prescription
  (PDF)" with a reference `RX-XXXX-XXXX` the issuing clinic can verify
  (`src/services/prescriptionDocument.ts`). DPIA v1.8 (3 Dec 2026) covers
  it (pharmacist role, R14/R15, actions A10-A12; DPO still to sign). Not
  yet in the Privacy Notice or ODPC record. The submitted DHA answers stay
  as submitted (re-upload only if DHA asks). Don't switch it on
  for a clinic until A10 (staff guidance on reference checks) and A11
  (Privacy Notice + ODPC record) are done.
- **QMS joined to ACISI visits + waiting-room screen (owner, 6 Dec 2026,
  on branch until deployed):** owner's flow diagram: remote check-in or
  walk-in -> waiting queue -> called (screen, chime, SMS) -> consultation
  (doctor's Call next) -> lab / pharmacy / billing with the same ticket ->
  exit and feedback. `src/qms/visitTicket.ts` (one ticket per visit, moves
  with the visit), `src/qms/screenService.ts` + web `/screen/<code>`
  (numbers and rooms only). Check-in fee box stays "free for now"; USSD
  joins the same flow when it goes live. docs/QMS.md "ACISI clinics: one
  ticket for the whole visit". Before switching the queue on for a full
  ACISI clinic: check the Privacy Notice/DPIA describe queue SMS and the
  phone number copied onto the ticket (deleted next day).
- **Ideas for later (owner, 1 Dec 2026), not started:**
  - SHA claims: no more work until DHA replies (see the SHA item below).
  - Record transfer to non-ACISI clinics: an add-on so a patient's record
    can go to a clinic that doesn't use ACISI (idea, needs defining; needs
    patient consent and Privacy Notice/DPIA/ODPC updates first).
  - Power cuts: ACISI's server is in a data centre (HostAfrica, Kenya), so
    it keeps running; clinics need 2-3 hours for their own router and
    devices (router UPS, phones on mobile data). Possibly a clinic guide or
    an offline mode for the front desk later.
  - Maternity (antenatal/postnatal): after universities are onboarded and
    clinics start. Inpatient delivery stays out (outpatient first).
  - Child immunisation tracking for mothers (KEPI schedule, reminders):
    idea, pairs with maternity. Children are under 18, so the under-18
    check and data-protection documents must cover it first.
- **SHA claims: optional add-on, kept OFF (owner, 26 Nov 2026).** Not part
  of ACISI's core. Two switches, both off by default: server `SHA_ENABLED`
  (off: /api/staff/sha/* not mounted, 404, like USSD) and per clinic
  `Clinic.shaAddonEnabled` (only the ACISI owner, owner site → clinic → "SHA
  claims add-on"). `requireShaAddon` (src/hie/shaAddon.ts) runs first in every
  SHA service call, so no patient data goes to SHA while either is off; new
  SHA code must call it too. Owner's rules: (1) keep it off; (2) expect
  rework: built from DHA's published docs (hie-docs.dha.go.ke/docs/claims)
  without an onboarded/certified-vendor sandbox, and SHA's rules changed
  several times in 2026; (3) keep it OUT of the DHA and ODPC paperwork:
  those describe only what ACISI does today; if DHA asks, SHA claims is
  "not active" (never add SHA to the Privacy Notice, DPIA, ODPC record or
  DHA answers unless the owner decides to switch it on); (4) never let it
  delay DHA certification or the 8 Jan 2027 launch: build more only once
  those are on track, or in quiet gaps. Built so far: phase 1 eligibility
  (src/hie/shaEligibility.ts, patient page "SHA cover" row) and start-visit
  consent (src/hie/shaVisit.ts, table sha_visits, "SHA visit" card on
  Vitals/checkout; OTP path only; consent token encrypted). Coverage words
  undocumented: only active/eligible/covered count as covered. Later plan:
  2 services/tariffs, 3 billing+claims, 4 outpatient preauths, 5 status,
  resubmission, remittance.
  ODPC answered 25 Nov 08:36 (Ian, 020 780 1800): founder of a sole
  proprietorship may be DPO and carry out the DPIA (recorded in the Drive log).
  Still pending: DHA/Samuel Q9 (does DHA require a separate qualified
  assessor?). If DHA says yes: independent assessor via Strathmore CIPIT.

## Compliance documents

- **DHA records (owner, 24 Nov 2026): keep every record DHA may ask for.**
  Google Drive folder "ACISI DHA Certification Records" (acisi.help@gmail.com,
  id 1OrrtCTft7aSsL5QY5DzeF0YHNITYD29R): "00 ACISI DHA records log" (Google
  Doc: submission, documents, every test with date and result, recurring
  checks, incidents), "01 Submitted documents (24 Nov 2026)" (12 PDFs + 7
  Word), "02 Test and DR records" (acisi-dr-tests.sh and test outputs).
  After every test, deploy-relevant change or DHA contact: add a dated line
  to the log and update the affected document there. Never leave a blank
  field in a DHA document: write the result, or "Test needed" plus the test.
  Submitted documents can't be withdrawn (owner, 3 Dec 2026): the 24 Nov
  submission stays as it is. Later changes (e.g. DPIA v1.8, pharmacy) go
  into the working copies and the log only; re-upload to DHA only when DHA
  asks for it. Never suggest withdrawing or resubmitting on our own.
  24 Nov 12:47 EAT: owner ran acisi-dr-tests.sh, all PASS (encryption verify,
  settings restore, file restore with 0 files as none uploaded yet, SC-02 back
  in 13 s); recorded in the log, Backup Policy and DR Test Report. Old copies
  go to "Superseded versions" (never deleted). Tabletops 24 Nov: SC-03
  PARTIAL (no off-server copy, SMS runs on the same server), SC-04 PASS with
  findings (power-off located 24 Nov; ransom policy decided 24 Nov:
  never pay, Incident Response Plan v1.1 section 7). 24 Nov 13:35: manual encrypted copy of the 12:47 backups on the
  owner's computer (Documents\ACISI-backups); G5 open until automatic.
  Still to do: automatic off-server backup to the second VM at Angani,
  Nairobi, 'Acisi-Healthcare' 102.221.32.220, custom SSH port (not 22;
  Angani ticket ANG-022788). Built 4 Dec 2026: deploy/backup/offsite-copy.sh
  (nightly hook, add-only key) + deploy/backup/angani/setup-receiver.sh
  (write-only rrsync, root-only vault, 35-day retention, 26 h staleness
  warning); runbook "Off-server backup copy (Angani)". 4 Dec: Angani reset
  the root password (their staff logged in to verify); owner changed it the
  same day in the Angani console. Checked: logins only megan (from the main
  server and the owner's own IP) and Angani's setup on 25 Nov; SSH is the
  only listening service; PermitRootLogin no; admin login is `megan`
  (console keyboard can't type "|"), in sudo; Ubuntu 24.04.5.
  PasswordAuthentication yes: switch to key-only once key login is
  confirmed from the main server (then install the 7 security updates).
  Not yet installed or copying, G5 stays open until the first copy
  is verified; full rebuild + DR failover by 31 Dec 2026.

- **Patient address / residence is NOT collected** (owner, 21 Nov 2026): not in
  the Privacy Notice, DPIA or ODPC registration; no GPS. Never add address or
  location fields for patients without the owner first updating those. The
  DHA "Residence/Address" box stays unticked.

- **DPIA (Data Protection Impact Assessment), 13 Nov 2026:**
  `docs/compliance/DPIA-2026-11-13.md`. Show it in full whenever the owner
  asks for "the DPIA" or "the DPI report". Update it (new version and date)
  when an action in its section 6 is completed.
- **DHA self-attestation** (draft reference DHS-1793019691629-GXVFAJJTJ, not yet
  submitted or paid). Answers must be checked against the code, never assumed.
  Done 14 Nov 2026 (on branch, deploy with the runbook "DHA fixes" release):
  tamper-resistant audit log, 15-min inactivity logoff, under-18 check,
  AES-256-GCM encryption at rest (fields + files); multi-factor login for
  admins and doctors (authenticator app since 20 Nov; off until
  STAFF_MFA_ENABLED=true, see runbook).
  ICD-11 coded diagnoses done 14 Nov (WHO MMS 2025-01 bundled in
  src/assets/icd11/, doctors must pick 1-5 codes; FHIR Condition coded).
  Owner considered making ICD-11 optional (23 Nov) and decided to keep it
  required: notifiable-disease alerts and IDSR/MOH 505 reports depend on
  the codes, and the DHA answers say it is required.
  Notifiable-disease alerts + weekly summary built 14 Nov
  (src/services/notifiableDiseases.ts), list from the IDSR Technical
  Guidelines 3rd ed. (2022) Table 5 + MOH 505 form (owner uploaded the PDFs).
  Open items: checklist section "To confirm" (docs/testing/manual-test-checklist.md).
  Structured prescriptions + allergy warning built 14 Nov (DHA ePrescription
  IG codes in src/assets/dha/). DHA FHIR guides (Kenya Core 1.0.0, Patient
  Summary 0.1.0, ePrescription 0.1.0) download from fhir.dha.go.ke/ig/...
  /package.tgz (host now allowed in the ACISI environment). HIE: public API
  docs at hie-docs.dha.go.ke. Sandbox (AfyaConnect) credentials appear on the
  DHA portal's "HIE sandbox" page automatically once the attestation is
  submitted and the application fee paid (seen 21 Nov 2026); UAT booking via
  afyaconnect.dha@gmail.com (interoperability@dha.go.ke bounces). Score at
  submission time: 76% (owner, 21 Nov). Plan and API summary:
  docs/compliance/HIE-integration-plan.md (hosts hie-docs, ilm-dev and
  hie-test .dha.go.ke allowed in the ACISI environment). Steps 1-4 built
  20 Nov (src/hie/, src/dashboard/hie.ts, console "National HIE" page; off
  until HIE_ENABLED=true with DHA's credentials, runbook "Connecting to the
  national HIE"). Steps 5-8 (Shared Health Record: consent per visit, send at
  checkout via queue hie-shr-send, doctor reads other facilities' records,
  close visit) built 20 Nov in src/hie/shr*.ts. Owner has no facility codes yet: admins find the clinic by
  name or MFL code on that page.
  Routine reports (monthly/quarterly/annual, IDSR monthly table) and public
  health events (event-based surveillance, fill MOH 505 event and death rows)
  built 14 Nov (src/services/{routineReportService,publicHealthEventService}.ts).
  20 Nov 2026: DHA never replied (interoperability@dha.go.ke bounces; no
  answer from raymondbett@dha.go.ke), so the owner is submitting without
  their answers. Final answer sheet, with open items declared as gaps G1-G9:
  docs/compliance/DHA-self-attestation-answers-2026-11-24.md (final, replaces
  the 20 Nov sheet; MFA ticked; DPIA v1.6 26 Nov: restore test date 24 Nov). The documents the owner
  uploads (12: 7 DHA-template Word files + PDFs, Privacy Policy, DPIA, Security
  Policy, Incident Response Plan, User Manual) are NOT kept in the repo (owner,
  24 Nov): 22 Nov originals on branch claude/focused-cori-macx3n; 24 Nov updates
  (MFA live, PIN reset by admin) were sent to the owner as files. After
  certification, if DHA ever answers: automatic IDSR/KHIS submission (G3) and
  connecting the FHIR interface (src/fhir/, /fhir/r4) to the HIE (G2).
  Goal (owner, 20 Nov): raise the attestation score from ~53% to at least 70%
  ("ready to launch"). Owner pasted sections 3, 4 and 6 (not yet 1, 2, 5, 7).
  Built 20-21 Nov for them: service orders, vital signs + warnings, problem
  list, critical lab alerts, quality measures, fuller visit record + care
  plan, family history, dispensing, on-screen surveillance banner,
  IHR flag, emailed SCDSC reports, LOINC lab codes. What to tick once
  deployed: sections 3-6 of docs/compliance/DHA-self-attestation-answers-2026-11-24.md.
  Score estimate (formula reverse-engineered from section 4: component on =
  half, feature share = half, "Required" components weigh double): ~70-75%
  overall; the HIE critical gap needs DHA credentials regardless.
