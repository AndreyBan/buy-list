# n8n и Caddy на VPS

Рабочий каталог на VPS — `/opt/n8n`. Compose-проект называется `n8n` и использует существующие тома с данными n8n и сертификатами Caddy. Xray запущен на хосте, принимает публичный TCP 443 и передаёт TLS в Caddy на `127.0.0.1:8443`. Caddy принимает HTTP на публичном порту 80 для выпуска и продления сертификатов по HTTP-01.

## Обновление конфигурации

Отредактируй файлы в этом каталоге. Из корня репозитория загрузи их во временный каталог своего пользователя:

```bash
ssh ban@83.141.68.214 'mkdir -p ~/n8n-next'
scp deploy/vps/{docker-compose.yml,Caddyfile} ban@83.141.68.214:n8n-next/
```

На VPS проверь конфигурацию, сохрани копию рабочих файлов и примени изменения:

```bash
cd /opt/n8n
sudo docker compose -f "$HOME/n8n-next/docker-compose.yml" config --quiet &&
sudo docker compose -f "$HOME/n8n-next/docker-compose.yml" run --rm --no-deps --pull never caddy \
  caddy adapt --config /etc/caddy/Caddyfile --validate >/dev/null &&
backup=$(sudo mktemp -d /opt/n8n/config-backup.XXXXXXXX) &&
sudo cp -a docker-compose.yml Caddyfile "$backup/" &&
echo "Backup: $backup" &&
sudo install -m 0644 "$HOME/n8n-next/docker-compose.yml" "$HOME/n8n-next/Caddyfile" /opt/n8n/ &&
sudo docker compose up -d --pull never &&
sudo docker compose up -d --no-deps --pull never --force-recreate caddy
```

При изменениях только в Caddyfile последний вызов подхватит обновлённый файл. Для отката скопируй `docker-compose.yml` и `Caddyfile` из выведенного каталога резервной копии обратно в `/opt/n8n` и повтори обе команды `docker compose up`. Томы сохраняются при пересоздании контейнеров. Команда `docker compose down -v` удаляет их.

## Новый поддомен

Добавь A-запись для поддомена на `83.141.68.214`. В `Caddyfile` добавь блок с адресом бэкенда:

```caddyfile
myapp.ab-dev.ru {
    tls {
        issuer acme {
            disable_tlsalpn_challenge
        }
    }
    reverse_proxy myapp:8080
}
```

Для контейнера `myapp` подключи его к той же Docker-сети, что и Caddy. Если сервис работает на хосте, укажи IP шлюза этой сети и настрой сервис слушать на нём. Например, после настройки PocketBase укажи `reverse_proxy 172.18.0.1:8090`, если шлюз сохранил этот адрес. Узнать текущий адрес можно так:

```bash
sudo docker inspect caddy-n8n --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}'
```

После применения Caddy сам получит сертификат. Проверь соединение напрямую с Caddy и затем через Xray:

```bash
curl -v --resolve myapp.ab-dev.ru:8443:127.0.0.1 https://myapp.ab-dev.ru:8443/
curl -v https://myapp.ab-dev.ru/
```

Журнал выпуска сертификата доступен через `sudo docker compose logs --tail=100 caddy` из `/opt/n8n`.
