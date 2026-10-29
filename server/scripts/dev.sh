#!/usr/bin/env bash
# Local PocketBase with env from server/.env.dev (see .env.example).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$HERE/.."

if [ -f "$ROOT/.env.dev" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/.env.dev"
  set +a
fi

bash "$HERE/fetch-pocketbase.sh" >/dev/null
exec "$ROOT/bin/pocketbase" serve \
  --http "${PB_HTTP:-127.0.0.1:8090}" \
  --dir "$ROOT/pb_data" \
  --migrationsDir "$ROOT/pb_migrations" \
  --hooksDir "$ROOT/pb_hooks" \
  --publicDir "$ROOT/pb_public" \
  "$@"
