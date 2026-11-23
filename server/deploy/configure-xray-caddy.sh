#!/usr/bin/env bash
set -Eeuo pipefail

cd /opt/n8n
pocketbase_ip=${1:-}
server_ip=83.141.68.214
n8n_domain=n8n.ab-dev.ru
pocketbase_domain=pocketbase.ab-dev.ru

check_dns() {
    if ! getent ahostsv4 "$1" | awk -v ip="$server_ip" '$1 == ip { found = 1 } END { exit !found }'; then
        echo "$1 must resolve to $server_ip for HTTP-01." >&2
        exit 1
    fi
}

check_dns "$n8n_domain"
if [[ -n $pocketbase_ip ]]; then
    check_dns "$pocketbase_domain"
fi

backup=$(mktemp -d /opt/n8n/xray-caddy-backup.XXXXXXXX)
cp -p Caddyfile docker-compose.yml "$backup/"
echo "Configuration backup: $backup"

rollback() {
    trap - ERR
    echo "Restoring configuration from $backup" >&2
    cp -p "$backup/Caddyfile" "$backup/docker-compose.yml" .
    docker compose up -d --pull never --no-deps --force-recreate n8n caddy
    exit 1
}

python3 - "$backup" "$pocketbase_ip" <<'PY'
from ipaddress import IPv4Address
from pathlib import Path
import re
import sys

backup = Path(sys.argv[1])
pocketbase = IPv4Address(sys.argv[2]) if sys.argv[2] else None
compose = Path("docker-compose.yml").read_text()
caddyfile = Path("Caddyfile").read_text()
caddy_key = "  caddy:\n"
n8n_key = "  n8n:\n"
environment_key = "    environment:\n"
if compose.count(caddy_key) != 1 or compose.count(n8n_key) != 1:
    raise SystemExit("Unexpected Compose service layout")
before, n8n = compose.split(n8n_key, 1)
before = before.replace('    profiles: ["local-tls"]\n', "", 1)
before, changed = re.subn(
    r'^      - "(?:127\.0\.0\.1:)?(?:443|8443):443"$',
    '      - "127.0.0.1:8443:443"',
    before,
    flags=re.MULTILINE,
)
if changed != 1 or '      - "80:80"\n' not in before:
    raise SystemExit("Expected a single Caddy TLS mapping and public port 80")
n8n = re.sub(r'^    ports:\n      - "(?:83\.141\.68\.214|127\.0\.0\.1):8443:5678"\n', "", n8n, flags=re.MULTILINE)
if "    ports:\n" in n8n or n8n.count(environment_key) != 1:
    raise SystemExit("Unexpected n8n port or environment layout")

settings = {
    "N8N_HOST": "n8n.ab-dev.ru",
    "N8N_PROTOCOL": "https",
    "N8N_PROXY_HOPS": "1",
    "WEBHOOK_URL": "https://n8n.ab-dev.ru/",
    "N8N_EDITOR_BASE_URL": "https://n8n.ab-dev.ru/",
}
for key in settings:
    n8n = re.sub(rf"^      - {key}=.*\n", "", n8n, flags=re.MULTILINE)
variables = "".join(f"      - {key}={value}\n" for key, value in settings.items())
n8n = n8n.replace(environment_key, environment_key + variables, 1)

def add_site(config, domain, upstream):
    start = f"# Buy List: {domain}"
    end = f"# End Buy List: {domain}"
    block = f"""{start}
{domain} {{
    tls {{
        issuer acme {{
            disable_tlsalpn_challenge
        }}
    }}
    reverse_proxy {upstream}
}}
{end}
"""
    pattern = rf"^{re.escape(start)}\n.*?^{re.escape(end)}\n"
    if re.search(pattern, config, flags=re.MULTILINE | re.DOTALL):
        return re.sub(pattern, lambda _: block, config, count=1, flags=re.MULTILINE | re.DOTALL)
    if re.search(rf"^\s*(?:https://)?{re.escape(domain)}\s*\{{", config, flags=re.MULTILINE):
        raise SystemExit(f"Existing Caddy site needs review: {domain}")
    return config.rstrip() + "\n\n" + block

caddyfile = add_site(caddyfile, "n8n.ab-dev.ru", "n8n:5678")
if pocketbase:
    caddyfile = add_site(caddyfile, "pocketbase.ab-dev.ru", f"{pocketbase}:8090")

(backup / "docker-compose.new.yml").write_text(before + n8n_key + n8n)
(backup / "Caddyfile.new").write_text(caddyfile)
PY

trap rollback ERR
cp "$backup/docker-compose.new.yml" docker-compose.yml
cp "$backup/Caddyfile.new" Caddyfile
docker compose config --quiet
docker compose run --rm --no-deps --pull never caddy caddy adapt --config /etc/caddy/Caddyfile --validate >/dev/null
docker compose up -d --pull never --no-deps n8n caddy
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile

check_https() {
    local domain=$1 path=$2 attempt
    for attempt in {1..40}; do
        if curl --noproxy '*' --fail --silent --max-time 4 \
            --resolve "$domain:8443:127.0.0.1" "https://$domain:8443$path"; then
            echo
            return 0
        fi
        sleep 3
    done
    echo "HTTPS check failed for $domain" >&2
    return 1
}

check_https "$n8n_domain" /healthz
if [[ -n $pocketbase_ip ]]; then
    check_https "$pocketbase_domain" /api/health
fi
echo 'Caddy HTTPS is ready on 127.0.0.1:8443. Xray was not reconfigured.'
