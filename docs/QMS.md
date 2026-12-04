# ACISI QMS (queue management)

The queue on its own, for hospitals that keep their own records system, or
inside a full ACISI clinic. No TV, speakers or kiosk: patients follow the
queue on their own phone (SMS and a live page). Setup and deploy:
`deploy/RUNBOOK.md`, "ACISI QMS: queue management".

## The flow

1. **Ticket.** Front desk: Queue board → New ticket (phone optional,
   Priority goes to the front). Or the patient scans the QR poster
   (`acisi.co.ke/join/<code>`) on their own phone. Numbers restart at 001
   each day. The patient gets an SMS with the number and a link to the
   live page `acisi.co.ke/q/<code>`.
2. **Call.** Staff work from My desk: choose their line and desk name, press
   **Call next patient**. Order: patients sent back to this staff member
   ("Come back to me"), then Priority, then first come first served. The
   patient gets "please go to Room 2 now"; their page turns green and the
   phone vibrates. One reminder SMS after 5 minutes.
3. **Next step.** **Done** sends the patient to the service point's "Then"
   (set in Queue setup), or finishes the visit when there is none. **Send
   somewhere else** picks any line, with "Come back to me" for lab-and-
   return. Also: Call again, Not ready (back to their place), Not here
   (no-show; the front desk can bring them back to the front).
4. **Finish.** The patient gets a feedback link (same live page): 1-5 stars,
   tick boxes for what could be better, an optional comment. Open 7 days,
   once per ticket.

Staff marked On break or Away: patients in that line see "nobody is
serving this line right now". Front desk can move a whole line (a room
closed).

## Analysis (fixed rules, no AI): `src/qms/reportService.ts`, `alertService.ts`

- **Same-day alerts** (Queue alerts): a line with nobody called for 20
  minutes; a wait over 90 minutes; a no-show after 60+ minutes; a rating
  of 1-2; warning words in a comment (English and Kiswahili list in
  `src/qms/constants.ts`); 3 low ratings from one service point within an
  hour.
- **Report** (Queue reports): per service point served, no-shows, average
  and median wait, time with staff, rating, and rating by wait band
  (0-15, 15-30, 30-60, 60+ min). Findings in plain words, only with at
  least 10 answers per group: where ratings drop with the wait, low
  ratings whatever the wait, bad hours, the top reason in low ratings.
- **Weekly summary**: compared with the week before; SMS to the clinic's
  admins on Monday morning and on screen.

## Data

A ticket holds a number, the service points and times, and optionally a
phone number (encrypted, deleted the next day). Feedback holds the
rating, ticks and comment (encrypted), linked to the ticket, not to a
person. Queue-only clinics' staff can reach only `/api/staff/(auth|legal|
qms|clinic)`; everything else answers 403 `QMS_ONLY`.
