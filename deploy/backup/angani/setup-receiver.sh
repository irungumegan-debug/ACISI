#!/usr/bin/env bash
# Run ONCE as root on the ACISI backup server at Angani (102.221.32.220):
#   sudo bash setup-receiver.sh 'ssh-ed25519 AAAA... acisi-offsite-copy'
# (the one line shown by the main server; runbook "Off-server backup copy
# (Angani)"). Safe to run again: it only (re)writes its own files.
#
# Sets up:
# - user acisi-backup (no password) whose SSH key can only WRITE new files
#   into /srv/acisi-backups/incoming (rrsync -wo -no-del): no shell, no
#   reading, no deleting, no port forwarding;
# - /srv/acisi-backups/vault, root only: every 10 minutes acisi-backup-vault
#   moves each finished, encrypted backup there and never overwrites one, so
#   even a broken-into main server can't delete or replace the copies here;
# - retention in the vault (35 days of database/config backups, newest 5
#   file archives), only while new backups keep arriving;
# - a warning in the system log, and in /srv/acisi-backups/STATUS, when no
#   new database backup has arrived for 26 hours.
set -euo pipefail

PUBKEY=${1:?Usage: sudo bash setup-receiver.sh 'ssh-ed25519 AAAA... acisi-offsite-copy'}
[[ $EUID -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }
[[ $PUBKEY =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ .*)?$ ]] || { echo "That doesn't look like an ssh-ed25519 public key line." >&2; exit 1; }

BACKUP_USER=acisi-backup
BASE=/srv/acisi-backups
HOME_DIR=/var/lib/acisi-backup

command -v rsync >/dev/null || { apt-get update -q && apt-get install -y -q rsync; }
RRSYNC=$(command -v rrsync || true)
if [[ -z $RRSYNC && -f /usr/share/doc/rsync/scripts/rrsync.gz ]]; then
  gunzip -c /usr/share/doc/rsync/scripts/rrsync.gz >/usr/local/bin/rrsync
  chmod 755 /usr/local/bin/rrsync
  RRSYNC=/usr/local/bin/rrsync
fi
[[ -n $RRSYNC ]] || { echo "rrsync not found (it comes with the rsync package)." >&2; exit 1; }
# Write-only, and (where this rrsync supports it) no --delete or --remove:
# the main server can add files but never take any away.
RRSYNC_OPTS="-wo -munge"
if "$RRSYNC" -h 2>&1 | grep -q -- '-no-del'; then
  RRSYNC_OPTS="$RRSYNC_OPTS -no-del"
else
  echo "Note: this rrsync can't refuse deletes; files are safe once moved to the vault (within 10 minutes)." >&2
fi

if ! id -u "$BACKUP_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$HOME_DIR" --create-home --shell /bin/sh "$BACKUP_USER"
fi
passwd -l "$BACKUP_USER" >/dev/null

install -d -m 755 -o root -g root "$BASE"
install -d -m 700 -o "$BACKUP_USER" -g "$BACKUP_USER" "$BASE/incoming"
install -d -m 700 -o root -g root "$BASE/vault"
install -d -m 700 -o "$BACKUP_USER" -g "$BACKUP_USER" "$HOME_DIR/.ssh"
printf 'restrict,command="%s %s %s/incoming" %s\n' "$RRSYNC" "$RRSYNC_OPTS" "$BASE" "$PUBKEY" >"$HOME_DIR/.ssh/authorized_keys"
chown "$BACKUP_USER:$BACKUP_USER" "$HOME_DIR/.ssh/authorized_keys"
chmod 600 "$HOME_DIR/.ssh/authorized_keys"

cat >/usr/local/sbin/acisi-backup-vault <<'VAULT'
#!/usr/bin/env bash
# Moves finished backups from incoming/ into the root-only vault, keeps the
# vault tidy, and warns when backups stop arriving. Run by acisi-backup-vault.timer.
set -euo pipefail
umask 077
BASE=/srv/acisi-backups
IN=$BASE/incoming
VAULT=$BASE/vault
KEEP_DAYS=35
KEEP_FILE_COPIES=5
STALE_HOURS=26
NAME_RE='^acisi-(db|config|files)-[0-9]{8}-[0-9]{6}\.(dump|tar)\.age$'

