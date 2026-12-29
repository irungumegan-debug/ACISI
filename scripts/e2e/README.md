# End-to-end checks (private copy only)

Scripts that drive a running ACISI server through its real HTTP API with
made-up clinics, staff and patients: sign-up, walk-in and remote check-in,
consultation, lab order, checkout, access by role, patient files, PIN lockout,
the multi-factor deadline, the append-only audit trail, and ACISI QMS from
start to finish. First used for the launch tests on 29 Dec 2026.

**Never run them against the live server**: `lib.mjs` refuses any address
other than `http://localhost`, because made-up phone numbers could belong to
real people.

1. Start a private copy: an empty PostgreSQL database (`prisma migrate
   deploy`), Redis, and the built server on port 3200 with test settings
   (no real SMS or M-Pesa keys). To capture SMS instead of sending them, set
   `MOBILESASA_API_TOKEN` to any dummy value, `SMS_CATCHER_FILE` to a file,
   and `NODE_OPTIONS="--require ./scripts/e2e/sms-catcher.cjs"`: every SMS is
   written to that file and nothing leaves the machine.
2. Set `DATABASE_URL` (items 3 and 4 adjust the test database with `psql`)
   and optionally `E2E_STATE_DIR` for the result files (default: the current
   folder).
3. Run in order: `node scripts/e2e/item1.mjs`, then `item2.mjs` and
   `item3.mjs` (both reuse item 1's clinic), and `item4.mjs` (its own
   queue-only hospital).

Each step prints PASS or FAIL with its proof. Phone numbers are masked.
