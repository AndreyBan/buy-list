#!/usr/bin/env bash
set -euo pipefail

src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
target=/opt/pocketbase

if [[ -e $target || -e /etc/systemd/system/pocketbase.service ]]; then
    echo "PocketBase installation already exists; review it before continuing." >&2
    exit 1
fi

if ! id pocketbase >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$target" --shell /usr/sbin/nologin pocketbase
fi

install -d -m 0755 "$target"
install -d -m 0750 -o pocketbase -g pocketbase "$target/pb_data"
install -d -m 0755 "$target/pb_public/apk"
install -m 0755 "$src/bin/pocketbase" "$target/pocketbase"
install -m 0755 "$src/deploy/backup.sh" "$target/backup.sh"
cp -R "$src/pb_hooks" "$src/pb_migrations" "$target/"
cp -R "$src/pb_public/." "$target/pb_public/"
chmod -R u=rwX,go=rX "$target/pb_hooks" "$target/pb_migrations" "$target/pb_public"
secret=$(openssl rand -hex 32)
(
    umask 077
    printf 'PUBLIC_BASE_URL=https://pocketbase.ab-dev.ru\nBUYLIST_N8N_URL=https://n8n.ab-dev.ru\nBUYLIST_SECRET=%s\n' "$secret" > "$target/.env"
)
install -m 0644 "$src/deploy/pocketbase.service" /etc/systemd/system/pocketbase.service
systemctl daemon-reload
systemctl enable --now pocketbase.service
curl --fail --silent --show-error --retry 5 --retry-connrefused --max-time 5 http://127.0.0.1:8090/api/health
echo
