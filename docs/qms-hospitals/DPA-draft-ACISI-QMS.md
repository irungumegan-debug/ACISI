# Data Processing Agreement: ACISI QMS (DRAFT)

> **Draft for legal review. Not legal advice and not ready to sign.**
> Prepared from what ACISI QMS actually does (code on branch
> `claude/clever-carson-rnr0dz`, 25 December 2026, and DPIA v1.9 section
> 2.8). Every `[ ]` is a blank for the owner or a lawyer to fill; nothing
> in a blank has been agreed. Have it checked by an advocate before it
> goes to a hospital.

**Between**

1. **[Hospital's legal name]**, [registration number], of [address]
   ("the Hospital", the **data controller**); and
2. **ACISI Healthcare** (business name registration BN-L3SMWLDM), of
   [address] ("ACISI", the **data processor**).

**Date:** [ ]  **Linked agreement:** [the ACISI QMS service agreement / order form of [date]]

## 1. Purpose and law

1.1 The Hospital uses ACISI QMS, ACISI's queue management service, for
its own patients. ACISI processes personal data for that purpose only, on
the Hospital's behalf, as its data processor under the Data Protection
Act, 2019 (in particular sections 41 and 42) and the Data Protection
(General) Regulations, 2021.

1.2 If this Agreement and the service agreement disagree about personal
data, this Agreement wins.

## 2. What is processed (details in Annex 1)

2.1 **Subject matter:** issuing and calling queue tickets, the
waiting-room screen, SMS to patients about their place in the queue,
feedback after the visit, the queue reports, and, only if the Hospital
switches them on, the connection to the Hospital's own system (API and
webhooks) and staff sign-in with the Hospital's work accounts.

2.2 **Duration:** from signature until the service ends and the data is
returned or deleted under clause 10.

## 3. The Hospital's instructions

3.1 ACISI processes the data only on the Hospital's documented
instructions. This Agreement, the service settings the Hospital's
administrators choose in ACISI (lines, desks, SMS, check in from home,
feedback, keys, webhook addresses, sign-in settings) and written
instructions from [named Hospital contact] are the instructions.

3.2 ACISI tells the Hospital promptly if it believes an instruction
breaks the law, and may refuse to follow it until it is confirmed or
changed.

3.3 ACISI does not use the Hospital's data for its own purposes, does not
sell it, and does not use patients' phone numbers for marketing.

## 4. Confidentiality

Everyone at ACISI with access to the data is bound by confidentiality
(ACISI's Confidentiality Undertaking) and sees only what their work
needs.

## 5. Security (details in Annex 2)

ACISI keeps the technical and organisational measures in Annex 2 and
does not lower them during this Agreement. ACISI may improve them.

## 6. Sub-processors (Annex 3)

6.1 The Hospital agrees to the sub-processors in Annex 3.

6.2 ACISI gives the Hospital [ ] days' written notice before adding or
replacing a sub-processor; the Hospital may object on reasonable data
protection grounds within that time, and the parties then discuss in
good faith; [what happens if they cannot agree: ].

6.3 ACISI puts data protection terms on each sub-processor no weaker
than this Agreement, and stays responsible to the Hospital for them.

6.4 The Hospital's own identity provider (Microsoft or Google), if it
chooses work-account sign-in, and the Hospital's own systems that receive
webhooks, are **the Hospital's** providers and systems, not ACISI's
sub-processors.

## 7. Where the data is

Personal data is stored on ACISI's servers in Kenya (Annex 3). ACISI does
not transfer it outside Kenya without the Hospital's prior written
consent and the safeguards the Act requires. **Note for the reviewer:**
written confirmation from Mobile Sasa of where SMS content is processed
and stored is still awaited (DPIA action A6); settle this before
signing.

## 8. Helping the Hospital

8.1 **Patients' rights:** ACISI passes on to the Hospital, within [ ]
working days, any request from a patient about the Hospital's queue data,
and helps the Hospital answer it (for example finding or deleting a
ticket's phone number or feedback).

8.2 **Breaches:** ACISI tells the Hospital without undue delay, and in
any case within **48 hours**, of becoming aware of a personal data breach
affecting the Hospital's data (as in ACISI's breach procedure), with what
is known then and more as it is found, so the Hospital can notify the
ODPC within 72 hours where required.

8.3 **DPIAs and the ODPC:** ACISI gives the Hospital the information it
reasonably needs for its own DPIA or for questions from the ODPC.

## 9. Records and audits

9.1 ACISI keeps a record of the processing it does for the Hospital, and
an audit trail of staff actions (who called, moved, finished or cancelled
which ticket; key, webhook and sign-in setting changes), kept as in Annex 1.

9.2 The Hospital may audit ACISI's compliance once a year, or after a
breach, on [ ] days' notice, at its own cost, without access to other
clients' data. ACISI may first offer recent test reports (for example
its penetration test summary).

