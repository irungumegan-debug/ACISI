# ACISI QMS API (for a hospital's own system)

For a hospital's IT team that wants its own system (records system,
registration, displays) to take queue tickets or hear when numbers are
called. Most clinics don't need it: ACISI QMS works on its own.

- **Off by default.** The server switch `QMS_API_ENABLED` must be `true`
  (ACISI turns it on), and the hospital's clinic admin makes a key in the
  console: Queue setup → Connect your hospital system.
- **No phone numbers out.** The API and the events carry ticket numbers,
  lines (service points), desk names, times and status. A phone number can
  be sent in (for the patient's SMS) but is never sent back.
- **One hospital per key.** The key decides the hospital: a key can't see or
  change another hospital's queue.

Base address: `https://acisi.co.ke/api/qms/v1`

## Keys

Every request carries the key in a header:

```
Authorization: Bearer acisi_qms_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
```

- The admin makes a key (a name such as "Hospital system") and sees it
  **once**. ACISI keeps only a SHA-256 hash, so a lost key can't be shown
  again: make a new one and remove the old one.
- At most 5 keys at a time per hospital. Removing a key stops it at once.
- Each key may make 600 requests a minute; more gets `429`.
- Making and removing keys is recorded in ACISI's audit trail.

Errors are JSON: `{"error": "unauthorized" | "invalid" | "not_found" | "closed" | "rate_limited", "message": "..."}`.

| Status | Meaning |
|---|---|
| 401 | No key, a wrong or removed key, or the hospital's queue is switched off |
| 400 | The request body is not valid (`message` says what) |
| 404 | No such ticket for this hospital, or no such endpoint |
| 409 | The ticket is already closed |
| 429 | Over 600 requests this minute for this key |

## Endpoints

### `GET /service-points`

The hospital's lines in visit order.

```json
{ "servicePoints": [
  { "id": "clx1...", "name": "Registration", "kind": "RECEPTION", "isActive": true, "nextServicePointId": "clx2..." }
] }
```

### `POST /tickets`

Takes a ticket, as the front desk would. All fields are optional.

```json
{ "servicePointId": "clx1...", "priority": false, "phone": "0712345678", "externalRef": "VISIT-2026-00123" }
```

- `servicePointId`: the line to start in (default: the first line).
- `priority`: to the front of the line.
- `phone`: for the ticket SMS. Kept encrypted, deleted the next day, never
  returned. SMS reach Safaricom numbers only for now.
- `externalRef`: your own reference (for example your visit number), 1-64
  letters, digits or `. _ : -`. **Not a name or phone number** (spaces are
  refused for that reason). Kept encrypted, returned on the ticket and in
  events, and deleted at the end of the day.

Answer `201`:

```json
{ "ticket": {
    "id": "clt9...", "number": "047", "day": "2026-12-28", "status": "WAITING",
    "servicePointId": "clx1...", "servicePoint": "Registration", "calledTo": null,
    "priority": false, "source": "API", "externalRef": "VISIT-2026-00123",
    "joinedLineAt": "2026-12-28T05:12:00.000Z", "calledAt": null, "closedAt": null,
    "link": "acisi.co.ke/q/abcdefgh", "onTheWay": false, "peopleAhead": 6, "estimatedWaitMinutes": 18 },
  "smsSent": true }
```

`link` is the patient's live ticket page (you may print it or show it as
a QR code). Ticket numbers restart at 001 each day.

### `GET /tickets/{id}`

The same `ticket` object, current. `status`: `WAITING`, `CALLED`, `DONE`,
`NO_SHOW` or `CANCELLED`. `calledTo` is the desk name while called.

### `POST /tickets/{id}/cancel`

Cancels a waiting or called ticket (for example, the patient left). `409`
if it is already closed. Recorded in the audit trail.

### `GET /queue`

Today's queue per line:

```json
{ "day": "2026-12-28", "lines": [
  { "servicePointId": "clx1...", "name": "Registration", "waiting": 12, "onTheWay": 1,
    "called": [ { "id": "clt9...", "number": "047", "calledTo": "Registration 2", "calledAt": "2026-12-28T05:20:00.000Z" } ] }
] }
```

## Events (webhooks)

The admin adds up to 3 `https://` addresses (Queue setup → Connect your
hospital system). Each gets a **signing secret** (`whsec_...`), shown once.
When a ticket changes, ACISI POSTs JSON to every address:

| Event | When |
|---|---|
| `ticket.created` | A ticket is taken (desk, QR poster, check in from home, the API) |
| `ticket.called` | A desk calls it, or calls it again |
| `ticket.waiting` | Put back in the line ("Not ready", brought back after "Not here") |
| `ticket.moved` | Sent on to another line |
| `ticket.done` | The visit is finished |
| `ticket.no_show` | "Not here" |
| `ticket.cancelled` | Cancelled by staff or the API (tickets left open overnight are closed without an event) |
| `ping` | "Send test" in Queue setup |

```json
{ "id": "6f1c...", "event": "ticket.called", "createdAt": "2026-12-28T05:20:00.412Z",
  "ticket": { "id": "clt9...", "number": "047", "status": "CALLED", "servicePoint": "Registration", "calledTo": "Registration 2", "...": "same fields as GET /tickets/{id}, without link and waits" } }
```

Headers: `X-ACISI-Event`, `X-ACISI-Delivery` (same as `id`; use it to
ignore repeats), and

```
X-ACISI-Signature: t=1798262400,v1=5f2c...e9
```

**Check every delivery:** compute HMAC-SHA256 with your signing secret over
`<t>.<raw request body>` (the exact bytes received), compare with `v1` in
constant time, and refuse it if `t` is more than 5 minutes from your clock.
Example (Node.js):

```js
const crypto = require('crypto');
function valid(secret, rawBody, header) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header || '');
  if (!m || Math.abs(Date.now() / 1000 - Number(m[1])) > 300) return false;
  const mac = crypto.createHmac('sha256', secret).update(`${m[1]}.${rawBody}`).digest();
  return crypto.timingSafeEqual(mac, Buffer.from(m[2], 'hex'));
}
```

**Delivery rules**

- Answer any `2xx` within 10 seconds. Anything else, a timeout or no
  connection is tried again: 6 tries over about 8 minutes, then dropped.
- Events can arrive out of order or twice: order by `createdAt`, and use
  `GET /tickets/{id}` when you need the current state.
- Redirects are not followed. The address must be public `https://`;
  addresses that resolve to private or local networks are refused, at
  setup and at every delivery.
- After 100 failed deliveries in a row the address is switched off; the
  admin sees why and "Send test" switches it back on when it answers.

## What ACISI records

Key and address changes, and every ticket change (with the key that took a
ticket), go in ACISI's audit trail (kept 7 years). The API's requests are
not logged with their bodies. Queued events are deleted from ACISI's
server once delivered (failed ones after a day).
