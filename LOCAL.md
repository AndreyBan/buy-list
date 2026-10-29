# Локальная разработка

Инструкция под то, что уже стоит на машине: n8n 2.44 в Docker (`~/Рабочий стол/Проекты/n8n/docker-compose.yml`, порт 5678). Общая схема и описание узлов — в [README.md](README.md).

## Почему нужен туннель

Telegram и Алиса сами присылают запросы на webhook, и адрес должен быть **публичным HTTPS**. Сейчас у n8n `WEBHOOK_URL=http://localhost:5678/`, поэтому Telegram Trigger не активируется: Telegram не достучится до `localhost` и не примет `http`.

Выход — бесплатный туннель Cloudflare (*quick tunnel*): он выдаёт адрес вида `https://xxx.trycloudflare.com` и пробрасывает его на твой n8n. Регистрация не нужна. Исходящие запросы (n8n → RouterAI, n8n → Telegram API) работают и без туннеля.

> ⚠️ **Проверено 25.10.2026: из текущей сети quick tunnel не подключается.** Адрес выдаётся, но соединение с Cloudflare не устанавливается: QUIC обрывается по таймауту, HTTP/2 зависает на рукопожатии, смена региона не помогает. Скрипты ниже рабочие и подойдут в сети, где Cloudflare не режется. Здесь нужен другой способ получать события Telegram.

```
Telegram / Алиса ──HTTPS──► xxx.trycloudflare.com ──► контейнер n8n-tunnel ──► n8n:5678
```

## Файлы

| Файл | Что делает |
|---|---|
| [local/docker-compose.tunnel.yml](local/docker-compose.tunnel.yml) | Дополняет твой compose n8n: контейнер `cloudflared` и подстановка `WEBHOOK_URL`. Исходный файл не меняется |
| [local/tunnel-up.sh](local/tunnel-up.sh) | Поднимает туннель, берёт его адрес и перезапускает n8n с этим `WEBHOOK_URL` |
| [local/tunnel-down.sh](local/tunnel-down.sh) | Гасит туннель и возвращает n8n как было |

Данные n8n (workflow, credentials) лежат в volume `n8n_data` и при перезапуске не теряются. `N8N_ENCRYPTION_KEY` остаётся прежним.

---

## Шаг 1. Поднять туннель

```bash
~/Рабочий\ стол/Проекты/buy-list/local/tunnel-up.sh
```

В конце скрипт напечатает адрес туннеля и webhook для Алисы. Редактор открывай как и раньше: http://localhost:5678.

> ⚠️ Адрес **меняется при каждом запуске** скрипта (и при перезапуске контейнера `n8n-tunnel`, например после перезагрузки компьютера). Telegram перерегистрируется автоматически, адрес для Алисы придётся обновлять вручную.
>
> Через туннель снаружи виден весь n8n, включая страницу входа редактора. Не публикуй адрес и держи надёжный пароль владельца n8n.

## Шаг 2. Бот и ключи

