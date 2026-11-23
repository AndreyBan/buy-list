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

## PocketBase на новом VPS

PocketBase работает под systemd на `83.141.68.214`. Публичный адрес — `https://pocketbase.ab-dev.ru`. DNS-запись поддомена должна указывать на IPv4-адрес прокси, который принимает HTTPS. Если прокси работает на VPS, это `83.141.68.214`.

### Первая установка

Из корня репозитория:

```bash
bash server/scripts/fetch-pocketbase.sh
tar -C server -czf /tmp/buylist-pocketbase.tar.gz bin/pocketbase deploy pb_hooks pb_migrations pb_public
ssh ban@83.141.68.214 'umask 077; mkdir -p ~/buylist-pocketbase'
scp /tmp/buylist-pocketbase.tar.gz ban@83.141.68.214:buylist-pocketbase/
ssh -t ban@83.141.68.214 'cd ~/buylist-pocketbase && tar -xzf buylist-pocketbase.tar.gz && sudo bash deploy/install-pocketbase.sh'
```

Для создания администратора открой туннель со своей машины:

```bash
ssh -N -L 8090:127.0.0.1:8090 ban@83.141.68.214
```

В браузере открой `http://127.0.0.1:8090/_/` и заверши первичную настройку. Если установщик запросит токен, возьми ссылку из `sudo journalctl -u pocketbase -n 30` и открой её через этот же туннель. В настройках PocketBase укажи публичный App URL и настрой SMTP для входа по коду и приглашений.

### HTTPS через прокси

- Прокси на VPS направляет весь `pocketbase.ab-dev.ru` на `http://127.0.0.1:8090`.
- Для прокси на другом сервере после создания администратора ограничь входящий TCP 8090 IP-адресом прокси. В `/opt/pocketbase/.env` укажи `POCKETBASE_HTTP=83.141.68.214:8090`, выполни `sudo systemctl restart pocketbase` и направь прокси на `http://83.141.68.214:8090`.
- Прокси выдаёт сертификат для поддомена, передаёт исходный `Host` и `X-Forwarded-Proto: https`. Для realtime SSE отключи буферизацию и задай таймаут чтения 360 секунд.

Проверка после подключения прокси:

```bash
curl --fail https://pocketbase.ab-dev.ru/api/health
```

### Buy List и n8n

- Собери workflow командой `node n8n/app/build.js --pb-url https://pocketbase.ab-dev.ru` и импортируй его в n8n. Для credential «PocketBase secret» используй значение `BUYLIST_SECRET` из `/opt/pocketbase/.env`.
- В мобильной сборке задай `NUXT_PUBLIC_PB_URL=https://pocketbase.ab-dev.ru` и `NUXT_PUBLIC_N8N_APP_URL=https://n8n.ab-dev.ru`.
- APK из `/opt/pocketbase/pb_public/apk/buylist.apk` доступен по `https://pocketbase.ab-dev.ru/apk/buylist.apk`.
- Для ежедневного резервного копирования установи `sqlite3` и добавь `17 3 * * * /opt/pocketbase/backup.sh` в crontab root.

### Push о новых пунктах в общих списках

1. Зарегистрируй Android-приложение `ru.buylist.app` в Firebase и включи Firebase Cloud Messaging API v1. Создай сервисный аккаунт проекта с правом `cloudmessaging.messages.create`.
2. Собери и импортируй в n8n отдельный workflow. Укажи идентификатор Firebase-проекта.

   ```bash
   node n8n/app/build-push.js --project-id YOUR_FIREBASE_PROJECT > /tmp/buylist-push.json
   ```

