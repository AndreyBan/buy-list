# Сервер (боевой n8n)

**n8n:** https://3552083-hi85986.twc1.net
**SSH:** `ssh root@45.91.236.212` (вход по ключу `~/.ssh/id_ed25519`)

Развёрнуто 25.10.2026. Порядок настройки workflow — в [README.md](README.md), раздел 2; туннель из [LOCAL.md](LOCAL.md) здесь не нужен.

## Что где

| Что | Где |
|---|---|
| n8n 2.44.6 (Docker) | `/opt/n8n/docker-compose.yml`, слушает только `127.0.0.1:5678` |
| Ключ шифрования n8n | `/opt/n8n/.env` (root, 600). **Не терять**: без него credentials в базе не расшифруются |
| Данные n8n (workflow, credentials, история) | Docker volume `n8n_n8n_data` |
| HTTPS-прокси | nginx, `/etc/nginx/sites-available/n8n` (443 → n8n) |
| Сертификат | Let's Encrypt, `/etc/letsencrypt/live/3552083-hi85986.twc1.net/`, автопродление через `certbot.timer`, после продления nginx перезагружается |
| Swap | `/swapfile`, 2 ГБ (на сервере 1 ГБ RAM) |

Порт 80 (`default`, сайт darts) не тронут. Сертификат продлевается через его webroot `/var/www/html/public/darts/dist`, поэтому если этот сайт переедет, нужно поправить `/etc/letsencrypt/renewal/3552083-hi85986.twc1.net.conf`.

На этом же сервере работают VPN (OpenVPN, Xray), MTProto-прокси, squid и zabbix. Их конфиги при развёртывании не менялись.

## Частые команды

```bash
ssh root@45.91.236.212 'docker logs --tail 50 n8n'
```

```bash
ssh root@45.91.236.212 'cd /opt/n8n && docker compose restart'
```

Обновить n8n: поменять версию образа в `/opt/n8n/docker-compose.yml`, затем:

```bash
ssh root@45.91.236.212 'cd /opt/n8n && docker compose pull && docker compose up -d'
```

Резервная копия данных n8n (в `/root`):

```bash
ssh root@45.91.236.212 'docker run --rm -v n8n_n8n_data:/data -v /root:/backup alpine tar czf /backup/n8n-data-$(date +%F).tgz -C /data . && cp /opt/n8n/.env /root/n8n-env-$(date +%F).bak'
```
