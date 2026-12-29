# ACISI QMS (queue management)

The queue on its own, for hospitals that keep their own records system, or
inside a full ACISI clinic. Patients follow the queue on their own phone
(SMS and a live page); an optional waiting-room screen (any TV or tablet)
shows calls with a chime. No speakers or kiosk needed. Setup and deploy:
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
   (no-show; the front desk can bring them back: after the next 2
   patients who can be called, `QMS_BRING_BACK_AFTER`; at the end of the
   line if fewer are waiting).
4. **Finish.** The patient gets a feedback link (same live page). Open 7
   days, once per ticket. The form asks, for **each room the patient was
   called to** (at most 6, in visit order): 1-5 stars, "What went well?"
   and "What could be better?" (tick boxes that depend on the room type,
   below). Then for the whole visit: 1-5 stars (required), "Did you get
   the help you came for?" (Yes / Partly / No), "How likely are you to
   recommend this clinic?" (0-10) and an optional comment. English and
   Kiswahili.
   After sending, **Add more feedback** on the same page: once, while
   feedback is open (7 days), up to 1000 characters, encrypted; warning
   words raise the same alert. The admin sees it under Feedback as "Added
   later".

## ACISI clinics: one ticket for the whole visit

In a full ACISI clinic with the queue on (not queue-only), every visit gets
one QMS ticket and the same number follows the patient from room to room.
Code: `src/qms/visitTicket.ts` (never blocks or undoes clinical work).

```mermaid
flowchart TD
  R["Remote check-in<br/>web link (USSD when live)"] --> F["Check-in fee<br/>free for now (CHECKIN_FEE_ENABLED off)"]
  F --> P["Pending arrival<br/>live position, 'leave now' SMS"]
  P --> A["Arrive at clinic<br/>scan door QR or desk taps Arrived"]
  W["Walk-in<br/>front desk adds patient"] --> Q
  A --> Q["Waiting queue<br/>live position for everyone"]
  Q --> C["Called<br/>screen, chime and SMS"]
  C -. "Not here" .-> N["Not here yet<br/>no-show; desk can bring back"]
  C --> D["Consultation<br/>doctor taps Call next"]
  D --> L["Lab<br/>same ticket moves on"]
  D --> PH["Pharmacy<br/>same ticket moves on"]
  D --> B["Billing<br/>clinic's own till"]
  L --> D
  L --> X
  PH --> X["Exit and feedback<br/>SMS rating, dashboard data"]
  B --> X
```

| The visit | The ticket |
|---|---|
| Starts: walk-in, or staff checking in a booking | Doctor line, at the clinic |
| Starts: check-in from the portal (or USSD once live) | Doctor line, **on the way** (called only once arrived: poster scan or desk "Arrived"); "leave now" when the wait reaches 30 min (`QMS_VISIT_DEFAULT_TRAVEL_MINUTES`) |
| Doctor presses **Call next** or opens a waiting patient | Called to the doctor's room (screen, chime, SMS). Call next skips patients on the way and "Not here" |
| Doctor presses **Not here** | No-show (front desk: Bring back); the visit waits again |
| Lab tests requested / results signed | Lab line / back to the Doctor line |
| Lab opens the order | Called to the lab |
| Consultation signed | Cashier line (Reception if no Cashier line); Pharmacy line while a prescription is with the pharmacy |
| Front desk opens checkout / pharmacy opens the order | Called to the cashier / pharmacy |
| Checked out (and medicines given, if sent) | Done: feedback SMS |

Set up lines with these room types: Doctor, Lab, Pharmacy, Cashier. A
step with no line of its type leaves the ticket where it is. Doctors name
their room on their queue page ("Room 2"); until then patients are called
to the doctor's name. The patient's phone goes on the ticket unless they
said they don't want SMS; the visit's own "nearly next" SMS is then left to
the queue. The ticket's link to the visit is cleared when it closes (and
at the end of the day), so feedback can't be traced to the patient.

## Waiting-room screen