1. [@BotFather](https://t.me/BotFather) → `/newbot` → получи токен.
2. routerai.ru → Настройки → Ключи → создай ключ и пополни баланс (на тесты хватит 100 ₽ с запасом).

## Шаг 3. Credentials в n8n

http://localhost:5678 → **Credentials → Add credential**:

- **Telegram API**, имя `Telegram Bot`, Access Token = токен бота.
- **Header Auth**, имя `RouterAI`: Name = `Authorization`, Value = `Bearer <ключ RouterAI>`.

## Шаг 4. Импорт workflow

1. **Workflows → Create → ⋯ → Import from File** → `buy-list/n8n/buy-list-workflow.json`.
2. В узлах с красным значком выбери credentials: Telegram-узлы → `Telegram Bot`, два узла `… (RouterAI)` → `RouterAI`.
3. В узлах `Отправить чек-лист` и `Обновить кнопки` замени в URL `YOUR_BOT_TOKEN` на токен бота.
4. **Save**.

## Шаг 5. Отладка: тестовый и боевой режимы

Webhook у Telegram-бота **один**, поэтому режимы взаимоисключающие.

**Тестовый режим** (удобно, пока правишь узлы):
1. Workflow **неактивен**.
2. Нажми **Execute workflow** (в workflow два триггера: если n8n спросит, выбери `Telegram Trigger`). Триггер начнёт ждать одно событие.
3. Отправь боту голосовое. Выполнение появится прямо на холсте, и по каждому узлу видно вход и выход.
4. Для следующего события снова нажми Execute workflow.

**Пин данных**, чтобы не наговаривать голосовое каждый раз: после удачного запуска открой `Telegram Trigger` → **Pin data** (иконка булавки). Теперь Execute workflow берёт это сообщение, и можно сколько угодно крутить промпт в `Разобрать список` или код в `Собрать чек-лист`. Перед активацией булавку сними.

Похожий приём для узлов после распознавания: запиньте выход `Распознать речь (RouterAI)`, тогда за whisper не придётся платить на каждой итерации.

**Боевой режим:** включи **Active**. Бот отвечает сам, история запусков — во вкладке **Executions**.

> Если во время активного workflow нажать Execute workflow, n8n временно переставит webhook на тестовый адрес, а потом удалит его, и боевой режим замолчит. Лечится выключением и повторным включением Active (или `tunnel-up.sh`).

## Шаг 6. Первый запуск

1. Включи **Active** и напиши боту `/start`. Он пришлёт твой user id.
2. Узел `Router` → `const ALLOWED_USERS = [твой_id];` → Save.
3. Отправь голосовое: «молоко два литра, хлеб, десяток яиц и позвонить в сервис». В ответ придёт чек-лист с кнопками.

Проверить, куда смотрит webhook Telegram:

```bash
curl -s "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"
```

В `url` должен быть текущий адрес `trycloudflare.com/webhook/…`, в `last_error_message` — пусто.

## Шаг 7. Алиса локально

**Без туннеля и без Яндекса** можно погонять ветку Алисы через curl. Открой узел `Алиса Webhook` и нажми **Listen for test event** (или Execute workflow и выбери этот триггер), затем:

```bash
curl -s http://localhost:5678/webhook-test/alice-buylist -H 'Content-Type: application/json' -d '{"version":"1.0","session":{"new":true,"skill_id":"test"},"request":{"original_utterance":"купить молоко хлеб и батарейки","type":"SimpleUtterance"}}'
```

Ответ — JSON для Алисы, а чек-лист придёт в Telegram (если вписан `OWNER_CHAT_ID` в узле `Разобрать запрос Алисы`). Путь `/webhook-test/` работает только в тестовом режиме, `/webhook/` — только при Active.

**С настоящей Алисой:**
1. Workflow Active, туннель поднят.
2. dialogs.yandex.ru/developer → Создать навык → Webhook URL = адрес из вывода `tunnel-up.sh` (`…/webhook/alice-buylist`), доступ **Приватный** → Опубликовать.
3. В консоли навыка есть вкладка **Тестирование**: там можно писать навыку текстом без колонки.
4. При каждом новом адресе туннеля обновляй Webhook URL в навыке.

Если постоянно менять адрес надоест, есть два пути:
- **Именованный туннель Cloudflare** — нужен свой домен, подключённый к Cloudflare (бесплатный тариф). Адрес вида `n8n.твойдомен.ru` будет постоянным.
- Сразу переехать на VPS по основному [README](README.md).

## Шаг 8. Закончить работу

```bash
~/Рабочий\ стол/Проекты/buy-list/local/tunnel-down.sh
```

Перед этим выключи Active у workflow, иначе n8n будет пытаться зарегистрировать webhook на `http://localhost` и писать ошибки в лог.

---

## Если что-то не работает

| Симптом | Что проверить |
|---|---|
| При включении Active ошибка про webhook / HTTPS | Туннель не поднят, или n8n перезапускали без `tunnel-up.sh`. Проверь: `docker exec n8n printenv WEBHOOK_URL` |
| `tunnel-up.sh`: «Не дождался адреса туннеля» | `docker logs n8n-tunnel`. Обычно это сетевые проблемы до Cloudflare, повтори через минуту |
| Бот молчит, в Executions пусто | `getWebhookInfo`: старый адрес — выключи и включи Active. `last_error_message` с 502/530 — туннель упал, перезапусти `tunnel-up.sh` |
| Ошибка в узле `Распознать речь` | 401 — проверь `Bearer ` в credential. 402 — пополни баланс. Ошибка формата — смени модель на `openai/whisper-large-v3` |
| Логи n8n | `docker logs -f n8n` |
