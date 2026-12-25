# ACISI production runbook

How the live server is set up and how to look after it. Written for someone
who isn't a server expert: every command is meant to be copied as-is into
`ssh acisi`.

**Never put secrets (passwords, API keys, the backup private key) in this
repository, in a chat, or in a support ticket.**

## What runs where

| Thing | Where |
|---|---|
| Server | HostAfrica VPS, Kenya data centre, `102.68.86.176`, Ubuntu 24.04, 1 vCPU / 1 GB RAM / 2 GB swap |
| Login | `ssh acisi` as `acisiadmin` with your SSH key. Root and password logins are off. Emergency: HostAfrica client area → VNC console (root password) |
| App | `/opt/acisi/app` (a git clone of `main`), runs as the `acisi` user under systemd: `acisi.service` (reference copy: `deploy/systemd/acisi.service`) |
| Settings | `/etc/acisi/acisi.env`, readable by root only. Never committed. Holds `DATA_ENCRYPTION_KEY` (also kept offline with the backup key). |
| Database | PostgreSQL 18, localhost only, database and user `acisi` |
| Redis | localhost only, 64 MB cap, `noeviction`, saved to disk (`appendonly`) |
| Web front door | Nginx + Let's Encrypt for `acisi.co.ke` (reference copy: `deploy/nginx/acisi.conf`) |
| DNS | Cloudflare: `acisi.co.ke` and `www` are **A → 102.68.86.176, DNS only (grey cloud)**. Keep the proxy off: with it on, Cloudflare would decrypt patient traffic outside Kenya. |
| Uploaded patient files | `/var/lib/acisi/uploads` (`FILE_STORAGE_DIR`), owned by `acisi`, mode 0700, random file names. Never under the web root, never in a cloud. |
| Backups | `/var/backups/acisi`, nightly at 02:00 EAT, encrypted, 14 days (see below) |

## Data stays in Kenya

Patient data must be stored and processed only in Kenya.

- Cloudflare proxy stays **off** (DNS only).
- Email (Resend, US) is **off**: `RESEND_API_KEY` is deliberately not set.
- Backups, including any future off-server copy, stay in Kenya.
- Africa's Talking: waiting for their written answer on where SMS content is processed and stored.
- Don't paste real patient data into chats, AI tools, or support tickets.

## Everyday checks

```
systemctl status acisi --no-pager | head -5        # should say "active (running)"
sudo journalctl -u acisi -n 50 --no-pager               # recent app logs
curl -s https://acisi.co.ke/healthz; echo          # {"status":"ok"}
curl -s https://acisi.co.ke/readyz; echo           # database, Redis, queue job: all "ok"
free -h; df -h /                                   # memory and disk
redis-cli info memory | grep used_memory_human     # Redis (cap 64 MB)
systemctl list-timers acisi-backup.timer certbot.timer --no-pager
```

Restart the app: `sudo systemctl restart acisi`

## Site shows "502 Bad Gateway" (Nginx)

Nginx is up but the app behind it isn't answering (stopped, crashed or
restarting). Check in this order:

1. **Disk full?** `df -h /`. If `Use%` is 100%, see the next section. A full
   disk also shows in the app logs as `MISCONF Redis ... unable to persist to disk`.
2. **App running?** `systemctl status acisi --no-pager | head -5`. The
   "since" time shows when it last (re)started.
3. **App errors:** `sudo journalctl -u acisi --since "1 hour ago" --no-pager | grep -i -E "error|fail" | tail -30`
4. **Out of memory?** `sudo journalctl -k --since "2 hours ago" --no-pager | grep -i -E "out of memory|killed process"`

Then `sudo systemctl restart acisi` and check `/healthz` after 15 seconds.

## Disk full

Find the biggest folders, then the big files (these only look):
```
sudo du -xh --max-depth=1 / 2>/dev/null | sort -h | tail -8
sudo du -xh --max-depth=1 /var/log 2>/dev/null | sort -h | tail -8
sudo find /var/log -xdev -type f -size +100M -exec ls -lh {} \;
```
A huge log file (e.g. `/var/log/syslog`) can be emptied safely with
`sudo truncate -s 0 <file>`. Use `truncate`, not `rm`: a deleted file that is
still open keeps using space. **Never delete anything by hand in
`/var/lib/postgresql`, `/var/lib/redis` or `/var/backups/acisi`.**

Afterwards Redis has to be restarted before it accepts writes again:
```
sudo systemctl restart redis-server
sudo systemctl restart acisi
sleep 15; curl -s https://acisi.co.ke/healthz; echo
```

Incident 2026-11-13: `/var/log/syslog` reached 13 GB and filled the disk;
Redis stopped accepting writes and the site returned 502.

## Redis full ("OOM command not allowed")

Logins and background jobs stop working when Redis reaches its 64 MB cap.
Check: `redis-cli info memory | grep -E "used_memory_human|maxmemory_human"`.
See what fills it:
```
redis-cli --scan --pattern 'bull:*' | cut -d: -f2 | sort | uniq -c | sort -rn | head
```
Since 14 Nov 2026 every job queue keeps only its newest 200 finished jobs
(`JOB_RETENTION` in `src/jobs/queue.ts`). To clear old finished jobs by hand,
give Redis room for a moment, clean, and put the cap back:
```
redis-cli config set maxmemory 128mb
sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; cd /opt/acisi/app && node -e "const {Queue}=require(\"bullmq\");const R=require(\"ioredis\");(async()=>{for(const n of [\"stk-status-check\",\"maintenance\",\"sms-receipts\",\"visit-summary-email\",\"clinic-stk-status-check\"]){const q=new Queue(n,{connection:new R(process.env.REDIS_URL,{maxRetriesPerRequest:null})});console.log(n,(await q.clean(0,1000000,\"completed\")).length);await q.close()}process.exit(0)})()"'
redis-cli config set maxmemory 64mb
```
This removes only finished jobs, never logins or jobs still waiting.

## Updating the app (after a pull request is merged)

```
sudo -u acisi -H bash -c 'cd /opt/acisi/app && git pull && npm ci && NODE_OPTIONS=--max-old-space-size=1536 npm run build'
sudo systemctl restart acisi
sleep 15; curl -s https://acisi.co.ke/healthz; echo
```

