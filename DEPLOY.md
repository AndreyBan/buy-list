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

## PocketBase

| Что | Где |
|-----|-----|
| Бинарник, миграции, хуки | `/opt/pocketbase/` (пользователь `pocketbase`) |
| Данные | `/opt/pocketbase/pb_data` |
| Env (600) | `/opt/pocketbase/.env`: `PUBLIC_BASE_URL`, `BUYLIST_N8N_URL`, `BUYLIST_SECRET` |
| Сервис | `systemd pocketbase.service`, слушает `127.0.0.1:8090` |
| Снаружи | `https://3552083-hi85986.twc1.net/pb/` (location в `/etc/nginx/sites-available/n8n`) |
| Бэкапы | `/var/backups/pocketbase`, cron 03:17, 14 дней |
| APK | `/opt/pocketbase/pb_public/apk/buylist.apk` → `/pb/apk/buylist.apk` |

Первая установка — с машины разработчика, из корня репозитория:

```bash
bash server/scripts/fetch-pocketbase.sh
ssh root@45.91.236.212 'useradd --system --home /opt/pocketbase --shell /usr/sbin/nologin pocketbase; mkdir -p /opt/pocketbase/pb_data /opt/pocketbase/pb_public/apk; apt-get install -y sqlite3'
scp server/bin/pocketbase server/deploy/backup.sh root@45.91.236.212:/opt/pocketbase/
scp -r server/pb_migrations server/pb_hooks root@45.91.236.212:/opt/pocketbase/
scp server/deploy/pocketbase.service root@45.91.236.212:/etc/systemd/system/
ssh root@45.91.236.212 'umask 077; printf "PUBLIC_BASE_URL=https://3552083-hi85986.twc1.net/pb\nBUYLIST_N8N_URL=https://3552083-hi85986.twc1.net\nBUYLIST_SECRET=%s\n" "$(openssl rand -hex 32)" > /opt/pocketbase/.env; chown -R pocketbase:pocketbase /opt/pocketbase; chmod 600 /opt/pocketbase/.env; systemctl daemon-reload; systemctl enable --now pocketbase'
```

nginx: вставить `server/deploy/nginx-pb.conf` в server-блок 443 файла `/etc/nginx/sites-available/n8n`, затем:

```bash
ssh root@45.91.236.212 'cp /etc/nginx/sites-available/n8n /root/nginx-n8n-$(date +%F).bak && nginx -t && systemctl reload nginx'
curl -s https://3552083-hi85986.twc1.net/pb/api/health
```

Бэкап в cron:

```bash
ssh root@45.91.236.212 '(crontab -l 2>/dev/null; echo "17 3 * * * /opt/pocketbase/backup.sh") | crontab -'
```

Обновление хуков и миграций:

```bash
scp -r server/pb_migrations server/pb_hooks root@45.91.236.212:/opt/pocketbase/
ssh root@45.91.236.212 'chown -R pocketbase:pocketbase /opt/pocketbase && systemctl restart pocketbase'
```

Секрет `BUYLIST_SECRET` посмотреть на сервере (`cat /opt/pocketbase/.env`); он же — значение credential «PocketBase secret» (`X-Buylist-Secret`) в n8n.
