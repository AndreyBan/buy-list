#!/usr/bin/env bash
# Поднимает HTTPS-туннель к локальному n8n и перезапускает n8n с новым WEBHOOK_URL.
# После перезапуска n8n сам перерегистрирует webhook у активных Telegram Trigger.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
N8N_DIR="${N8N_DIR:-$HOME/Рабочий стол/Проекты/n8n}"
compose() { docker compose -p n8n -f "$N8N_DIR/docker-compose.yml" -f "$HERE/docker-compose.tunnel.yml" "$@"; }

echo "→ Запускаю туннель..."
compose up -d --force-recreate cloudflared

# Адрес выдаётся до подключения, поэтому ждём ещё и "Registered tunnel connection":
# если подключение падает, контейнер перезапускается с новым адресом.
URL=""
for _ in $(seq 1 45); do
  LOGS="$(docker logs n8n-tunnel 2>&1)"
  if grep -q 'Registered tunnel connection' <<<"$LOGS"; then
    URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' <<<"$LOGS" | tail -1 || true)"
    break
  fi
  sleep 1
done
RESTARTS="$(docker inspect n8n-tunnel --format '{{.RestartCount}}')"
if [ -z "$URL" ] || [ "$RESTARTS" != "0" ]; then
  echo "✗ Туннель не подключился (перезапусков: $RESTARTS). Логи: docker logs n8n-tunnel" >&2
  exit 1
fi

echo "→ Перезапускаю n8n с WEBHOOK_URL=$URL/"
WEBHOOK_URL="$URL/" compose up -d n8n

echo "→ Жду, пока n8n поднимется..."
for _ in $(seq 1 60); do
  curl -sf -o /dev/null "http://localhost:5678/healthz" && break
  sleep 1
done
# DNS нового поддомена trycloudflare расходится не мгновенно
OK=""
for _ in $(seq 1 30); do
  curl -sf -o /dev/null "$URL/healthz" && OK=1 && break
  sleep 2
done
if [ -z "$OK" ]; then
  echo "✗ n8n не отвечает через туннель: $URL/healthz. Логи: docker logs n8n-tunnel, docker logs n8n" >&2
  exit 1
fi

cat <<EOF

✓ Готово
  Туннель:          $URL
  Редактор n8n:     http://localhost:5678  (как и раньше)
  Webhook Алисы:    $URL/webhook/alice-buylist
  Проверка Telegram: https://api.telegram.org/bot<TOKEN>/getWebhookInfo

Если workflow был активен, Telegram webhook уже перерегистрирован.
Если нет, открой workflow и включи Active.
Адрес меняется при каждом запуске этого скрипта: для Алисы его нужно обновлять в консоли Диалогов.
EOF
