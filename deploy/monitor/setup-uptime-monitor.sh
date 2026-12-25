#!/usr/bin/env bash
# ACISI uptime alert (gap G6). Run ONCE as root on the Angani server
# (102.221.32.220), not on the main server: a monitor on the server it
# watches can't tell anyone when that server is down. Runbook: "Uptime alert
# (Angani)". Safe to run again: it only (re)writes its own files, and keeps
# the saved phone numbers and token unless you type new ones.
#
#   sudo bash setup-uptime-monitor.sh            # set up, or change numbers/token
#   sudo acisi-uptime-check --test               # send a test SMS now
#   sudo acisi-uptime-report                     # uptime per month, for records
#
# Every minute it opens https://acisi.co.ke/readyz (database, Redis and the
# once-a-minute queue job; falls back to /healthz before /readyz is
# deployed). After 3 failed checks in a row (about 3 minutes) it sends one
# SMS through Mobile Sasa, a reminder every hour while it stays down, and one
# "back up" SMS with how long it was down. Once a day it also checks the
# HTTPS certificate (SMS when under 14 days left) and, when the off-server
# backup vault is on this server, whether new backups keep arriving.
# The SMS text names no patient and no data: only "ACISI is down" and what failed.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }

CONF_DIR=/etc/acisi-monitor
CONF=$CONF_DIR/monitor.env
command -v curl >/dev/null || { apt-get update -q && apt-get install -y -q curl; }
command -v openssl >/dev/null || { apt-get update -q && apt-get install -y -q openssl; }

old_phones=""
old_token=""
if [[ -f $CONF ]]; then
  old_phones=$(sed -n 's/^ALERT_PHONES=//p' "$CONF")
  old_token=$(sed -n 's/^MOBILESASA_API_TOKEN=//p' "$CONF")
fi

