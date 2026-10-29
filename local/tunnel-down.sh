#!/usr/bin/env bash
# Гасит туннель и возвращает n8n к исходному docker-compose.yml (WEBHOOK_URL=localhost).
set -euo pipefail

N8N_DIR="${N8N_DIR:-$HOME/Рабочий стол/Проекты/n8n}"

docker rm -f n8n-tunnel >/dev/null 2>&1 || true
docker compose -p n8n -f "$N8N_DIR/docker-compose.yml" up -d --remove-orphans n8n

echo "✓ Туннель остановлен, n8n снова только на http://localhost:5678"
echo "  Telegram Trigger без HTTPS работать не будет: деактивируй workflow, чтобы не было ошибок в логах."
