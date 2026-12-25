# Service Level Agreement: ACISI QMS (DRAFT)

> **Draft. No number in this document has been decided.** Every `[ ]` is
> for the owner to choose, ideally after 1 to 3 months of real uptime
> records from the monitor (runbook "Uptime alert (Angani)",
> `acisi-uptime-report`). Do not promise a figure ACISI has not yet
> measured. Have it checked together with the service agreement and the
> Data Processing Agreement.

**Between** [Hospital] and ACISI Healthcare. **Starts:** [go-live date].

## 1. What is covered

ACISI QMS as used by the Hospital's staff and patients: the queue board,
desks ("Call next"), queue alerts and reports, queue setup, the
waiting-room screen (`acisi.co.ke/tv/...`), patients' ticket pages, check
in from home, feedback, and, if switched on, the API and webhooks for the
Hospital's system and staff sign-in with work accounts.

**Not covered:** the Hospital's own network, internet, TVs and phones;
the Hospital's records system and identity provider (Microsoft or
Google); patients' phones and mobile networks; SMS delivery after Mobile
Sasa accepts a message (SMS reach only Safaricom numbers today: the
sender ID is approved on Safaricom only); problems caused by changes the
Hospital makes.

## 2. Availability

2.1 **Target:** ACISI QMS available [ ]% of each calendar month, outside
planned maintenance.

2.2 **How it is measured:** ACISI's monitor on a second server in
Nairobi checks `https://acisi.co.ke/readyz` every minute (database,
Redis and queue jobs). A minute counts as down when the check fails.
ACISI sends the Hospital the monthly figure [on request / with the
invoice].

2.3 **Planned maintenance:** at most [ ] hours a month, between [ ] and
[ ] (Kenya time), announced [ ] hours ahead to [Hospital contact].
Updates normally take [about a minute] of restart; the waiting-room
screen and ticket pages reconnect by themselves.

## 3. Support

| | |
|---|---|
| How to reach ACISI | [phone / WhatsApp], [email] |
| Hours | [ ] |
| **Urgent** (queue down, desks cannot call) | first answer within [ ], work until fixed |
| **Important** (one feature broken, for example SMS or the screen) | first answer within [ ] |
| **Question or request** | within [ ] working days |

When the queue is down, the Hospital falls back to [its paper/number
system: agree the fallback during set-up and practise it once].

## 4. Data and recovery

- Backups: nightly, encrypted, kept 14 days (Backup Policy). Off-server
  copy in Nairobi: [being set up; until then backups are on the same
  server].
- **Recovery point** (most data that could be lost): up to [ ] (with
  nightly backups: up to a day's queue changes, before the off-server copy
  is live).
- **Recovery time** (to be running again after a full server loss):
  [ ]. **Test needed:** the full rebuild test on the Angani server (runbook
  "Full rebuild test on the Angani server") fills this; do not promise a
  figure before it.

## 5. If the target is missed

[Service credit: [ ]% of that month's fee for each [ ] points below the
target, at most [ ]% / or: none, a written report and a fix plan]. The
Hospital asks within [ ] days of the month's end.

## 6. Reports and reviews

ACISI gives a written report within [ ] working days of any outage longer
than [ ] minutes (what happened, how long, what is changed). The parties
review this SLA [every 6 months / yearly].

## Evidence ACISI already has (25 December 2026)

- Load test on a local copy limited to one core and the server's memory
  limit: no errors with up to 1,000 people waiting
  (`docs/testing/qms-load-test-2026-12-25.md`; not the production server,
  no SMS).
- Restart back in 13 seconds (DR test SC-02, 24 November 2026).
- Uptime monitor: built, **not yet installed**, so no uptime record yet.