Queue setup → Waiting-room screen: a short link (`acisi.co.ke/tv/<code>`,
6 characters, easy to type on a TV remote; older 12-character
`/screen/` links still work, "New link" makes a short one) to
open on a TV, tablet or laptop. Shows each call big ("047 → Room 2") with a
chime, earlier calls, and how many wait per line. Ticket numbers and room
names only, never names. Tap once to switch the sound on (browsers need
it). "New link" stops old screens. Code: `src/qms/screenService.ts`,
`web/src/pages/queue/QueueScreenPage.tsx`.

**Spoken calls** (same card, "Spoken calls": Off / On, English; off by
default): after the chime the screen says "Ticket number 47, please go to
Triage 1", using the desk name the staff member set on their queue desk.
Number and room only, never a name. It uses the device's own voice (the
browser's speech; no sound files, nothing sent anywhere). On the tap that
switches sound on it says "Sound is on" as a test. Where the device can't
speak, chime only, with a small note. Open screens pick a change up within
seconds. Owner, 21 Dec 2026: English only on the screen and in the voice.

The screen is not mirrored from a desk: each TV opens the screen link
itself (smart TV browser, or a streaming stick in the TV) over Wi-Fi, and
every TV on the link shows the same calls. With several TVs in one room,
let one speak and mute the rest (they poll separately, so voices would echo).

![Waiting-room screen](qms-waiting-room-screen.png)

## Check in from home

Off until the clinic admin switches it on (Queue setup → Check in from
home: on/off, opening hours, most per day, the link and its QR code).
Code: `src/qms/remoteService.ts`.

1. **Join.** The clinic shares `acisi.co.ke/r/<code>` (WhatsApp, website,
   flyers; never on the wall inside). The patient enters a phone number and
   their travel time (15 / 30 / 45 min, 1 / 1.5 hours). No location is
   asked. The number and live link come **only by SMS**, so a made-up
   number gets nothing; SMS reaches Safaricom numbers only for now, so
   other numbers are refused with "take a ticket at the clinic". Refused
   too: outside the hours, over the daily limit, a second open ticket for
   the same number. If the SMS fails, the ticket is cancelled.
2. **Place held.** The ticket joins the first line in joining order, like
   everyone else, marked **On the way** (Queue board). Staff never call it
   while on the way: Call next passes it over without moving it.
3. **Leave now.** When the estimated wait (people ahead × the room's usual
   time per patient over 7 days, else 10 min, shared between the staff
   serving) is no more than their travel time, one SMS: "please leave now".
4. **Arrive.** At the entrance they scan the QR poster with the same phone
   (the ticket is remembered on it), or type their phone number on the
   poster page ("Checked in from home?"), or the front desk presses
   **Arrived**. Only the poster on the clinic's wall leads there, so the
   scan proves they are there. From then they are called in their place.
5. **Grace.** When Call next passes over a patient still on the way, their
   turn has come: one SMS "your turn now", and 10 minutes
   (`QMS_REMOTE_GRACE_MINUTES`). Not arrived by then: the ticket ends
   ("did not arrive", SMS). The front desk can bring them back. With
   nobody at the clinic to call, only the first patient on the way is
   told.

Waits in the reports and the long-wait alerts start when a patient from
home arrives, not when they joined. Reports count how many checked in from
home, arrived, and did not come in time.

Staff marked On break or Away: patients in that line see "nobody is
serving this line right now". Front desk can move a whole line (a room
closed).

## Room types and what patients are asked

Each service point has a room type (Queue setup; guessed from the name
when it is added, the admin can change it). The type decides the tick
boxes (`QMS_ROOM_TYPES` in `src/qms/constants.ts`):

| Room type | Asked about |
|---|---|
| Reception / registration | Waiting time, How I was received, Knowing where to go, Respect and courtesy, Cleanliness |
| Triage / nurse | Waiting time, Handled gently, Respect and courtesy, Privacy, Clear explanation |
| Doctor / consultation | Waiting time, Listened to me, Clear explanation, Time given to me, Respect and courtesy, Privacy |
| Lab | Waiting time, Clear explanation, Handled gently, Time for results, Cleanliness |
| Pharmacy | Waiting time, Medicine available, How to take my medicine, Respect and courtesy |
| Cashier / payment | Waiting time, Clear bill, Ways to pay, Respect and courtesy |
| Other | Waiting time, Respect and courtesy, Clear explanation, Cleanliness |