## 10. End of the service

Within [ ] days after the service ends, ACISI, as the Hospital chooses,
returns the Hospital's queue reports and feedback in [format: CSV], and
then deletes the Hospital's personal data, including from backups as
they expire (backups are kept [14] days), except what the law requires
ACISI to keep. ACISI confirms deletion in writing.

## 11. Liability, term and law

11.1 Liability: [to be drafted by the advocate, consistent with the
service agreement].

11.2 This Agreement is governed by the laws of Kenya. Disputes: [courts
of Kenya / mediation first / ].

## Signatures

| | Hospital | ACISI Healthcare |
|---|---|---|
| Name | [ ] | Megan Irungu |
| Title | [ ] | Founder and Data Protection Officer |
| Signature | | |
| Date | [ ] | [ ] |

---

## Annex 1: Data, people and how long

| | |
|---|---|
| **People** | The Hospital's patients who take a queue ticket (including children brought by a parent or guardian, if the Hospital's queue serves them); the Hospital's staff who use ACISI QMS |
| **Patients: ticket** | Ticket number, the rooms and times of the visit, priority flag, how the ticket was made (desk, QR poster, from home, the Hospital's system). Optionally the patient's **phone number** (for SMS and checking in from home). Optionally the Hospital's own **visit reference** (when the Hospital's system makes the ticket). No names, no diagnosis, no health record |
| **Patients: feedback** | Rating of the visit and of each room, ticks (for example "waiting time"), "did you get the help you came for", "would you recommend", an optional comment and "add more" text. Linked to the ticket, not to a name |
| **Staff** | Name, role, phone, staff ID, optional work email; PIN as a hash only; authenticator secret encrypted; if work-account sign-in is used, the account's ID at the Hospital's provider |
| **SMS content** | Ticket number, room ("please go to Room 2"), "you are next", the feedback link. Never a diagnosis |
| **Kept for** | Phone number and visit reference: **deleted the day after the visit** (automatic, hourly). Ticket records without them, and feedback: [ ] (to agree; used for the Hospital's queue reports). Staff accounts: while active and [12 months] after. Audit trail: [7 years, as ACISI's general policy / to agree]. SMS logs: [12 months] |

## Annex 2: Security measures (as built, 25 December 2026)

- HTTPS only (TLS 1.2/1.3, HSTS); strict browser security headers.
- Server in Kenya; SSH by key only, no root login, firewall, fail2ban,
  automatic security updates.
- Phone numbers on tickets, feedback comments, the Hospital's visit
  reference, webhook signing secrets and sign-in client secrets
  **encrypted at rest** (AES-256-GCM); API keys stored only as a hash.
- Staff log in with their own account; lockout after wrong PINs;
  logoff after 15 minutes without activity; multi-factor login
  (authenticator app) for administrators and doctors; PINs reset only by
  an administrator.
- A queue-only Hospital's staff can reach only the queue, settings and
  their own login: no other ACISI pages.
- Each Hospital sees only its own data; the waiting-room screen shows
  numbers and rooms only.
- Audit trail append-only and hash-chained: any change is detectable.
- Webhooks: https only, to public addresses only (local and private
  addresses refused, also when connecting), signed (HMAC-SHA256), no
  phone numbers in them.
- Nightly encrypted backups, kept 14 days; restore tested (DR Test
  Report). Off-server copy in Nairobi: [being set up; DPIA action A3].
- Uptime check every minute with SMS alert to ACISI: [built; DPIA
  action A4, open until installed].
- Internal penetration test and vulnerability assessment, 29 November
  2026, no critical findings. The queue API, webhooks and work-account
  sign-in are to be included in the next test (DPIA action A16).

## Annex 3: Sub-processors

| Sub-processor | What it does | What data | Where |
|---|---|---|---|
| HostAfrica | Hosts ACISI's server | All ACISI QMS data | Nairobi, Kenya |
| Mobile Sasa | Sends the SMS | Patient's phone number and the SMS text | Kenyan company; [written confirmation of where content is processed: awaited, A6] |
| Angani | Second server: uptime check now, encrypted backup copies later | Uptime check: no Hospital data. Backups: encrypted before they leave the main server | Nairobi, Kenya |
| [Safaricom] | [Only if the Hospital's patients pay ACISI fees by M-Pesa: not used by ACISI QMS today; remove if not needed] | | Kenya |
