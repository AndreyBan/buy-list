#!/usr/bin/env bash
# Ежедневная копия pb_data с ротацией 14 дней. Cron (root):
#   17 3 * * * /opt/pocketbase/backup.sh
set -euo pipefail

SRC=/opt/pocketbase/pb_data
DST=/var/backups/pocketbase
KEEP_DAYS=14

mkdir -p "$DST"
chmod 700 "$DST"
STAMP=$(date +%F)
# sqlite .backup даёт согласованную копию без остановки сервиса.
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
for db in data.db auxiliary.db; do
  [ -f "$SRC/$db" ] && sqlite3 "$SRC/$db" ".backup '$TMP/$db'"
done
cp -r "$SRC/storage" "$TMP/" 2>/dev/null || true
tar czf "$DST/pb_data-$STAMP.tgz" -C "$TMP" .
find "$DST" -name 'pb_data-*.tgz' -mtime +"$KEEP_DAYS" -delete
