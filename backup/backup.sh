#!/bin/sh
# Nightly SQLite backup sidecar (see compose.yaml / DEPLOY.md).
# Uses SQLite's online backup API (sqlite3 .backup), which copies a consistent snapshot
# while the app keeps writing (WAL mode: readers don't block the writer).
set -eu
# The copies hold password hashes, like the database: only for this user
umask 077

DB="${BACKUP_DB:-/data/watchparty.db}"
DEST="${BACKUP_DIR:-/data/backups}"
KEEP="${BACKUP_KEEP:-7}"
HOUR="${BACKUP_HOUR:-3}" # UTC hour of the nightly run

log() { echo "[backup] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }
# Failures go to stderr too and stand out in `docker compose logs backup`
fail() {
  echo "[backup] $(date -u +%Y-%m-%dT%H:%M:%SZ) ERROR: $*" >&2
  echo "[backup] !!!!!!!!!! BACKUP FAILED: the previous backups were kept, nothing was rotated !!!!!!!!!!" >&2
}

backup() {
  mkdir -p "$DEST"
  if [ ! -f "$DB" ]; then
    log "no database at $DB yet, skipping"
    return 0
  fi
  ts="$(date -u +%Y%m%d-%H%M%S)"
  tmp="$DEST/.watchparty-$ts.db.partial"
  out="$DEST/watchparty-$ts.db"
  # .timeout waits for the app's write lock instead of failing with SQLITE_BUSY
  if ! sqlite3 "$DB" ".timeout 30000" ".backup '$tmp'"; then
    rm -f "$tmp"
    fail "sqlite3 .backup of $DB failed"
    return 1
  fi
  # Check the copy before it counts as a backup: a bad copy must never rotate a good one out
  check="$(sqlite3 "$tmp" 'PRAGMA integrity_check' 2>&1 || true)"
  if [ "$check" != "ok" ]; then
    rm -f "$tmp"
    fail "integrity_check of the new copy failed: $(printf '%s' "$check" | head -n 5 | tr '\n' ' ')"
    return 1
  fi
  mv "$tmp" "$out"
  log "wrote $out ($(wc -c <"$out") bytes, integrity_check ok)"
  # Keep the newest $KEEP backups (names sort chronologically); only verified copies get here
  ls -1 "$DEST"/watchparty-*.db 2>/dev/null | sort -r | tail -n +"$((KEEP + 1))" |
    while read -r old; do
      rm -f "$old"
      log "pruned $old"
    done
}

# Seconds until the next HOUR:00 UTC
seconds_until_next_run() {
  now="$(date -u +%s)"
  next="$(date -u -d "$(date -u +%Y-%m-%d) $(printf %02d "$HOUR"):00:00" +%s)"
  if [ "$next" -le "$now" ]; then
    next=$((next + 86400))
  fi
  echo $((next - now))
}

if [ "${1:-}" = "once" ]; then
  backup
  exit $?
fi

trap 'log "stopping"; exit 0' TERM INT

# Catch up right away if the newest backup is missing or older than a day
# (first start, or the stack was down during the nightly run)
latest="$(ls -1 "$DEST"/watchparty-*.db 2>/dev/null | sort -r | head -n 1 || true)"
if [ -z "$latest" ] || [ -n "$(find "$latest" -mmin +1440)" ]; then
  backup || true
fi

while true; do
  wait_s="$(seconds_until_next_run)"
  log "next backup in ${wait_s}s"
  # Background sleep + wait so SIGTERM is handled immediately
  sleep "$wait_s" &
  wait $!
  backup || true
done