for f in "$IN"/*; do
  [[ -f $f ]] || continue
  n=$(basename "$f")
  if [[ ! $n =~ $NAME_RE ]]; then
    # rsync's own half-written files start with a dot and aren't matched by *;
    # anything else unexpected is removed.
    logger -t acisi-backup-vault "removed unexpected file: $n"
    rm -f -- "$f"
    continue
  fi
  if [[ "$(head -c 21 "$f")" != "age-encryption.org/v1" ]]; then
    logger -p user.warning -t acisi-backup-vault "not an age-encrypted file, removed: $n"
    rm -f -- "$f"
    continue
  fi
  if [[ -e $VAULT/$n ]]; then
    logger -t acisi-backup-vault "already in the vault, kept the vault copy: $n"
    rm -f -- "$f"
    continue
  fi
  mv -n -- "$f" "$VAULT/$n"
  chown root:root "$VAULT/$n"
  chmod 600 "$VAULT/$n"
  logger -t acisi-backup-vault "stored: $n ($(du -h "$VAULT/$n" | cut -f1))"
done

newest_db=$(find "$VAULT" -maxdepth 1 -name 'acisi-db-*.dump.age' -printf '%T@ %f\n' | sort -n | tail -n 1)
now=$(date +%s)
if [[ -z $newest_db ]]; then
  age_h=-1
else
  age_h=$(((now - ${newest_db%%.*}) / 3600))
fi

# Prune only while backups keep arriving, so a broken link never empties the vault.
if ((age_h >= 0 && age_h < 72)); then
  find "$VAULT" -maxdepth 1 -type f \( -name 'acisi-db-*.dump.age' -o -name 'acisi-config-*.tar.age' \) -mtime +$((KEEP_DAYS - 1)) -print -delete | while read -r gone; do
    logger -t acisi-backup-vault "older than $KEEP_DAYS days, deleted: $(basename "$gone")"
  done
  find "$VAULT" -maxdepth 1 -type f -name 'acisi-files-*.tar.age' -print | sort | head -n -"$KEEP_FILE_COPIES" | xargs -r rm -v -- | while read -r gone; do
    logger -t acisi-backup-vault "$gone"
  done
fi

{
  echo "Checked: $(date -Is)"
  echo "Newest database backup: ${newest_db#* }"
  echo "Hours since it arrived: $age_h"
  echo "Database backups kept: $(find "$VAULT" -maxdepth 1 -name 'acisi-db-*' | wc -l)"
  echo "Space left: $(df -h --output=avail "$VAULT" | tail -n 1 | tr -d ' ')"
  if ((age_h < 0 || age_h >= STALE_HOURS)); then echo "WARNING: no new database backup for $STALE_HOURS hours or more"; else echo "OK"; fi
} >"$BASE/STATUS.tmp"
chmod 644 "$BASE/STATUS.tmp"
mv "$BASE/STATUS.tmp" "$BASE/STATUS"
if ((age_h < 0 || age_h >= STALE_HOURS)); then
  logger -p user.warning -t acisi-backup-vault "WARNING: no new ACISI database backup for $STALE_HOURS hours or more"
fi
VAULT
chmod 755 /usr/local/sbin/acisi-backup-vault

cat >/etc/systemd/system/acisi-backup-vault.service <<'UNIT'
[Unit]
Description=ACISI: move received backups into the vault and check they keep arriving

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/acisi-backup-vault
UNIT
cat >/etc/systemd/system/acisi-backup-vault.timer <<'UNIT'
[Unit]
Description=Every 10 minutes: ACISI backup vault

[Timer]
OnBootSec=2min
OnUnitActiveSec=10min

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now acisi-backup-vault.timer >/dev/null

echo "Ready. Incoming: $BASE/incoming (write-only for $BACKUP_USER). Vault: $BASE/vault (root only)."
echo "This server's SSH host key fingerprint (compare it on the main server):"
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