3. В webhook выбери credential `PocketBase secret` с заголовком `X-Buylist-Secret`. Для HTTP Request создай credential `Buy list Firebase` типа **Google Service Account**. Включи **Set up for use in HTTP Request node** и задай scope `https://www.googleapis.com/auth/firebase.messaging`. Ключ сервисного аккаунта храни в credential n8n. Активируй workflow.
4. Примени миграции PocketBase вместе с обновлением приложения. В `/opt/pocketbase/.env` установи `BUYLIST_PUSH_ENABLED=1`. Перезапусти PocketBase, чтобы он перечитал настройки. Cron `buylist-push` вызывает `/webhook/buylist-push` на `BUYLIST_N8N_URL`.
5. Собери Android APK с `google-services.json` от того же Firebase-проекта по [инструкции для мобильного приложения](mobile/README.md#android-push-уведомления).

Для отключения доставки установи `BUYLIST_PUSH_ENABLED=0` и перезапусти PocketBase.

### Напоминания в Google Календаре

1. В Google Cloud включи Google Calendar API и создай OAuth-клиент типа **Web application**. Укажи точный Redirect URI `https://pocketbase.ab-dev.ru/api/buylist/google-calendar/callback`, заменив домен при необходимости. Разрешение `https://www.googleapis.com/auth/calendar.app.created` даёт приложению доступ к календарям, которые оно создало. В режиме **Testing** добавь тестовые Google-аккаунты и учти, что refresh token действует семь дней. [Инструкция Google по OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)
2. В `/opt/pocketbase/.env` укажи публичный HTTPS `PUBLIC_BASE_URL`, `BUYLIST_GOOGLE_CLIENT_ID`, `BUYLIST_GOOGLE_CLIENT_SECRET` и `BUYLIST_GOOGLE_TOKEN_KEY`. Сгенерируй ключ командой `openssl rand -base64 24` и храни вместе с серверными секретами. Замена ключа потребует повторного подключения календарей.
3. Установи новые хуки и миграцию PocketBase, затем импортируй обновлённый [workflow приложения и Алисы](n8n/app/buylist-app-workflow.json) с текущими credentials RouterAI и PocketBase. Выпусти Android-сборку с пунктом **Настройки → Google Календарь**. Google OAuth обслуживает PocketBase. Workflow n8n передаёт распознанную дату вместе с делом.
4. Подключи тестовый Google-аккаунт и создай два голосовых дела с будущим временем, одно через Алису и одно через Android. Проверь календарь `Buy List` после следующего минутного запуска `buylist-calendar`. Дождись уведомления хотя бы по одному событию. Второе дело отметь выполненным до срока и проверь удаление события, затем отмени отметку и проверь восстановление. Уведомления приходят через Google Календарь, поэтому они должны быть разрешены в клиенте Google.

Очередь хранится в `calendar_reminders`. PocketBase пишет сообщения `Google Calendar operation will retry` о временных сбоях и `Google Calendar needs reconnect` об отзыве доступа. Без параметров Google приложение продолжает сохранять дела.

### Календарь телефона Android

Обнови PocketBase с хуком `device_calendar.pb.js`, библиотеками `lib/deviceCalendar.js` и `lib/ingest.js` и миграцией `1700000006_device_calendar.js`. Затем обнови Android APK. Обе голосовые ветки n8n уже передают даты дел. Выбор назначения хранится в аккаунте Buy List, выбранный календарь Android — на конкретном телефоне. [Проверка на телефоне](mobile/README.md#календарь-телефона)

### Xray REALITY и Caddy на одном VPS

Когда Xray запущен на хосте и принимает публичный TCP 443, Caddy в Docker
принимает TLS на `127.0.0.1:8443`. Публичный TCP 80 остаётся у Caddy для
HTTP-01. В этой схеме A-записи обоих поддоменов указывают на `83.141.68.214`.

На VPS, после загрузки скрипта:

```bash
sudo bash /home/ban/buy-list-xray-caddy.sh
```

Скрипт проверяет сертификат и `/healthz` n8n напрямую на локальном порту.
После успеха настрой `target` (в старых версиях `dest`) Xray на
`127.0.0.1:8443` и проверь `https://n8n.ab-dev.ru/healthz` снаружи.
Этот скрипт заменяет прежние скрипты переноса n8n на домен и порт 8443.

Для добавления PocketBase сначала создай администратора через SSH-туннель.
Затем узнай IPv4-адрес шлюза Docker-сети Caddy:

```bash
sudo docker inspect caddy-n8n --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}'
```

В `/opt/pocketbase/.env` укажи `POCKETBASE_HTTP=<IPv4 шлюза>:8090` и
перезапусти PocketBase. Передай этот IPv4-адрес скрипту:

```bash
sudo bash /home/ban/buy-list-xray-caddy.sh <IPv4 шлюза>
```

После проверки локального TLS проверь снаружи
`https://pocketbase.ab-dev.ru/api/health`.
