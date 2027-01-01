# ACISI QMS load test, 25 December 2026

**What was tested:** the queue (ACISI QMS) under a busy day, played by
`scripts/loadtest/qmsLoadTest.ts` (runbook "Load test (ACISI QMS)").
**Result:** no errors in any of the three runs; response times stayed
well under a second; the app's memory peaked at 184 MB. **What it does
not show:** how the real 1 GB production server behaves, SMS time, or a
real hospital's volume. Read "Limits" before quoting any number.

## Set-up

| | |
|---|---|
| Code | a production build of branch `claude/clever-carson-rnr0dz` on the morning of 25 December 2026 (`npm run build`, `node index.js`) |
| App | one Node 22 process, `--max-old-space-size=300` (as on the server) |
| Database and Redis | PostgreSQL 16 and Redis 7 on the same machine (production: PostgreSQL 18) |
| CPU | app, database and Redis all held to **one core** of a 2.3 GHz Xeon (as the server has 1 vCPU); the load generator ran on other cores |
| Queue | one test clinic, queue-only, 6 lines and 15 desks: Registration 3, Triage 3, Doctor 5, Lab 2, Cashier 1, Pharmacy 1. Route Registration → Triage → Doctor → Cashier → Pharmacy → end; 30% of doctor visits go to Lab, then Cashier |
| Polling, as the real pages | each desk page every 5 s, the board every 5 s, the alerts page every 15 s, each TV every 4 s, **each waiting patient's ticket page every 8 s** |
| Data | made up; no phone numbers, so **no SMS** were sent |

Each desk calls the next patient, takes the "service time" below, then
sends them on or finishes. New patients arrive at random at the rate
given. "Waiting at the start" are tickets already in the queue.

## Results

| Run | Waiting at start | New an hour | Time per room | TVs | Length | Requests | Errors | App memory (peak) | App CPU (average) |
|---|---|---|---|---|---|---|---|---|---|
| A | 150 | 300 | 90 s | 4 | 10 min | 16,655 (27.7/s) | 0 | 169 MB | 9% of one core |
| B | 400 | 600 | 60 s | 8 | 10 min | 37,651 (62.5/s) | 0 | 178 MB | 20% |
| C | 1,000 | 1,200 | 30 s | 10 | 5 min | 41,814 (138.8/s) | 0 | 184 MB | 40% |

Response times, 95th percentile (95 in 100 requests were at least this fast), in milliseconds:

| Request | A | B | C |
|---|---|---|---|
| TV screen | 9 | 18 | 45 |
| Patient's ticket page | 12 | 23 | 72 |
| Board (front desk) | 30 | 59 | 156 |
| Desk page | 24 | 47 | 150 |
| **Call next** | 18 | 30 | 133 |
| New ticket | 19 | 34 | 76 |
| Finish / send on | 21 | 56 | 154 |
| Alerts page | 8 | 12 | 72 |

Slowest single request in any run: 356 ms ("finish", run C). At the end
of each run `/readyz` answered `ok` for the database, Redis and the queue
jobs.

**What grows the load:** waiting patients' ticket pages. Every open
ticket polls every 8 s, so 1,100 open tickets made 131 of the 139
requests a second in run C. Desks and TVs add little. The number of
people waiting at once matters more than the number of desks.

## Limits (read before quoting)

1. **Not the production server.** Same memory limit and one core, but a
   different CPU, disk and PostgreSQL version, and no network between
   the patients' phones and the server. Times on acisi.co.ke will be
   higher. Action A15 in the DPIA: repeat on a server the size of
   production (for example the Angani server during the rebuild test)
   before a hospital goes live.
2. **No SMS.** Ticket and "go to" SMS are sent while the desk waits
   (Mobile Sasa, up to 15 s timeout). With real phone numbers, "Call
   next" and new tickets take as long as Mobile Sasa takes to answer.
   Not measured here. To consider: sending queue SMS in the background.
3. **Run C is an extreme**, not a forecast: 1,000 people waiting at once
   with 15 desks is far more than any real line. Few visits finished in
   the runs because most patients were still at the first rooms.
4. **No real hospital's numbers were used.** Strathmore's patient
   volume, desks and peak hours are not known yet. These runs are
   scenarios, not promises. Ask for their numbers and re-run with them.
5. One clinic only; another busy clinic on the same server shares the
   same core.

## How to repeat

Runbook "Load test (ACISI QMS)". The exact commands used:

```
npm run loadtest:qms -- seed
npm run loadtest:qms -- run --base-url http://localhost:3100 --pid <app pid> --waiting 150 --arrivals-per-hour 300 --service-seconds 90 --tvs 4 --minutes 10
npm run loadtest:qms -- run --base-url http://localhost:3100 --pid <app pid> --waiting 400 --arrivals-per-hour 600 --service-seconds 60 --tvs 8 --minutes 10
npm run loadtest:qms -- run --base-url http://localhost:3100 --pid <app pid> --waiting 1000 --arrivals-per-hour 1200 --service-seconds 30 --tvs 10 --minutes 5
npm run loadtest:qms -- cleanup
```

(`seed` and `cleanup` before each run.) Cleanup removes the test queue
data; the test clinic itself is kept switched off when the tamper-proof
audit log still points at it, which is expected.