`NODE_OPTIONS=--max-old-space-size=1536` lets the build use the swap: with
1 GB of RAM, Node's default limit (about 460 MB) is too small since the
4 Dec 2026 release, and the build stops with "JavaScript heap out of
memory" (exit code 134) while the old version keeps running. After every
update, check the new version really runs (for example the check in the
release's section).

Database migrations run automatically on start (`prisma migrate deploy`).
If the service files in `deploy/` changed, copy them again (see "Install
or update the backup job").

## Release 2026-10-30: data-protection alignment (one-time steps)

See `CHANGELOG.md` for what changed. Do these once, in order, when this
release is merged. Each command is safe to copy as-is.

1. **Backup first:** `sudo systemctl start acisi-backup && sudo journalctl -u acisi-backup -n 5 --no-pager`
   (should end with "Backup written").
2. **Settings** (`sudo nano /etc/acisi/acisi.env`), add these two lines:
   ```
   USSD_ENABLED=false
   FEE_RESTRICTION_ENABLED=false
   ```
   Both are also the defaults, so this only makes them visible. Turn
   `FEE_RESTRICTION_ENABLED=true` only after the Terms of Service say that
   accounts can be restricted over unpaid fees.
3. **Update the app** (this also runs the database migration on start):
   ```
   sudo -u acisi -H bash -c 'cd /opt/acisi/app && git pull && npm ci && NODE_OPTIONS=--max-old-space-size=1536 npm run build'
   sudo systemctl restart acisi
   sleep 15; curl -s https://acisi.co.ke/healthz; echo
   sudo journalctl -u acisi -n 30 --no-pager | grep -i -E "migration|error" || true
   ```
4. **Nginx** (new security headers and an access log without query strings):
   ```
   sudo cp /etc/nginx/sites-available/acisi /root/acisi.nginx.before-2026-10-30
   sudo install -m 644 /opt/acisi/app/deploy/nginx/acisi.conf /etc/nginx/sites-available/acisi
   sudo nginx -t && sudo systemctl reload nginx
   curl -sI https://acisi.co.ke | grep -i -E "content-security|x-frame|strict-transport"
   ```
   If `nginx -t` reports an error, nothing changed; put the old file back with
   `sudo cp /root/acisi.nginx.before-2026-10-30 /etc/nginx/sites-available/acisi`.
5. **Remove phone numbers already stored on clinic payments** (preview, then apply):
   ```
   sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; cd /opt/acisi/app && npm run -s redact-payment-phones'
   sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; cd /opt/acisi/app && npm run -s redact-payment-phones -- --apply'
   ```
   The first prints counts only and changes nothing. Run the second only if
   the counts look right.
6. **Clear old logs** that were written before this release (they can contain
   login tokens and search text):
   ```
   sudo journalctl --rotate && sudo journalctl --vacuum-time=1s
   sudo bash -c 'for f in /var/log/nginx/access.log*; do : > "$f"; done'
   ```
7. **Check:** log in to the console as front desk and as a doctor, and open
   the patient portal. See the manual checklist in the release notes.

Step 3 runs three migrations: `20261030090000_odpc_alignment`,
`20261031090000_clinic_sms_usage` (clinic plan, SMS allowance and SMS
count; every existing clinic starts on Starter, 500 SMS a month) and
`20261101090000_checkin_prompt_resends` (the "Resend prompt" counter on
check-ins; existing check-ins start at 0).

**Undo (only if something goes badly wrong):** deploy the previous version
(`git checkout <previous commit>` in step 3), then undo the migrations,
newest first:
```
sudo -u postgres psql acisi -f /opt/acisi/app/prisma/rollback/20261101090000_checkin_prompt_resends.down.sql
sudo -u postgres psql acisi -c "DELETE FROM _prisma_migrations WHERE migration_name = '20261101090000_checkin_prompt_resends'"
sudo -u postgres psql acisi -f /opt/acisi/app/prisma/rollback/20261031090000_clinic_sms_usage.down.sql
sudo -u postgres psql acisi -c "DELETE FROM _prisma_migrations WHERE migration_name = '20261031090000_clinic_sms_usage'"
sudo -u postgres psql acisi -f /opt/acisi/app/prisma/rollback/20261030090000_odpc_alignment.down.sql
sudo -u postgres psql acisi -c "DELETE FROM _prisma_migrations WHERE migration_name = '20261030090000_odpc_alignment'"
```
Data written into the new columns since the release is lost (including SMS
counts and plan changes); nothing older is touched.

## Release 2026-11-03: ODPC statements, part 2 (one-time steps)

See `CHANGELOG.md` (D1–D5). No settings change.

1. **Backup first:** `sudo systemctl start acisi-backup && sudo journalctl -u acisi-backup -n 5 --no-pager`
2. **Update the app** (runs migration `20261103090000_signup_verify_phone_first` on start):
   ```
   sudo -u acisi -H bash -c 'cd /opt/acisi/app && git pull && npm ci && NODE_OPTIONS=--max-old-space-size=1536 npm run build'
   sudo systemctl restart acisi
   sleep 15; curl -s https://acisi.co.ke/healthz; echo
   sudo journalctl -u acisi -n 30 --no-pager | grep -i -E "migration|error" || true
   ```
3. **Check:** sign up as a patient (code first, then PIN); as clinic admin,
   see "Deactivate" in Settings → staff; check out a visit and confirm the
   one SMS (Africa's Talking simulator while on sandbox).

**Undo (only if something goes badly wrong):** deploy the previous version,
then:
```
sudo -u postgres psql acisi -f /opt/acisi/app/prisma/rollback/20261103090000_signup_verify_phone_first.down.sql
sudo -u postgres psql acisi -c "DELETE FROM _prisma_migrations WHERE migration_name = '20261103090000_signup_verify_phone_first'"
```
Signups still waiting for their PIN at that moment are deleted (the patient
signs up again). Nothing else is touched.

## Release 2026-11-14: patient file uploads (one-time steps)

See `CHANGELOG.md`. Staff, doctors and patients can upload X-rays, scans, lab
reports and photos of paper records. Files are stored on this server only.

1. **Backup first:** `sudo systemctl start acisi-backup && sudo journalctl -u acisi-backup -n 5 --no-pager`
2. **Cap the system log** so it can never fill the disk again (13 Nov outage).
   Skip if `grep maxsize /etc/logrotate.d/rsyslog` already shows `maxsize 200M`:
   ```
   sudo sed -i '/\/var\/log\/syslog/,/}/ s/{/{\n\tmaxsize 200M/' /etc/logrotate.d/rsyslog
   sudo mkdir -p /etc/systemd/system/logrotate.timer.d
   printf '[Timer]\nOnCalendar=\nOnCalendar=hourly\n' | sudo tee /etc/systemd/system/logrotate.timer.d/hourly.conf
   sudo systemctl daemon-reload && sudo systemctl restart logrotate.timer
   ```
3. **Update the app** (runs migration `20261114090000_patient_files` on start):
   ```
   sudo -u acisi -H bash -c 'cd /opt/acisi/app && git pull && npm ci && NODE_OPTIONS=--max-old-space-size=1536 npm run build'
   sudo install -m 644 /opt/acisi/app/deploy/systemd/acisi.service /etc/systemd/system/acisi.service
   sudo systemctl daemon-reload
   sudo systemctl restart acisi
   sleep 15; curl -s https://acisi.co.ke/healthz; echo
   sudo ls -ld /var/lib/acisi
   ```
   The last line should show `drwx------ acisi acisi`. No settings change is
   needed: `FILE_STORAGE_DIR` defaults to `/var/lib/acisi/uploads`.
4. **Nginx** (bigger uploads allowed only on the upload routes):
   ```
   sudo cp /etc/nginx/sites-available/acisi /root/acisi.nginx.before-2026-11-14
   sudo install -m 644 /opt/acisi/app/deploy/nginx/acisi.conf /etc/nginx/sites-available/acisi
   sudo nginx -t && sudo systemctl reload nginx
   ```
   If `nginx -t` reports an error, put the old file back:
   `sudo cp /root/acisi.nginx.before-2026-11-14 /etc/nginx/sites-available/acisi`.
5. **Backup job** (now includes the files): run the commands under "Install or
   update the backup job" below, then `sudo systemctl start acisi-backup`.
6. **Check:** on a test patient's page in the console, upload a PDF and open it;
   photograph two pages and save them as one PDF. The owner Overview shows
   "Uploaded files" with the disk use.

**Undo:** deploy the previous version, then
```
sudo -u postgres psql acisi -f /opt/acisi/app/prisma/rollback/20261114090000_patient_files.down.sql
sudo -u postgres psql acisi -c "DELETE FROM _prisma_migrations WHERE migration_name = '20261114090000_patient_files'"
```
The file records are removed; the files themselves stay in `/var/lib/acisi/uploads`
until deleted by hand.

## Release 2026-11-14: lab orders (one-time steps)

Do this after "patient file uploads" above (lab printouts are stored as files).
See `CHANGELOG.md` (L1 to L9). No settings change.

1. **Backup first:** `sudo systemctl start acisi-backup && sudo journalctl -u acisi-backup -n 5 --no-pager`
2. **Update the app** (runs migration `20261114100000_lab_orders` on start):
   ```
   sudo -u acisi -H bash -c 'cd /opt/acisi/app && git pull && npm ci && NODE_OPTIONS=--max-old-space-size=1536 npm run build'
   sudo systemctl restart acisi
   sleep 15; curl -s https://acisi.co.ke/healthz; echo
   sudo journalctl -u acisi -n 30 --no-pager | grep -i -E "migration|error" || true
   ```
3. **Nginx** (the lab's printout upload route): install `deploy/nginx/acisi.conf`
   the same way as step 4 of the file-uploads release.
4. **Check:** as clinic admin, add a test under Settings → Lab tests. Sign up a
   lab technician with the invite code. As a doctor, request the test for a
   test patient; as the lab technician, enter a result and sign; the patient is
   back in the doctor's queue marked "Back from lab"; checkout shows the test
   on the bill.

**Undo:** deploy the previous version, then
```
sudo -u postgres psql acisi -f /opt/acisi/app/prisma/rollback/20261114100000_lab_orders.down.sql
sudo -u postgres psql acisi -c "DELETE FROM _prisma_migrations WHERE migration_name = '20261114100000_lab_orders'"
```
Lab tests, lab requests and results are deleted; visits at the lab go back to
"with the doctor"; lab technicians are deactivated. Printouts stay on the
patient's record as files.

## Release 2026-11-14 (DHA fixes): encryption at rest, tamper-proof audit log, inactivity logoff, adults-only signup

See `CHANGELOG.md`. Do the steps in order; step 2 must be done **before** the
update, or the app will refuse to start.

1. **Backup first:** `sudo systemctl start acisi-backup && sudo journalctl -u acisi-backup -n 5 --no-pager`
2. **Create the encryption key** and add it to the settings (only once, ever):
   ```
   grep -q '^DATA_ENCRYPTION_KEY=' /etc/acisi/acisi.env && echo "already set: do NOT make a new one" || echo "DATA_ENCRYPTION_KEY=$(openssl rand -base64 32)" | sudo tee -a /etc/acisi/acisi.env >/dev/null
   ```
   Then **save a copy offline now**, next to the backup private key (password
   manager plus a printed copy). Show it once with
   `sudo grep DATA_ENCRYPTION_KEY /etc/acisi/acisi.env`, copy it, then clear the
   screen. **Without this key the encrypted records cannot be read**, even from
   backups. Never change or remove it.
3. **Update the app** (runs migration `20261114120000_audit_log_tamper_resistant`):
   ```
   sudo -u acisi -H bash -c 'cd /opt/acisi/app && git pull && npm ci && NODE_OPTIONS=--max-old-space-size=1536 npm run build'
   sudo systemctl restart acisi
   sleep 15; curl -s https://acisi.co.ke/healthz; echo
   sudo journalctl -u acisi -n 30 --no-pager | grep -i -E "migration|error|DATA_ENCRYPTION_KEY" || true
   ```
   Everyone is logged out once (sessions now track inactivity).
4. **Encrypt the data already stored** (preview, then apply):
   ```
   sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; cd /opt/acisi/app && npm run -s encrypt-existing-data'
   sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; cd /opt/acisi/app && npm run -s encrypt-existing-data -- --apply'
   ```
   Running the preview again afterwards should show 0 everywhere.
5. **Check the audit log chain:**
   ```
   sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; cd /opt/acisi/app && npm run -s verify-audit-log'
   ```
   It should say "Audit log chain intact".
6. **Check in the app:** open a patient's visit as a doctor (diagnosis readable),
   print a visit record at the front desk, open an uploaded file. Leave a console
   tab untouched for 15 minutes: it logs out and says why.

**Undo:** after step 4, the previous version of the app can no longer read
the encrypted fields, so don't go back to it without help. The audit-log
protection alone can be removed with
`prisma/rollback/20261114120000_audit_log_tamper_resistant.down.sql`.

## Release 2026-11-14: ICD-11 coded diagnoses

Normal update ("Updating the app" above), after the usual backup. The
migration adds one column (`encounters.diagnosisCodes`) and runs on start.
Then check, as a doctor: a waiting patient's consultation form shows
"Diagnosis (ICD-11)", typing "malaria" lists WHO codes, and signing without a
code is refused. Older visits still show their text diagnosis.

If the server says it can't find `icd11-mms-2025-01.json`, the build copied
the assets to the wrong place (fixed in this release); check with
`sudo ls -l /opt/acisi/app/dist/assets/icd11/`.

## Release 2026-11-14: notifiable disease alerts and weekly summary

Normal update ("Updating the app"), after the usual backup. The migration
adds one table (`notifiable_disease_cases`) and runs on start. Check: a doctor
and a clinic admin both see "Disease surveillance" in the menu; front desk
does not. The disease list follows the IDSR Technical Guidelines, 3rd edition
(2022). If MOH changes it, edit `src/services/notifiableDiseases.ts` (names,
groups, MOH 505 rows, ICD-11 codes) and set `NOTIFIABLE_LIST_CONFIRMED` to the
date it was checked.

## Release 2026-11-14: live queue position for patients

Normal update. The migration adds one column (`encounters.nearlyNextSmsAt`).
A new background job (`queue-alerts`, every minute) sends "you're nearly
next" SMS; it uses Redis like the other jobs (a few KB). Check: a patient with
a portal account who is checked in sees "My visit today" with their number.

## Release 2026-11-14: structured prescriptions and allergy warning

Normal update ("Updating the app"), after the usual backup. The migration adds
one table (`prescription_items`) and runs on start. Check: `sudo ls -l
/opt/acisi/app/dist/assets/dha/` shows `erx-terminology-0.1.0.json`; a doctor's
consultation page shows "Medicine 1" with a medicine search, and typing
"paracetamol" lists DHA medicines.

## Release 2026-11-14: routine reports and public health events

Normal update ("Updating the app"), after the usual backup. The migration adds
one table (`public_health_events`) and runs on start. Check: a clinic admin
sees **Routine reports** in the menu and the page shows last month's numbers;
Disease surveillance shows a **Public health events** card with "Record an
event". Front desk sees neither. The monthly disease list is in
`src/services/routineReportService.ts` (`MONTHLY_DISEASES`).

## Resetting a staff PIN (staff can't reset their own)

Staff and doctors reset nothing themselves: their clinic admin uses Settings
→ Staff → **Reset PIN** and gives them the new PIN. An admin's PIN is reset by
another admin at the same clinic (every clinic should keep 2; the console
reminds a clinic with only 1, e.g. after an admin was fired). Only if the clinic has no other admin who can
do it, reset it from the server (check first that it is really them, e.g.
call them on the number you have for the clinic):
```
sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; cd /opt/acisi/app && npm run -s reset-staff-pin -- ACI-STF-XXXX 123456'
```
Use a 6-digit PIN they can't guess (not a birthday or 123456), tell them by
phone, and ask them to change it with a reset by the second admin once there
is one. The reset lifts any lockout and logs them out everywhere.

## Turning on multi-factor login (admins and doctors)

After the PIN, clinic admins and doctors enter a 6-digit code from an
authenticator app on their own phone (Google Authenticator or Microsoft
Authenticator, free). Each person sets the app up themselves in the console:
**Settings → Multi-factor login → "Set up authenticator app"**, scan the QR
code, type the code (owner, 24 Nov 2026: not at the login screen). Until
they do, they log in with their PIN only and see a reminder on every page.
Settings → Staff shows "Multi-factor on" / "not set up" for each admin and
doctor. This needs **no SMS**.

1. Install the release (runbook "Updating the app").
2. Turn it on and restart (the `sudo` on every command matters: the file is
   readable by root only):
   ```
   sudo sed -i '/^STAFF_MFA_ENABLED=/d' /etc/acisi/acisi.env && echo 'STAFF_MFA_ENABLED=true' | sudo tee -a /etc/acisi/acisi.env >/dev/null
   sudo grep -n '^STAFF_MFA' /etc/acisi/acisi.env
   sudo systemctl restart acisi
   ```
   The `grep` should show one `STAFF_MFA_ENABLED=true` line.
3. Log in as a test doctor (PIN only) → reminder banner → Settings →
   Multi-factor login → set up the app. Log out and in again: the app code is
   asked (unless "Remember this device" was ticked).
4. Ask each clinic admin and doctor to do the same (about 2 minutes).

**Lost or changed phone:** the clinic admin uses Settings → Staff → "Reset
authenticator app" (check it's really them first). If the clinic's only admin
lost their phone:
```
sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; cd /opt/acisi/app && npm run -s reset-staff-authenticator -- ACI-STF-XXXX'
```
They log in with their PIN and set the app up again in Settings.

**SMS codes as well (optional, later):** once real SMS works (runbook
"Switching SMS to Mobile Sasa", test SMS received), add
`STAFF_MFA_SMS_ENABLED=true` and restart: people who haven't set up an app
get a code by SMS at login. If their number isn't Safaricom, or the SMS
fails, they log in with their PIN only (and set up the app in Settings).

To turn multi-factor login off: change the line to `STAFF_MFA_ENABLED=false`
and restart. Saved app setups are kept, so turning it back on doesn't need a
new QR scan. A PIN reset, deactivation or authenticator reset forgets
remembered devices.

## Switching SMS to Mobile Sasa (sender ID "ACISI")

Once `MOBILESASA_API_TOKEN` is set, **every** SMS (PIN reset codes, signup
codes, login codes, receipts, reminders) goes through Mobile Sasa from sender
ID **ACISI**. Africa's Talking stays only for USSD (`AT_*` lines stay as they
are). The sender ID is approved on **Safaricom only**: codes are not tried on
Airtel/Telkom numbers, and the screen says so and offers the way round
(patients: the clinic front desk; staff: their clinic admin resets the PIN;
admins/doctors at login: an authenticator app instead of an SMS code).

1. Install the release (runbook "Updating the app").
2. Add the token **without it appearing on screen or in shell history**
   (paste it at the prompt; nothing is shown while you paste, then press Enter):
   ```
   read -rsp 'Mobile Sasa API token: ' T; echo; sudo sed -i '/^MOBILESASA_/d' /etc/acisi/acisi.env; printf 'MOBILESASA_API_TOKEN=%s\nMOBILESASA_SENDER_ID=ACISI\nMOBILESASA_SAFARICOM_ONLY=true\n' "$T" | sudo tee -a /etc/acisi/acisi.env >/dev/null; unset T
   ```
   Check it's there (prints the length only, never the token):
   ```
   sudo awk -F= '/^MOBILESASA_/{print $1, ($1=="MOBILESASA_API_TOKEN" ? "length " length($2) : $2)}' /etc/acisi/acisi.env
   ```
3. Restart: `sudo systemctl restart acisi`, then after 15 seconds
   `curl -s https://acisi.co.ke/healthz; echo`.
4. Send a test SMS to your own Safaricom number:
   ```
   sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; cd /opt/acisi/app && npm run -s send-test-sms -- 07XXXXXXXX'
   ```
   It prints `Provider: mobilesasa` and "Accepted by mobilesasa". The SMS
   should arrive from **ACISI** within a minute. If it says NOT sent, the line
   above it has an error code: `http_401` = wrong token, `http_4xx_<code>` =
   Mobile Sasa refused it (sender ID, balance, number), `timeout`/`network` =
   couldn't reach Mobile Sasa.
5. Then try it for real: acisi.co.ke → Log in → Forgot PIN with your own
   patient or staff account.

**Logs** show only `SMS sent` / `SMS send failed` / `SMS not sent`, with the
purpose (e.g. `PIN_RESET_CODE`), the provider and a masked number
(`2547******78`): never the text, the code or the token. To see them:
`sudo journalctl -u acisi --since today --no-pager | grep -E '"msg":"SMS'`.

**When Airtel/Telkom approve the sender ID:** set
`MOBILESASA_SAFARICOM_ONLY=false` and restart.

**Back to Africa's Talking:** delete the `MOBILESASA_API_TOKEN` line and restart.

**Changing the token:** run step 2 again (it replaces the old lines), then restart.

## Connecting to the national HIE (DHA)

Only once DHA has issued ACISI's HIE **development** credentials (request:
afyaconnect.dha@gmail.com). Production credentials come only after DHA's UAT
demo and certification; until then `HIE_BASE_URL` stays on DHA's development
server (the default) and **no real patients are looked up**: use test
patients and the test identifiers DHA gives.

1. Install the release with migration `20261120150000_hie_registries`.
2. Add the credentials (from DHA; never in chat or email to others):
   ```
   sudo nano /etc/acisi/acisi.env
   ```
   ```
   HIE_ENABLED=true
   HIE_CLIENT_ID=<from DHA>
   HIE_CLIENT_SECRET=<from DHA>
   ```
   then `sudo systemctl restart acisi`. The app refuses to start with
   `HIE_ENABLED=true` and no credentials.
3. As clinic admin: National HIE → find the clinic → "This is our clinic".
4. As a doctor: National HIE → regulator + registration number → Verify.
5. Front desk: a TEST patient with a national ID → patient page → "Look up
   in the national Client Registry".
6. Shared Health Record, with that TEST patient: check in → doctor opens
   the visit → "Ask the patient for consent" → enter DHA's code → "Show
   records from other facilities" → sign → front desk checkout → the panel
   shows "Sent to the national record" (within a minute) → "Close the HIE visit".
7. `sudo journalctl -u acisi -n 50 --no-pager | grep -i hie` shows each call's
   status (never patient details).

Before **production** credentials: update the Privacy Notice, DPIA and ODPC
record (DHA/HIE becomes a recipient of patient data).

To switch off: `HIE_ENABLED=false` and restart. Saved codes and IDs stay.

## SHA claims add-on (keep OFF for now)

SHA claims (cover check, start SHA visit) is an optional add-on, not part of
ACISI's core. **Leave it off until DHA certification and the 8 January launch
are done.** Two switches, both off by default; nothing about any patient goes
to SHA unless both are on for that clinic:

1. Server: `SHA_ENABLED=true` in `/etc/acisi/acisi.env`, then
   `sudo systemctl restart acisi`. Off: every `/api/staff/sha` call answers 404.
2. Per clinic: owner site → the clinic → **SHA claims add-on** → Switch on
   (audit-logged). Off: the console shows no SHA panels for that clinic.

It also needs the HIE connected (section above), because SHA claims go
through DHA's AfyaConnect API. It was built from DHA's published docs
without sandbox access, and SHA's rules changed several times in 2026:
expect rework before switching it on. Before switching it on for real
patients: update the Privacy Notice, DPIA and ODPC record (SHA becomes a
recipient of patient data). Until then, DHA/ODPC forms say SHA claims are
not active.

To switch off: either switch, off again. Saved SHA visits stay in the database.

## Off-server backup copy (Angani)

Every night, right after the backup, the main server copies the new
encrypted files to the backup server at Angani, Nairobi (`102.221.32.220`,
SSH on Angani's custom port, ticket ANG-022788). The files are encrypted
before they leave, and the private key is on neither server.

The main server's copy key can only **add** files (no shell, no reading,
no deleting). Every 10 minutes the Angani server moves each new file into a
vault that only its own root can reach. So even if someone broke into the
main server, they couldn't delete or replace the off-server copies
(Incident Response Plan section 7: never pay a ransom). The vault keeps 35
days of database and settings backups and the newest 5 file archives. It
deletes old ones only while new backups keep arriving.

### A. Secure the Angani server first (in Angani's web console)

Angani reset the root password and logged in to check it, so their staff
know it. Change it before anything else.

1. Log in to the Angani VM portal → the VM → **Console**, and log in as `root`.
2. `passwd root`: a long new password, saved in your password manager.
   Nothing shows while you type; that's normal.
3. Check who has logged in (Angani's check should be the only one you
   don't recognise): `last -n 15`
4. Note these for the next steps (send Claude the output, never the
   password):
   ```
   ss -tlnp | grep ssh
   grep -hE '^(Port|PermitRootLogin|PasswordAuthentication)' /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf
   head -2 /etc/os-release; ls /home
   ```

### B. Install the copy (once)

Replace `PORT` with the Angani SSH port, and `ADMIN` with your admin login
there. This uses the admin access from "Full rebuild test on the Angani
server" step A, **for this setup only**: step 6 removes it again, so the
main server is left with the add-only key and nothing else.

1. On the main server (`ssh acisi`), update the app (see "Updating the
   app"), then make the add-only copy key and show its public half:
   ```
   sudo ssh-keygen -t ed25519 -N "" -f /root/.ssh/acisi_offsite_copy -C acisi-offsite-copy
   sudo cat /root/.ssh/acisi_offsite_copy.pub
   ```
2. Copy the receiver setup to Angani and run it, pasting that one
   `ssh-ed25519 ...` line between the single quotes:
   ```
   sudo scp -P PORT /opt/acisi/app/deploy/backup/angani/setup-receiver.sh ADMIN@102.221.32.220:
   sudo ssh -t -p PORT ADMIN@102.221.32.220 "sudo bash setup-receiver.sh 'ssh-ed25519 AAAA... acisi-offsite-copy'"
   ```
   It ends with the Angani server's fingerprint (`SHA256:...`).
3. Check it is the same server the main server already knows (the
   `SHA256:...` must match):
   ```
   sudo ssh-keygen -lF '[102.221.32.220]:PORT'
   ```
4. Settings and the nightly hook on the main server:
   ```
   printf 'OFFSITE_HOST=102.221.32.220\nOFFSITE_PORT=PORT\nOFFSITE_USER=acisi-backup\n' | sudo tee /etc/acisi/backup-offsite.conf
   sudo install -m 700 /opt/acisi/app/deploy/backup/offsite-copy.sh /etc/acisi/backup-offsite.sh
   ```
5. Test it now:
   ```
   sudo systemctl start acisi-backup && sudo journalctl -u acisi-backup -n 10 --no-pager
   ```
   It should end with "Off-server copy to 102.221.32.220: 2 file(s) sent"
   (3 once patients upload files) and "Off-server copy done". Ten minutes
   later, on Angani: `sudo cat /srv/acisi-backups/STATUS` shows the file and `OK`.
6. Remove the main server's admin access to Angani (on Angani, as ADMIN):
   ```
   sed -i '/ acisi-offsite$/d' ~/.ssh/authorized_keys
   ```
   For a later rebuild test, add it back for the test, then remove it again.

### Checks

- Main server, last successful copy: `cat /var/lib/acisi-offsite/last-ok`
- Angani: `sudo cat /srv/acisi-backups/STATUS` (says `WARNING` if no new
  database backup has arrived for 26 hours) and `sudo ls -lh /srv/acisi-backups/vault`
- A failed copy fails the whole backup job: `systemctl --failed` on the
  main server lists `acisi-backup.service`. The local backup is still made.
- Monthly practice restore from the Angani copy: copy the newest
  `acisi-db-*.dump.age` from the vault to the main server and run
  `sudo acisi-restore-test /path/to/that/file`.

## Uptime alert (Angani)

Gap G6. A check on the **Angani** server (not the main server: a monitor on
the server it watches can't report that server being down) opens
`https://acisi.co.ke/readyz` every minute. `/readyz` answers `ok` only when
the app, the database, Redis and the once-a-minute queue job (QMS call
reminders, "nearly next" SMS, queue alerts) all work; it returns only
`ok`/`fail` per part, never data or error details.

- After **3 failed checks in a row** (about 3 minutes): one SMS, "ACISI
  ALERT: acisi.co.ke is down since 10:42 (failing: database)". A reminder
  every hour while it stays down, and "ACISI is back up ... down about 25 min"
  when it recovers. Times are Kenya time.
- Once a day: an SMS if the HTTPS certificate ends within 14 days, or if
  the backup vault on Angani says no new backup has arrived for 26 hours.
- Every check is written down (`/var/lib/acisi-monitor/checks-YYYY-MM.csv`,
  kept 400 days) with the outages (`incidents.csv`): evidence for DHA
  records and for an uptime promise to clinics.
- The SMS go through Mobile Sasa with ACISI's token, saved on Angani in
  `/etc/acisi-monitor/monitor.env` (root only). They name no patient and
  no data.

**Install (once, about 10 minutes).** Needs: the main server updated with
the release that has `/readyz` (until then it checks `/healthz`), and the
Angani login from "Off-server backup copy (Angani)" step A.

1. Copy the setup to Angani (from your computer or the main server;
   replace `PORT` and `ADMIN` as in that section):
   ```
   scp -P PORT deploy/monitor/setup-uptime-monitor.sh ADMIN@102.221.32.220:
   ssh -t -p PORT ADMIN@102.221.32.220 "sudo bash setup-uptime-monitor.sh"
   ```
   It asks for the phone numbers to alert (`2547XXXXXXXX`, commas between
   them; Safaricom, because of the sender ID) and the Mobile Sasa token
   (on the main server: `sudo grep MOBILESASA_API_TOKEN /etc/acisi/acisi.env`).
   Nothing shows while you paste the token; that's normal.
2. Test SMS (on Angani): `sudo acisi-uptime-check --test`. Each number
   should get "ACISI monitor test ...". If it says "test SMS failed",
   Mobile Sasa may only accept the main server's address: ask Mobile Sasa
   to allow `102.221.32.220` too.
3. Check it runs: `systemctl list-timers acisi-uptime.timer --no-pager` and
   `journalctl -t acisi-uptime -n 5 --no-pager` (no lines means all
   checks passed; only failures and SMS are logged).
4. Real test, at a quiet time: on the main server
   `sudo systemctl stop acisi`, wait 4 minutes for the ALERT SMS, then
   `sudo systemctl start acisi` and wait for "back up". Note the date and
   result in the DHA records log (G6).

**Uptime per month** (for records or a clinic): `sudo acisi-uptime-report`.
To change the numbers or the token, run step 1 again (Enter keeps the old
ones). When an alert comes: "Everyday checks" and "Site shows 502 Bad
Gateway" above; `failing: queue job` means the job worker is stuck:
`sudo systemctl restart acisi`.

## Full rebuild test on the Angani server (fills the RTO blanks)

Measures how long it takes to rebuild ACISI from nothing on a new server in
Kenya using only the encrypted backup: the DR Test Report's "RTO — Core
application" and "RTO — Overall", and the Backup & Recovery Policy's "Full
System" test. Live acisi.co.ke is never touched. The test copy can't be
reached from outside and can't send SMS, M-Pesa prompts, email or HIE
requests. At the end it deletes the decrypted data, so the Angani server
again holds only encrypted backups. Takes about 30 to 60 minutes.

You need: SSH into the Angani server working (its custom port from Angani,
ticket ANG-022788), and the backup private key (kept offline).

**A. Let the main server reach the Angani server** (only for the test;
remove it afterwards as in "Off-server backup copy (Angani)" step B6: the
nightly copy uses its own add-only key). Replace `PORT` and `USER` with
Angani's details.

1. On the main server (`ssh acisi`), make a key for root and show the public half:
   ```
   sudo ssh-keygen -t ed25519 -N "" -f /root/.ssh/acisi_offsite -C acisi-offsite
   sudo cat /root/.ssh/acisi_offsite.pub
   ```
2. On the Angani server, add that one line (it starts `ssh-ed25519`):
   ```
   mkdir -p ~/.ssh && chmod 700 ~/.ssh && nano ~/.ssh/authorized_keys
   ```
3. Back on the main server, check it works (answer `yes` the first time):
   ```
   sudo ssh -i /root/.ssh/acisi_offsite -p PORT USER@102.221.32.220 hostname
   ```
   Then make it the default for that host:
   ```
   printf 'Host 102.221.32.220\n  IdentityFile /root/.ssh/acisi_offsite\n' | sudo tee -a /root/.ssh/config
   ```

**B. Send the backup and the app code** (on the main server):
```
cd /opt/acisi/app && git pull
sudo bash deploy/dr/acisi-dr-send.sh USER@102.221.32.220 PORT
```

**C. Rebuild and time it** (on the Angani server). Copy the script there
first from the main server:
```
sudo scp -P PORT /opt/acisi/app/deploy/dr/acisi-rebuild-test.sh USER@102.221.32.220:
```
then on the Angani server:
```
sudo bash acisi-rebuild-test.sh ~/acisi-dr
```
Paste the backup private key when asked. Keep the window open until it
prints SUMMARY and "test copy deleted". The report is saved in
`/root/acisi-rebuild-test-*.txt`: send Claude the SUMMARY lines (no keys,
no patient data in them) to fill in the DR Test Report, Backup & Recovery
Policy and DHA log.

## Remote check-in fee: off / on

Since 1 Dec 2026 remote check-in is free (owner's decision). Nothing needs
setting: `CHECKIN_FEE_ENABLED` is off when it is missing. With it off, no
check-in M-Pesa prompt is sent, nothing is shown as owed, and the hourly
check lifts any fee restriction still in place.

Check it's off after deploying the release: check in from the website at a
test clinic. It should go straight to "You're checked in" with no prompt on
the phone, and the front desk queue shows "No fee".

After this release, everyone is asked once to accept the updated Terms of
Service (1 Dec 2026: "Checking in is free") at their next login. That's
expected.

To charge again later (first update the Terms of Service, "Checking in is
free" section, which promises patients and clinics notice before a fee
starts):

1. `sudo nano /etc/acisi/acisi.env`, add `CHECKIN_FEE_ENABLED=true` (keep
   `CHECKIN_FEE_AMOUNT_KES`, at least 50 on the live till).
2. `sudo systemctl restart acisi`
3. Check in once from your own phone and pay the prompt.

## ACISI QMS: queue management (release 2026-12-04)

ACISI QMS is the queue on its own, for hospitals that already have their own
system (first client: Strathmore Medical Centre). It also works inside a
normal ACISI clinic. How it works: `docs/QMS.md`.

**Deploy** (the database migration `20261204100000_qms` runs on start):

1. Backup first: `sudo systemctl start acisi-backup && sudo journalctl -u acisi-backup -n 5 --no-pager`
2. Update the app as in "Updating the app" above.
3. Check: `curl -s https://acisi.co.ke/api/qms/t/abcdefgh; echo`
   should print `{"error":"This ticket link is not valid."}` (the queue
   API answers; that ticket doesn't exist). "Cannot GET /api/qms/..." means
   the old version is still running: check `sudo -u acisi git -C
   /opt/acisi/app log --oneline -1`, the build output and the restart.

No settings to add: the queue is off for every clinic until you switch it on.

**Set up a queue-only client (e.g. Strathmore):**

1. Their administrator registers the hospital at acisi.co.ke/signup
   ("Register your clinic"). They become its clinic admin.
2. Owner site → Clinics → the hospital → "Queue management (ACISI QMS)":
   **Make queue-only** (this also switches the queue on). Their staff are logged
   out; when they log in again they see only Queue board, My desk, Queue
   alerts, Queue reports, Queue setup and Settings. Patient records,
   check-in, billing and every other clinical page are refused by the
   server, not only hidden.
3. Their admin, in the console:
   - Settings → second admin (the reminder banner asks for one), invite
     code for staff. Staff sign up at acisi.co.ke/signup with the code
     (any role; doctors pick the "General" department).
   - Queue setup → add the service points in visit order (for example
     Registration → Triage → Doctor, plus Lab, Cashier, Pharmacy with
     "Then: visit ends") and set "Then" for each.
   - Queue setup → Print poster. Put it at the entrance and the waiting
     area.
4. Each staff member opens My desk, picks their line and desk name
   ("Room 2"), and presses **Call next patient**.

**Rehearse before going live** (30 minutes, two phones):
issue a ticket at the Queue board with your own phone number, scan the
poster with a second phone, call both from My desk, send one to Lab with
"Come back to me", finish both, rate one visit 1 star with the word
"rude": a Low rating and a Worrying comment alert appear under Queue
alerts. Then cancel any leftover tickets.

**SMS:** every queue SMS goes through `sendSms` (Mobile Sasa). Only
Safaricom numbers get SMS (sender ID approved on Safaricom only). Patients
on Airtel or Telkom still get their number and live page (QR poster or
the number the front desk tells them) but no texts. Each visit sends about
3 SMS per step (ticket or "next is", "go to", plus the feedback link), all
counted in the clinic's SMS count.

**Phone numbers** are encrypted, used only for queue SMS, and deleted the
day after (hourly job `qms-daily-cleanup`, which also closes tickets left
open). The weekly summary goes to the clinic's admins by SMS on Monday
after 07:00.

**Detailed feedback per room (release 2026-12-05):** deploy as above;
the migration `20261205100000_qms_room_feedback` runs on start (additive;
undo only with the release: `prisma/rollback/20261205100000_qms_room_feedback.down.sql`).
After deploying, each clinic's admin opens Queue setup and checks the
**room type** of every service point (guessed from the name; "Other" asks
general questions). The Monday SMS summary wording changes (best and
lowest room, the first thing to work on).

**Check in from home (release 2026-12-06):** deploy as above; the
migration `20261206100000_qms_remote_checkin` runs on start (additive;
undo only with the release: `prisma/rollback/20261206100000_qms_remote_checkin.down.sql`).
Off for every clinic. To switch it on, the clinic admin opens Queue setup
→ Check in from home: ticks "Allow checking in from home", sets the hours
and the most per day, saves, and shares the link (WhatsApp, website,
flyers; never on the wall inside the clinic). **Reprint the QR poster**
after deploying: it now tells patients from home to scan it on arrival.
Rehearse: check in from home with your own Safaricom phone, take two
tickets at the Queue board, press Call next twice at the first desk (the
ticket from home is passed over and gets "your turn now"), then scan the
poster with the same phone: the next Call next calls it.

**Switch off:** owner site → the clinic → Make full clinic, then Switch off. Undo the database change only if the
release itself is rolled back: `prisma/rollback/20261204100000_qms.down.sql`.

## ACISI QMS: connecting a hospital system (API and webhooks)

For a hospital whose own records system should make queue tickets and
hear about calls (first: Strathmore). Guide for their IT team:
`docs/QMS-API.md` (send them that file). **Off** on the server until
`QMS_API_ENABLED=true`; then each clinic's admin makes its own keys.

**Deploy** (migration `20261225100000_qms_integration_api` runs on start;
additive: one encrypted column `qmsExternalRef` on `qms_tickets`, tables
`qms_api_keys` and `qms_webhooks`; undo only with the release:
`prisma/rollback/20261225100000_qms_integration_api.down.sql`):

1. Backup first, then "Updating the app".
2. Only when a hospital is ready to connect, switch it on:
   ```
   sudo sed -i '/^QMS_API_ENABLED=/d' /etc/acisi/acisi.env && echo 'QMS_API_ENABLED=true' | sudo tee -a /etc/acisi/acisi.env >/dev/null
   sudo systemctl restart acisi
   ```
3. Check: `curl -s https://acisi.co.ke/api/qms/v1/queue; echo` prints
   `{"error":"..."}` with a 401 (the API answers and wants a key). While
   the switch is off it is a 404 page.
4. The hospital's admin: Queue setup → **Connect your hospital system** →
   "Make a key" (shown once: hand it to IT through a password manager or
   in person, never by SMS, WhatsApp or email in plain text), and "Add an
   address" for webhooks (https only, the hospital's own server), then
   "Send a test".

What it holds: API keys only as a hash; the webhook signing secret and
the hospital's visit reference (`externalRef`) encrypted; the reference is
cleared the day after with the phone numbers. Webhooks carry ticket
numbers, rooms and times, never phone numbers. Every key and address
change is in the audit trail. An address that fails 100 times in a row is
switched off (audit `QMS_WEBHOOK_DISABLED`); "Send a test" switches it
back on.

**Switch off:** remove a key (Queue setup → Remove) to cut one system off
at once; or set `QMS_API_ENABLED=false` and restart to stop the API and
all webhooks for every clinic.

## Single sign-on (Microsoft 365 and Google Workspace)

Lets a hospital's staff sign in with their own work accounts (OpenID
Connect). The staff ID and PIN login always keeps working. ACISI keeps
the role: the hospital's directory only says who the person is. Admins
and doctors still enter their ACISI authenticator code. **Off** until
`SSO_ENABLED=true` on the server and the clinic admin fills in Settings →
Single sign-on.

**Deploy** (migration `20261226100000_staff_sso` runs on start; additive:
`staff.ssoSubject` and table `clinic_sso`, client secret encrypted; undo
only with the release: `prisma/rollback/20261226100000_staff_sso.down.sql`):

1. Backup first, then "Updating the app".
2. When a hospital wants it:
   ```
   sudo sed -i '/^SSO_ENABLED=/d' /etc/acisi/acisi.env && echo 'SSO_ENABLED=true' | sudo tee -a /etc/acisi/acisi.env >/dev/null
   sudo systemctl restart acisi
   ```
   `SSO_REDIRECT_BASE` defaults to `https://acisi.co.ke`; leave it.
3. The hospital's IT team registers ACISI as a web app:
   - **Microsoft:** Entra admin centre → App registrations → New
     registration, "Accounts in this organizational directory only",
     redirect (Web) `https://acisi.co.ke/api/staff/auth/sso/callback`;
     then Certificates & secrets → New client secret. They give the
     clinic admin the Directory (tenant) ID, Application (client) ID
     and the secret value.
   - **Google:** Google Cloud console (a project of their Workspace) →
     OAuth consent screen "Internal" → Credentials → OAuth client ID, Web
     application, same redirect address. They give the Client ID and
     secret.
4. The clinic admin: Settings → Single sign-on → fill in, email domain
   (e.g. `strathmore.edu`), tick "Switch on", Save. Then Settings → Staff
   & doctors → **Add work email** for each person (the first sign-in
   matches on it; after that ACISI knows the account by its ID).
5. Test: log out, "Sign in with your work account", type the work email,
   sign in at Microsoft/Google, land on the console. An admin is asked
   for the authenticator code.

Refused sign-ins are in the audit trail as `STAFF_SSO_REFUSED` with a
reason code (never the email). If the login page says "isn't linked",
the admin adds or corrects that person's work email. **Client secrets
expire** (Microsoft: at most 24 months): put the expiry date in the
calendar; the admin pastes the new one in Settings → Single sign-on.
Deactivating someone in ACISI stops their sign-in at once, whatever their
work account says.

**Switch off:** the admin unticks "Switch on" (that clinic), or
`SSO_ENABLED=false` and restart (everyone back to staff ID and PIN).

## Load test (ACISI QMS)

`npm run loadtest:qms` (script `scripts/loadtest/qmsLoadTest.ts`) plays a
busy queue against a running ACISI: staff desks calling and finishing,
the board, the alerts page, TVs and patients' ticket pages, all polling
as the real pages do. **Never against acisi.co.ke**: it refuses any
address but this computer unless given `--allow-remote`, and the seed
writes to whatever database `DATABASE_URL` points at. Use a copy.

```
npm run loadtest:qms -- seed
npm run loadtest:qms -- run --base-url http://localhost:3000 --minutes 10 --waiting 150 --arrivals-per-hour 300 --service-seconds 90 --tvs 4 --pid <app pid>
npm run loadtest:qms -- cleanup
```

It prints, per kind of request, how many, the 50/95/99th percentile
times and errors, and the app's peak memory and CPU (`--pid`). Results
of the 25 Dec 2026 run and what they do and don't show:
`docs/testing/qms-load-test-2026-12-25.md`.

## Switching ACISI's M-Pesa to production (Buy Goods till)

Do this only after the release that adds `MPESA_TILL_NUMBER` is deployed.
Nothing here prints a key.

1. Backup: `sudo systemctl start acisi-backup`
2. `sudo nano /etc/acisi/acisi.env` and set:
   ```
   MPESA_ENV=production
   MPESA_CONSUMER_KEY=<live key>
   MPESA_CONSUMER_SECRET=<live secret>
   MPESA_SHORTCODE=<the shortcode named in Safaricom's passkey email>
   MPESA_TILL_NUMBER=<till number>
   CHECKIN_FEE_AMOUNT_KES=100
   MPESA_PASSKEY=<live passkey>
   MPESA_CALLBACK_URL=https://acisi.co.ke/api/mpesa/callback
   ```
   With `MPESA_ENV=production` the app **refuses to start** (and the log
   says which setting) if `MPESA_TILL_NUMBER` is missing or equals
   `MPESA_SHORTCODE`, if `MPESA_SHORTCODE` is the sandbox code, if the
   callback is not `https://`, or if `CHECKIN_FEE_AMOUNT_KES` is below 50.
   After a restart, `sudo journalctl -u acisi -n 30 --no-pager | grep -A8 "Invalid environment"`
   shows the reason.
   There is no base-URL setting: `MPESA_ENV=production` selects
   `https://api.safaricom.co.ke`. Clinic checkout prompts switch off by
   themselves on a production server.
3. Check what is set (secrets show only their length):
   ```
   sudo grep -E '^(MPESA_ENV|MPESA_SHORTCODE|MPESA_TILL_NUMBER|MPESA_CALLBACK_URL)=' /etc/acisi/acisi.env
   sudo awk -F= '/^MPESA_(CONSUMER_KEY|CONSUMER_SECRET|PASSKEY)=/{print $1, "length", length($2)}' /etc/acisi/acisi.env
   ```
4. Check the live keys work (expect `200`):
   ```
   sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; printf "user = \"%s:%s\"\n" "$MPESA_CONSUMER_KEY" "$MPESA_CONSUMER_SECRET" | curl -s -o /dev/null -w "%{http_code}\n" -K - "https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials"'
   ```
5. Forget the sandbox login token (otherwise it is reused for up to an hour), then restart:
   ```
   sudo bash -c 'set -a; . /etc/acisi/acisi.env; set +a; redis-cli -u "$REDIS_URL" DEL mpesa:access_token'
   sudo systemctl restart acisi
   sleep 15; curl -s https://acisi.co.ke/healthz; echo
   sudo journalctl -u acisi -n 50 --no-pager | grep -iE "invalid environment|daraja" || echo "no config or Daraja errors"
   ```
6. Callback reachable from outside (expect `400`: it is live and refused an empty body):
   `curl -s -o /dev/null -w "%{http_code}\n" -X POST https://acisi.co.ke/api/mpesa/callback -H 'Content-Type: application/json' -d '{}'`
7. Real test: check in from your own phone and pay. Then
   `sudo journalctl -u acisi --since "10 min ago" --no-pager | grep "Check-in payment"`
   should show `"resultCode":0` and `"status":"PAID"` (no phone numbers).
   The M-Pesa SMS should name ACISI's till.

**Back to sandbox:** put the sandbox values back, remove `MPESA_TILL_NUMBER`,
and repeat steps 5–6.

## Backups

**What:** every night at about 02:00 EAT, `acisi-backup` writes encrypted files to
`/var/backups/acisi`:
- `acisi-db-<date>.dump.age`: the whole database
- `acisi-config-<date>.tar.age`: `acisi.env`, the Nginx site and the systemd unit
- `acisi-files-<date>.tar.age`: the uploaded patient files (once any exist)

Database and config backups older than 14 days are deleted, but only after a
successful backup. Only the newest 3 file archives are kept (uploaded files never
change, and each archive is as big as the whole uploads folder). The backup
refuses to run when the disk can't hold it with 1 GB to spare.

**Encryption:** `age`, to the public key in `/etc/acisi/backup-recipients.txt`.
The **private key is not on the server**. It lives in your password manager and
a second safe place (e.g. printed and locked away). Without it, the backups
can't be read. If you lose it, make a new key pair right away (see below):
older backups become unreadable, but newer ones are fine.

**Check backups:**
```
ls -lh /var/backups/acisi
sudo journalctl -u acisi-backup -n 20 --no-pager
```

**Run a backup now:** `sudo systemctl start acisi-backup`

**Practice restore (do this monthly):** it restores into a throwaway database
and compares row counts. The live database is never touched.
```
sudo acisi-restore-test
```
Paste the private key when asked. The key isn't shown on screen or saved to disk.

**Full restore (disaster recovery)**, e.g. onto a rebuilt server. It replaces
the live database, so run the practice restore on that file first. In a root
shell (`sudo -i`):
```
systemctl stop acisi
KEY=$(mktemp -p /run)
read -rsp "Paste the AGE-SECRET-KEY line: " S; echo; printf '%s\n' "$S" > "$KEY"; unset S
runuser -u postgres -- psql -c 'DROP DATABASE acisi WITH (FORCE)' -c 'CREATE DATABASE acisi OWNER acisi'
age -d -i "$KEY" /var/backups/acisi/acisi-db-<date>.dump.age | runuser -u postgres -- pg_restore -d acisi --no-owner --no-privileges --role=acisi --single-transaction --exit-on-error && echo "RESTORE OK"
rm -f "$KEY"
systemctl start acisi
exit
```

**Restore the uploaded files** (after a database restore, in the same root shell,
before `rm -f "$KEY"`):
```
install -d -o acisi -g acisi -m 700 /var/lib/acisi/uploads
age -d -i "$KEY" /var/backups/acisi/acisi-files-<date>.tar.age | tar -C /var/lib/acisi/uploads -xf -
chown -R acisi:acisi /var/lib/acisi/uploads
```

**Off-server copy:** each night's encrypted files also go to the ACISI
backup server at Angani (Nairobi). Set up and checks: "Off-server backup
copy (Angani)" below.

### Install or update the backup job

Files are copied, not linked, so the `acisi` app user can never change what
root runs. Use full paths: `acisiadmin` can't `cd` into `/opt/acisi` (only
`sudo` can read it).
```
D=/opt/acisi/app/deploy
sudo install -m 755 $D/backup/acisi-backup.sh /usr/local/sbin/acisi-backup
sudo install -m 755 $D/backup/acisi-restore-test.sh /usr/local/sbin/acisi-restore-test
sudo install -m 644 $D/systemd/acisi-backup.service $D/systemd/acisi-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now acisi-backup.timer
```

### Make a new backup key pair

```
age-keygen
```
This prints the key pair to the screen only. It saves nothing.
1. Save the `AGE-SECRET-KEY-1...` line in your password manager **and** a second safe place.
   Select it by **dragging** from the first `A` to the end: double-clicking stops at the
   hyphens and copies only the end part. A complete key is 74 characters on one line.
2. Put the `age1...` public key in the server's recipients file:
   `echo 'age1...' | sudo tee /etc/acisi/backup-recipients.txt`
3. Close the terminal window so the private key isn't left in the scrollback.

## HTTPS certificate

Let's Encrypt, renewed automatically by `certbot.timer`, using a Cloudflare API
token that can only edit DNS for acisi.co.ke (`/etc/letsencrypt/cloudflare.ini`,
root only). Check: `sudo certbot certificates` and `sudo certbot renew --dry-run`.

## Security in place

- SSH: key only, no root login, `MaxAuthTries 3` (`/etc/ssh/sshd_config.d/00-acisi-hardening.conf`)
- Firewall (ufw): only 22, 80, 443
- fail2ban on SSH: 5 failures in 10 min → 1 h ban. `sudo fail2ban-client status sshd`
- Automatic security updates (Ubuntu, PostgreSQL, Node.js). If an update needs a reboot,
  the server restarts by itself at **03:30 EAT**, after the 02:00 backup.

## Open items

- **Uptime alerts (G6):** built: "Uptime alert (Angani)" above. Open until
  it is installed on Angani and the stop/start test (step 4) is done.
- **USSD:** the Africa's Talking simulator test failed after the move
  ("network is experiencing technical problems"). The callback is
  `https://acisi.co.ke/api/ussd`. Fix before USSD goes live (Dec 2026 / early 2027).
  First check: `sudo grep "/api/ussd" /var/log/nginx/access.log | tail`.
- **Dependency security updates:** critical and high warnings cleared in the
  2026-11-03 release. Left: moderate warnings in `react-router` (needs v7) and in
  development-only tools. Re-run `npm audit` monthly.
- **Railway clean-up (after a week of stable running):** delete the Railway app
  service, **both** Postgres services and Redis, then the two `_railway-verify`
  TXT records in Cloudflare. Then delete `/var/lib/acisi-migration` on the server.
- **Africa's Talking:** record their written answer on where SMS content is processed.
