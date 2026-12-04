#!/usr/bin/env bash
# Nightly off-server copy of the encrypted backups to the ACISI backup server
# at Angani (Nairobi, Kenya). Installed as /etc/acisi/backup-offsite.sh;
# acisi-backup runs it with tonight's new backup files as arguments.
#
# The files are already encrypted with age before they leave this server
# (the private key is on neither server). The Angani side accepts writes
# only (rrsync -wo) into an "incoming" folder, and its own root job moves
# each file into a vault this server can't reach, so someone who breaks
# into this server can't read, delete or overwrite the off-server copies.
#
# Settings: /etc/acisi/backup-offsite.conf (OFFSITE_HOST, OFFSITE_PORT,
# OFFSITE_USER). SSH key: /root/.ssh/acisi_offsite_copy (used for nothing
# else). Runbook: "Off-server backup copy (Angani)".
set -euo pipefail
umask 077

CONF=/etc/acisi/backup-offsite.conf
KEY=/root/.ssh/acisi_offsite_copy
STATUS_DIR=/var/lib/acisi-offsite
TRIES=3

# shellcheck source=/dev/null
. "$CONF"
: "${OFFSITE_HOST:?OFFSITE_HOST missing in $CONF}" "${OFFSITE_PORT:?OFFSITE_PORT missing in $CONF}"
OFFSITE_USER=${OFFSITE_USER:-acisi-backup}
(($# > 0)) || { echo "No files to copy." >&2; exit 1; }

ssh_cmd="ssh -i $KEY -p $OFFSITE_PORT -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4"

for attempt in $(seq 1 "$TRIES"); do
  # No --partial: an interrupted file must never appear under its real name.
  # rsync checks every file's checksum after the transfer.
  if rsync -t --chmod=F600 --timeout=120 -e "$ssh_cmd" "$@" "$OFFSITE_USER@$OFFSITE_HOST:"; then
    install -d -m 755 "$STATUS_DIR"
    {
      date -Is
      for f in "$@"; do basename "$f"; done
    } >"$STATUS_DIR/last-ok.tmp"
    chmod 644 "$STATUS_DIR/last-ok.tmp"
    mv "$STATUS_DIR/last-ok.tmp" "$STATUS_DIR/last-ok"
    echo "Off-server copy to $OFFSITE_HOST: $# file(s) sent."
    exit 0
  fi
  echo "Off-server copy attempt $attempt of $TRIES failed." >&2
  ((attempt < TRIES)) && sleep $((attempt * 60))
done
echo "OFF-SERVER COPY FAILED: tonight's backup is only on this server." >&2
exit 1
