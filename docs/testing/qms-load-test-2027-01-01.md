# ACISI QMS load test for a campus clinic, 1 January 2027

**Question:** can the live server (HostAfrica, 1 vCPU, 1 GB RAM) run ACISI
QMS for a campus clinic of about 150 to 300 patients a day?
**Answer from this test:** yes for speed and memory, with a wide margin.
**One real problem found:** the QR poster limit blocks a rush of students
who share one Wi-Fi (bug B7 below).

## Where it ran (read before quoting)

- **Not the live server.** A private copy of the current code (branch
  `claude/clever-carson-rnr0dz`) on a test machine, with the app, PostgreSQL
  16 and Redis all held to **one processor core**, and the app held to the
  same memory limit as on the server (`--max-old-space-size=300`). No
  network between phones and server. Times on acisi.co.ke will be higher.
- The live server's CPU, memory and disk use were **not measured**: this
  session has no login to it.
- Made-up test clinic only, no phone numbers, so **no SMS were sent**.
- All test data was deleted afterwards (0 tickets, 0 feedback left). The
  test clinic record stays, switched off, because the audit trail cannot be
  changed or deleted, by design.

Script: `scripts/loadtest/qmsLoadTest.ts` with two new options, `--rush`
(many patients scanning the QR poster, each from their own phone) and
`--feedback-share`.

## Results

| Run | Scenario | Requests | Errors | App memory (peak) | App CPU (average) |
|---|---|---|---|---|---|
| 1 | A campus day: 20 waiting, 30 new an hour (300 over 10 hours), **rush of 50 QR check-ins in 5 minutes**, 90 s per room, 12 min | 8,744 | 0 | 167 MB | 6% of one core |
| 2 | Heavier: 50 waiting, 300 new an hour, **rush of 150 QR check-ins in 5 minutes**, 15 s per room, every finished patient leaves feedback, 10 min | 15,413 | 5 (see note) | 177 MB | 11% of one core |

95 in 100 requests were at least this fast (milliseconds):

| Request | Run 1 | Run 2 |
|---|---|---|
| Patient's ticket page | 10 | 12 |
| QR poster check-in | 17 | 23 |
| Call next | 16 | 23 |
| Finish / send on | 23 | 25 |
| Front desk board | 16 | 35 |
| Waiting-room TV | 9 | 10 |
| Feedback sent | 20 | 42 |

Slowest single request in either run: 79 ms.

**Note on run 2's 5 errors:** 5 feedback forms were refused (HTTP 429)
because the test sent all feedback from one address, and feedback is
limited to 20 per address per 10 minutes. Real patients use their own
phones, except on shared Wi-Fi (B7).

## Bug B7: QR poster limit on shared Wi-Fi

`src/qms/publicRouter.ts`: the QR poster gives at most **5 tickets per
internet address per 10 minutes** (`QMS_JOIN_LIMIT`), and feedback at most
20. Phones on one Wi-Fi network usually share one internet address.
**Test:** 50 check-ins from one address: 5 tickets given, 45 refused with
"Too many tickets from this phone. Please ask at the front desk." On a
campus, a rush of students on the campus Wi-Fi would mostly be refused.
Patients on mobile data are less affected (mobile networks may also share
addresses; not measured). The limit protects against fake tickets, so the
fix needs a decision (options in the launch record).

**Fixed on branch, 1 January 2027:** counted per phone (device cookie),
with a backstop of 300 per address in 10 minutes. Re-test: 50 phones on
one address, 50 tickets given.

## The live server, 1 January 2027, 19:10 EAT

Owner ran `nproc; free -h; df -h /; uptime` on the server after the
release of PRs #89 and #90 (ACISI Healthcare shown as "coming soon"; owner: no real clinics or patients use it):

| | |
|---|---|
| Processor | 1 core |
| Memory | 886 MiB usable in all; 375 MiB used, 510 MiB available |
| Swap | 2.0 GiB, 93 MiB used |
| Disk | 19 GB; 6.5 GB used, 12 GB free (36%) |
| Load average | 0.06 / 0.49 / 0.40 (1, 5, 15 min), up 7 days |

Bandwidth: not measured (check the HostAfrica plan).

## Capacity

Both runs used a small part of one core (6% and 11%). In the
25 December test, the same set-up handled 1,200 new patients an hour with
no errors at 40% of one core. On this evidence the queue's speed and
memory are not the limit for a clinic of a few hundred patients a day,
or several such clinics. The limits that matter first are B7, SMS
(sent while the desk waits, not measured) and the single server.
