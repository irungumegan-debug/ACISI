# ACISI QMS: hospital go-live checklist

For the first queue-only hospital (prospective: Strathmore University
Medical Centre). Tick each line with the date. Anything not done is a
reason to move the date, not to skip it.

## A. Paperwork (before any real patient)

- [ ] Service agreement (price and term) agreed. **No price in the repo:
      the owner decides.**
- [ ] Data Processing Agreement signed (`DPA-draft-ACISI-QMS.md`, after an
      advocate's review; DPIA action A13). Retention of ticket and
      feedback records agreed in its Annex 1.
- [ ] SLA agreed, or agreed to follow later (`SLA-draft-ACISI-QMS.md`).
- [ ] Privacy Notice and ODPC record describe ACISI QMS: queue SMS, the
      phone number on a ticket (deleted next day), feedback, and, if used,
      the hospital-system connection and work-account sign-in (DPIA A14).
- [ ] Mobile Sasa's written answer on where SMS content is stored (A6).
- [ ] DPIA v1.9 signed by the DPO.
- [ ] Hospital's own DPO has what they need (DPIA extract, Annex 2 of the
      DPA, the API guide if IT connects).

## B. ACISI's server

- [ ] This branch's releases deployed (runbook "Updating the app"): QMS
      API (migration `20261225100000_qms_integration_api`) and single
      sign-on (`20261226100000_staff_sso`), backup first.
- [ ] `curl -s https://acisi.co.ke/readyz` answers `"status":"ok"`.
- [ ] Uptime alert installed on Angani, test SMS received, stop/start
      test done (runbook "Uptime alert (Angani)"; DPIA A4, gap G6).
- [ ] Off-server backup copy working and first copy verified (A3, G5).
- [ ] Load test on a server the size of production with the Hospital's
      real numbers (desks, patients a day, busiest hour) (A15).
- [ ] Only if the Hospital's IT connects their system: `QMS_API_ENABLED=true`
      (runbook "ACISI QMS: connecting a hospital system"), API, webhooks
      and sign-in in the next penetration test or a focused check (A16).
- [ ] Only if they want work-account sign-in: `SSO_ENABLED=true`
      (runbook "Single sign-on").

## C. The Hospital's set-up (runbook "ACISI QMS: queue management")

- [ ] Hospital registered, owner site → **Make queue-only**.
- [ ] Two clinic admins (reminder banner gone); both set up multi-factor
      login.
- [ ] Lines in visit order with "Then" set, and the room type of each.
- [ ] Desks named as on the doors ("Room 2", "Triage 1").
- [ ] Staff accounts: invite code, or work-account sign-in with each
      person's work email added.
- [ ] Waiting-room TVs: short link opened on each TV, spoken calls on or
      off as chosen, checked from the back of the room.
- [ ] QR poster printed and put up at the entrance and waiting area.
- [ ] Check in from home: on or off (if on: hours, most per day, link
      shared outside the building only).
- [ ] If connected: keys made and handed to IT safely, webhook address
      added and "Send a test" green; IT tested on a test line first.
- [ ] Fallback when the queue is down agreed (paper numbers) and
      practised once.

## D. Rehearsal and training

- [ ] 30-minute rehearsal with two phones (runbook): ticket, poster scan,
      call, send to Lab and back, finish, a 1-star "rude" feedback shows
      under Queue alerts; leftover tickets cancelled.
- [ ] Each desk's staff trained on My desk (Call next, Recall, Put back,
      Send on, No show, Done).
- [ ] Front desk knows: only Safaricom numbers get SMS; others use the
      live page or listen for their number.
- [ ] Who to call at ACISI on the day, and when (see SLA section 3).

## E. Go / no-go (the day before)

- [ ] A, B and C done, or each open line has an owner and a date the
      Hospital accepts.
- [ ] `/readyz` ok; backup of the night before present.
- [ ] Owner available on the first day.