The same topics are used for praise and complaints, so each topic gets a
"went well" count and a "could be better" count. Ticking both for one
topic keeps the complaint.

## Analysis (fixed rules, no AI): `src/qms/reportService.ts`, `alertService.ts`

- **Same-day alerts** (Queue alerts): a line with nobody called for 20
  minutes; a wait over 90 minutes; a no-show after 60+ minutes; a rating
  of 1-2; warning words in a comment (English and Kiswahili list in
  `src/qms/constants.ts`); 3 low ratings from one service point within an
  hour.
- **Report** (Queue reports), for the dates chosen, compared with the
  same number of days before:
  - Clinic: patients, visit rating, "Would recommend" (NPS: % giving
    9-10 minus % giving 0-6), % who got the help they came for, feedback
    rate.
  - "What the feedback says": **Work on first** (top 5 complaints across
    rooms, ranked by how often they come up and how much they lower the
    rating, each with fixed advice) and **Keep doing** (top 5 praised
    topics); the room that makes or breaks the visit; NPS change.
  - **Rooms at a glance**, then a card per room: served, no-shows, wait,
    time with staff, rating and trend, star distribution, the topic
    scorecard (praised vs complained), Keep doing / Work on (with "they
    rate it 2.1 instead of 5"), rating by wait band and by time with
    staff, findings.
  - A topic is named only with at least 5 mentions and 15% of the room's
    answers; a strength needs more praise than complaints. Other
    statements need at least 10 answers per group: ratings dropping with
    the wait, time with staff, bad hours, the topic that drives low
    ratings, a change of 0.3 or more on the period before.
  - Feedback given before room ratings existed (one rating for the
    visit) counts for each room the patient went through.
- **My desk**: "<room>: what patients said this week", the same room card
  for the staff member's own line (last 7 days, whole room, no comments,
  never per person).
- **Weekly summary**: compared with the week before; SMS to the clinic's
  admins on Monday morning and on screen: visit rating, Would recommend,
  best and lowest room, the first thing to work on, the top praise, the
  longest wait.
- **Analysis by SMS** (Queue reports, `src/qms/analysisService.ts`): the
  admin chooses how often all clinic admins get it: off, every morning
  (yesterday), every Monday (last week, the default) or the 1st of the
  month (last month), from 07:00, skipped when the queue had no patients.
  **Send me this analysis** sends the dates on screen to the admin who
  asks (5 a day). The summary goes by SMS; the full analysis (work on
  first with advice, keep doing, findings, each room) by email to admins
  with a work email, when email is set up. Never patients' comments.

## Data

A ticket holds a number, the service points and times, and optionally a
phone number (encrypted, deleted the next day; required when checking in
from home), and for a ticket from home the travel time and arrival time. Feedback holds the
ratings (visit and per room), ticks, the help and recommend answers and
the comment (encrypted), linked to the ticket and rooms, not to a person. Queue-only clinics' staff can reach only `/api/staff/(auth|legal|
qms|clinic)`; everything else answers 403 `QMS_ONLY`.

## Hospitals with their own system

- **API and webhooks** (off until `QMS_API_ENABLED=true`): the hospital's
  system makes, reads and cancels tickets and hears about calls.
  `src/qms/integration/`, guide for IT teams `docs/QMS-API.md`.
- **Work-account sign-in** (off until `SSO_ENABLED=true`): Microsoft 365 or
  Google Workspace, `src/dashboard/sso/`, runbook "Single sign-on".
- **Before a hospital goes live:** `docs/qms-hospitals/` (go-live
  checklist, draft Data Processing Agreement and SLA, Mobile Sasa email),
  load test results `docs/testing/qms-load-test-2026-12-25.md`, DPIA v1.9
  section 2.8.