echo "Phone numbers to alert, in 2547XXXXXXXX form (Safaricom), separated by commas."
[[ -n $old_phones ]] && echo "Press Enter to keep: $old_phones"
read -r -p "Numbers: " phones
phones=${phones:-$old_phones}
phones=${phones// /}
[[ $phones =~ ^254[17][0-9]{8}(,254[17][0-9]{8})*$ ]] || { echo "Use 2547XXXXXXXX (or 2541XXXXXXXX) numbers separated by commas." >&2; exit 1; }

echo "Mobile Sasa API token (the same one as MOBILESASA_API_TOKEN in /etc/acisi/acisi.env on the main server). It is not shown as you type."
[[ -n $old_token ]] && echo "Press Enter to keep the saved one."
read -r -s -p "Token: " token
echo
token=${token:-$old_token}
[[ -n $token ]] || { echo "A token is needed to send the SMS." >&2; exit 1; }
[[ $token =~ ^[A-Za-z0-9._|=+/-]+$ ]] || { echo "That token has characters a Mobile Sasa token doesn't have." >&2; exit 1; }

id -u acisi-monitor >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin acisi-monitor
install -d -m 700 -o root -g root "$CONF_DIR"
umask 077
cat >"$CONF.tmp" <<EOF
# ACISI uptime monitor settings (root only). Rewritten by setup-uptime-monitor.sh.
ALERT_PHONES=$phones
MOBILESASA_API_TOKEN=$token
MOBILESASA_SENDER_ID=ACISI
SITE_URL=https://acisi.co.ke
FAIL_THRESHOLD=3
REMIND_MINUTES=60
CERT_WARN_DAYS=14
EOF
mv "$CONF.tmp" "$CONF"
chmod 600 "$CONF"
umask 022

cat >/usr/local/sbin/acisi-uptime-check <<'CHECK'
#!/usr/bin/env bash
# One check of ACISI (run every minute by acisi-uptime.timer). Settings come
# from /etc/acisi-monitor/monitor.env through systemd (or are read here when
# run by hand as root). State and the check history: /var/lib/acisi-monitor.
set -uo pipefail
if [[ $EUID -eq 0 ]]; then
  # Run by hand with sudo: read the settings, then run as the monitor's own
  # user so the files in /var/lib/acisi-monitor keep the right owner.
  set -a; . /etc/acisi-monitor/monitor.env; set +a
  exec runuser -u acisi-monitor -- "$0" "$@"
fi
: "${ALERT_PHONES:?missing}" "${MOBILESASA_API_TOKEN:?missing}"
SITE_URL=${SITE_URL:-https://acisi.co.ke}
FAIL_THRESHOLD=${FAIL_THRESHOLD:-3}
REMIND_MINUTES=${REMIND_MINUTES:-60}
CERT_WARN_DAYS=${CERT_WARN_DAYS:-14}
SENDER=${MOBILESASA_SENDER_ID:-ACISI}
export TZ=Africa/Nairobi # times in the SMS are Kenya time, whatever the server's clock zone
STATE=${STATE_DIRECTORY:-/var/lib/acisi-monitor}
mkdir -p "$STATE"
now=$(date +%s)

log() { logger -t acisi-uptime "$*"; echo "$*"; }
get() { [[ -f $STATE/$1 ]] && cat "$STATE/$1" || echo "${2:-}"; }
put() { printf '%s\n' "$2" >"$STATE/$1.tmp" && mv "$STATE/$1.tmp" "$STATE/$1"; }

sms() {
  local text=$1 phone ok=0 code
  IFS=',' read -r -a list <<<"$ALERT_PHONES"
  for phone in "${list[@]}"; do
    code=$(curl -sS -o "$STATE/sms-answer" -w '%{http_code}' --max-time 20 \
      -H "Authorization: Bearer $MOBILESASA_API_TOKEN" -H 'Content-Type: application/json' -H 'Accept: application/json' \
      --data "{\"senderID\":\"$SENDER\",\"phone\":\"$phone\",\"message\":\"$text\"}" \
      "${MOBILESASA_SEND_URL:-https://api.mobilesasa.com/v1/send/message}" 2>/dev/null) || code=000
    if [[ $code == 200 ]] && grep -Eq '"responseCode" *: *"0200"|"status" *: *true' "$STATE/sms-answer"; then
      ok=1
    else
      log "SMS to ${phone:0:6}... not accepted (HTTP $code)"
    fi
  done
  rm -f "$STATE/sms-answer"
  ((ok == 1))
}

mins() { local s=$1; if ((s < 3600)); then echo "$((s / 60)) min"; else echo "$((s / 3600)) h $(((s % 3600) / 60)) min"; fi; }

if [[ ${1:-} == --test ]]; then
  if sms "ACISI monitor test: alerts from the Angani server reach this phone. $(date '+%d %b %H:%M')"; then log "test SMS sent"; exit 0; else log "test SMS failed"; exit 1; fi
fi

# 1. Is ACISI answering? /readyz (deep), else /healthz while /readyz isn't deployed.
body=$(curl -sS --max-time 20 -w '\n%{http_code}' "$SITE_URL/readyz" 2>/dev/null) || body=$'\n000'
code=${body##*$'\n'}
body=${body%$'\n'*}
if [[ $code == 404 ]]; then
  body=$(curl -sS --max-time 20 -w '\n%{http_code}' "$SITE_URL/healthz" 2>/dev/null) || body=$'\n000'
  code=${body##*$'\n'}
  body=${body%$'\n'*}
fi
if [[ $code == 200 && $body == *'"status":"ok"'* ]]; then
  result=up
  what=""
else
  result=down
  if [[ $code == 000 ]]; then what="no answer from the server"
  elif [[ $body == *'"checks"'* ]]; then
    what=$(grep -o '"[a-zA-Z]*":"fail"' <<<"$body" | cut -d'"' -f2 | paste -sd, - | sed 's/,/, /g;s/redis/Redis/;s/queueJobs/queue job/')
    what="failing: ${what:-unknown}"
  else what="HTTP $code"
  fi
fi
month=$(date +%Y-%m)
printf '%s,%s,%s\n' "$(date -Is)" "$result" "$code" >>"$STATE/checks-$month.csv"
find "$STATE" -maxdepth 1 -name 'checks-*.csv' -mtime +400 -delete

fails=$(get fails 0)
alerted=$(get alerted 0)
if [[ $result == up ]]; then
  if [[ $alerted != 0 ]]; then
    since=$(get down-since "$now")
    sms "ACISI is back up ($(date '+%H:%M')). It was down about $(mins $((now - since)))." && log "recovered, SMS sent" || log "recovered, SMS failed"
    printf '%s,recovered,down %s\n' "$(date -Is)" "$(mins $((now - since)))" >>"$STATE/incidents.csv"
  fi
  put fails 0; put alerted 0; rm -f "$STATE/down-since"
else
  ((fails == 0)) && put down-since "$now"
  fails=$((fails + 1)); put fails "$fails"
  log "check failed ($fails in a row): $what"
  if ((fails >= FAIL_THRESHOLD)); then
    if [[ $alerted == 0 ]]; then
      since=$(get down-since "$now")
      sms "ACISI ALERT: acisi.co.ke is down since $(date -d "@$since" '+%H:%M') ($what). Runbook: Uptime alert." && put alerted "$now" && log "down, SMS sent"
      printf '%s,down,%s\n' "$(date -Is)" "$what" >>"$STATE/incidents.csv"
    elif ((now - alerted >= REMIND_MINUTES * 60)); then
      since=$(get down-since "$now")
      sms "ACISI still down, for $(mins $((now - since))) ($what)." && put alerted "$now" && log "still down, reminder sent"
    fi
  fi
fi

# 2. Once a day: the HTTPS certificate, and the backup vault when it is on this server.
if (( now - $(get daily 0) >= 86400 )); then
  put daily "$now"
  host=${SITE_URL#https://}; host=${host%%/*}
  end=$(echo | timeout 20 openssl s_client -connect "$host:443" -servername "$host" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  if [[ -n $end ]]; then
    days=$(( ($(date -d "$end" +%s) - now) / 86400 ))
    if ((days < CERT_WARN_DAYS)); then sms "ACISI: the HTTPS certificate for $host ends in $days days. Check certbot on the main server."; log "certificate: $days days left"; fi
  fi
  if [[ -r /srv/acisi-backups/STATUS ]] && grep -q '^WARNING' /srv/acisi-backups/STATUS; then
    sms "ACISI: no new backup has reached the Angani copy for a day or more. Check the nightly backup." ; log "backup vault warning sent"
  fi
fi
exit 0
CHECK
chmod 755 /usr/local/sbin/acisi-uptime-check

cat >/usr/local/sbin/acisi-uptime-report <<'REPORT'
#!/usr/bin/env bash
# Uptime per month from the checks the monitor made (one per minute), and the incidents.
STATE=/var/lib/acisi-monitor
shopt -s nullglob
printf '%-8s %8s %8s %9s\n' Month Checks Down Uptime
for f in "$STATE"/checks-*.csv; do
  m=${f##*checks-}; m=${m%.csv}
  total=$(wc -l <"$f"); down=$(grep -c ',down,' "$f")
  awk -v m="$m" -v t="$total" -v d="$down" 'BEGIN { printf "%-8s %8d %8d %8.3f%%\n", m, t, d, (t ? 100 * (t - d) / t : 0) }'
done
echo
echo "Incidents (time, event, detail):"
[[ -f $STATE/incidents.csv ]] && cat "$STATE/incidents.csv" || echo "none recorded"
echo
echo "Note: a failed check can be the Angani server's own network; one failed minute alone isn't an outage."
REPORT
chmod 755 /usr/local/sbin/acisi-uptime-report

cat >/etc/systemd/system/acisi-uptime.service <<'UNIT'
[Unit]
Description=ACISI: check acisi.co.ke is up and SMS the owner when it isn't
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=acisi-monitor
Group=acisi-monitor
EnvironmentFile=/etc/acisi-monitor/monitor.env
ExecStart=/usr/local/sbin/acisi-uptime-check
StateDirectory=acisi-monitor
StateDirectoryMode=0750
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
TimeoutStartSec=120
UNIT
cat >/etc/systemd/system/acisi-uptime.timer <<'UNIT'
[Unit]
Description=ACISI uptime check every minute

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
AccuracySec=5s

[Install]
WantedBy=timers.target
UNIT

# Lets "sudo acisi-uptime-check --test" and the report use the same state folder.
install -d -m 750 -o acisi-monitor -g acisi-monitor /var/lib/acisi-monitor
systemctl daemon-reload
systemctl enable --now acisi-uptime.timer >/dev/null
echo
echo "Done. Checking every minute. Next:"
echo "  1. sudo acisi-uptime-check --test   and check the SMS arrives on every number."
echo "  2. systemctl list-timers acisi-uptime.timer     (shows the next run)"
echo "  3. journalctl -t acisi-uptime -n 20 --no-pager  (shows the last checks)"
