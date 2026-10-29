# Buy list Android-приложение — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Android-приложение (Nuxt + Capacitor) со списками покупок и дел, личными и групповыми, работающее офлайн, с голосовым вводом, на бэкенде PocketBase и с ИИ-разбором в n8n; Алиса пишет в PocketBase; Telegram-бот отключается.

**Architecture:** PocketBase хранит данные, проверяет права, шлёт realtime и содержит всю серверную логику (хуки и маршруты `/api/buylist/*`). n8n — только ИИ: распознаёт аудио, разбирает текст в пункты и передаёт их в маршрут PocketBase `ingest`, где происходят сверка повторов и запись. Приложение держит копию данных в IndexedDB (Dexie), все изменения применяет локально и отправляет через персистентную очередь.

**Tech Stack:** PocketBase v0.40.6 (JS-хуки, JS-миграции), pocketbase JS SDK 0.28.x, Nuxt 4.6.x (SPA), Vue 3, Pinia, Dexie 4.4.x, Capacitor 8.6.x, `@capacitor-community/speech-recognition` 7.x, `capacitor-voice-recorder` 7.x, `@capacitor-mlkit/barcode-scanning` 8.x, `@capacitor/app` / `share` / `network` 8.x, `qrcode`, Vitest 5.x, `fake-indexeddb` 6.x, `@vue/test-utils`, `happy-dom`. n8n 2.44 + RouterAI (как сейчас).

**Spec:** [docs/superpowers/specs/2026-10-29-android-app-design.md](../specs/2026-10-29-android-app-design.md)

## Global Constraints

- Node 22, JDK 21 (есть на машине). Android SDK ставится в Task 14.
- Версии фиксируются точно в `package.json` (без `^`) по Tech Stack выше; бинарник PocketBase — ровно `v0.40.6`, linux_amd64.
- Только Android. Язык интерфейса — русский.
- id пунктов генерирует клиент: 15 символов `[a-z0-9]` (формат id PocketBase).
- Категории покупок, порядок сортировки, дословно: `Овощи и фрукты, Молочное и яйца, Мясо и рыба, Хлеб и выпечка, Бакалея, Напитки, Замороженное, Сладкое и снеки, Бытовая химия, Гигиена, Аптека, Для дома, Другое`. Пункт без категории показывается в «Другое».
- Ключ сравнения текста (сверка повторов) — как в боте: `s.toLowerCase().replace(/ё/g,'е').replace(/[^\p{L}\p{N}]+/gu,' ').trim()`.
- Приглашение живёт 7 дней, многоразовое. Код Алисы — 4 цифры, живёт 10 минут. Код входа OTP — 6 цифр, живёт 10 минут. Токен входа — 30 дней, обновляется при старте приложения.
- Регистрация закрытая: пользователь создаётся только при действующем приглашении (ссылка или email).
- Конфигурация адресов в одном месте. PocketBase: env `PUBLIC_BASE_URL` (база ссылок-приглашений), `BUYLIST_N8N_URL` (база webhook-ов n8n), `BUYLIST_SECRET` (общий секрет n8n↔PocketBase, заголовок `X-Buylist-Secret`). Приложение: `NUXT_PUBLIC_PB_URL`, `NUXT_PUBLIC_N8N_APP_URL`. n8n: адрес PocketBase подставляет `n8n/app/build.js --pb-url <url>`, секрет — credential «PocketBase secret» (Header Auth).
- JS-хуки PocketBase: обработчик не видит переменные файла; общий код подключается внутри обработчика через `require(`${__hooks}/lib/<file>.js`)`.
- Существующие файлы Telegram-бота (`n8n/*.js`, `n8n/buy-list-workflow.json`) не меняются; сервисы на VPS кроме добавляемых (PocketBase, nginx location) не трогать.
- Строки интерфейса, зафиксированные спекой: «Личное», «Дела», «Покупки», «＋ Добавить пункт…», «N отмеченных скрыто», «Разбираю…», «Ждёт сети…», «Отменить», «Убрать отмеченные», «Участники и приглашение», «Переименовать», «Выйти из группы», «Подключить Алису», «Алиса добавляет в:».

## Review Focus

1. **Приложение убито с непустой очередью** — после перезапуска операции из IndexedDB отправляются, ничего не теряется (тест в Task 8).
2. **Сервер создал пункт, но ответ потерялся** — повтор `create` получает «id уже занят»; это успех, а не дубль и не застрявшая очередь (тест в Task 9).
3. **Realtime-событие по пункту с неотправленной локальной правкой** — галочка не «мигает» назад; локальные поля в очереди важнее (тест в Task 8).
4. **Токен истёк / 401 при отправке** — очередь не теряет операции, приложение ведёт на вход, после входа отправка продолжается (тест в Task 9).
5. **Голос: LLM вернула мусор или n8n недоступен** — плашка «Разбираю…» не висит вечно: при 4xx она снимается с сообщением, при сетевой ошибке превращается в «Ждёт сети…» и повторяется (тест в Task 11).

Дополнительно (тесты в своих задачах): участника исключили из группы, пока у него в очереди операции по ней — 403/404 выкидывает эти операции и группу локально, очередь не блокируется (Task 9).

---

## Структура файлов

```
buy-list/
  .gitignore
  server/                       PocketBase
    scripts/fetch-pocketbase.sh скачивает bin/pocketbase v0.40.6
    scripts/dev.sh              локальный запуск с env из .env.dev
    pb_migrations/1700000001_init.js      все коллекции и правила
    pb_hooks/
      lib/util.js               секрет, json-ошибки, membership-проверки, normalize key, категории
      lib/mailer.js             отправка письма (или запись в файл при BUYLIST_MAIL_LOG)
      lib/ingest.js             сверка повторов и запись пунктов
      users.pb.js               личная группа при создании пользователя
      groups.pb.js              создание группы, leave/remove/transfer
      invites.pb.js             auth/start, приглашения, /i/{token}
      items.pb.js               история item_events, категоризация (хук + cron), category-маршрут
      ingest.pb.js              POST /api/buylist/ingest
      alice.pb.js               код, pair, resolve, ingest для Алисы
    pb_public/apk/              сюда кладётся buylist.apk
    tests/  package.json vitest.config.ts setup.ts helpers.ts *.test.ts
    deploy/ pocketbase.service nginx-pb.conf backup.sh
  n8n/app/                      новый workflow для приложения и Алисы
    build.js  test.js  prompt.js  app-request.js  parse-items.js  alice-request.js  categorize.js
    buylist-app-workflow.json   (собирается build.js)
  mobile/                       Nuxt 4 + Capacitor
    package.json nuxt.config.ts capacitor.config.ts vitest.config.ts .env.example
    app/
      app.vue
      pages/index.vue login.vue settings.vue join.vue groups/[id].vue
      components/ListChips.vue BottomBar.vue MicButton.vue ItemList.vue ItemRow.vue AddItemRow.vue
                 VoicePending.vue Snackbar.vue MenuSheet.vue InviteSheet.vue
      lib/ids.ts normalize.ts categories.ts view.ts db.ts ops.ts outbox.ts sync.ts
          api.ts transport.ts voice.ts voiceQueue.ts invites.ts prefs.ts
      composables/useLive.ts
      stores/ui.ts
    tests/*.test.ts
    android/                    (генерирует Capacitor)
  shared/normalize-cases.json   пары вход→ключ, их проверяют тесты сервера и приложения
```

---

## Task 1: Репозиторий и PocketBase: схема, правила, личная группа

**Files:**
- Create: `.gitignore`, `server/scripts/fetch-pocketbase.sh`, `server/scripts/dev.sh`, `server/pb_migrations/1700000001_init.js`, `server/pb_hooks/lib/util.js`, `server/pb_hooks/users.pb.js`, `server/tests/{package.json,vitest.config.ts,setup.ts,helpers.ts,schema.test.ts}`, `shared/normalize-cases.json`

**Interfaces:**
- Produces (коллекции, поля как в спеке §4, с уточнениями):
  - `users` (auth): + `color` text. OTP включён (length 6, duration 600), password-вход выключен, `authToken.duration = 2592000`. createRule = `null` (только сервер).
  - `groups`: `name` text required, `owner` → users, `is_personal` bool. list/view: `memberships_via_group.user ?= @request.auth.id`. create: `@request.auth.id != ""`. update: участник. delete: `owner = @request.auth.id && is_personal = false`.
  - `memberships`: `group` → groups (cascadeDelete), `user` → users (cascadeDelete), unique index (group,user). list/view: `group.memberships_via_group.user ?= @request.auth.id`. create/update/delete: `null` (только маршруты).
  - `invites`: `group` (cascade), `token` text unique, `created_by`, `expires_at` date, `revoked` bool, `email` text. Все правила `null`.
  - `items`: `group` (cascade), `list` select `shopping|todo`, `text`, `qty`, `category`, `done` bool, `done_by` → users, `done_at` date, `created_by` → users, `source` select `text|voice|alice`, `deleted` bool, autodate `created`/`updated`. list/view/create/update: `group.memberships_via_group.user ?= @request.auth.id`; delete: `null`. Индекс по (`group`, `updated`).
  - `item_events`: `item` (cascade), `group` (cascade), `list`, `text`, `category`, `action` select `created|done|undone|deleted`, `user`, `at` date. list/view: свой `user`; остальное `null`.
  - `alice_links`: `user` (cascade, unique), `yandex_user_id`, `application_id`, `target_group` → groups, `pairing_code`, `code_expires_at`. list/view/update: `user = @request.auth.id`; update разрешает менять только `target_group` (проверка в хуке Task 5).
  - `ingest_ops`: `op_id` text unique, `result` json. Правила `null`.
- Produces (`lib/util.js`): `normalizeKey(s: string): string`, `CATEGORIES: string[]`, `requireSecret(e): void` (бросает 401), `isMember(app, groupId, userId): boolean`, `httpError(status, code, message)`.
- Produces (тесты): `startPb(): Promise<{url, superuser: PocketBase, stop()}>`, `createUser(email, name?): Promise<{id, client: PocketBase}>` (через superuser + `impersonate`).

- [ ] **Step 1:** `git init`; `.gitignore`: `node_modules/`, `server/bin/`, `server/pb_data/`, `server/.env*`, `!server/.env.example`, `mobile/.nuxt/`, `mobile/.output/`, `mobile/android/app/build/`, `.superpowers/`, `*.keystore`. Commit существующих файлов: `git add -A && git commit -m "chore: import existing telegram bot project"`.
- [ ] **Step 2:** `server/scripts/fetch-pocketbase.sh` — скачивает `pocketbase_0.40.6_linux_amd64.zip` с GitHub releases в `server/bin/`, идемпотентно. Запуск: `bash server/scripts/fetch-pocketbase.sh && server/bin/pocketbase --version` → `pocketbase version 0.40.6`.
- [ ] **Step 3:** `server/tests/setup.ts`: `startPb()` — временная `--dir`, `superuser upsert`, `serve --http 127.0.0.1:<свободный порт> --migrationsDir ../pb_migrations --hooksDir ../pb_hooks --publicDir ../pb_public --hooksWatch=false`, env `BUYLIST_SECRET=test-secret`, `PUBLIC_BASE_URL=http://test.local`, `BUYLIST_N8N_URL=<stub>`, `BUYLIST_MAIL_LOG=<tmp>/mail.log`; ждёт `/api/health`. Vitest: один PocketBase на файл (`beforeAll`).
- [ ] **Step 4: Failing tests** `server/tests/schema.test.ts`:

```ts
test('new user gets a personal group with membership', async () => {
  const u = await createUser('a@x.local')
  const groups = await u.client.collection('groups').getFullList()
  expect(groups).toHaveLength(1)
  expect(groups[0]).toMatchObject({ is_personal: true, owner: u.id, name: 'Личное' })
})
test('items of a foreign group are invisible and not creatable', async () => {
  const a = await createUser('a2@x.local'); const b = await createUser('b2@x.local')
  const [ga] = await a.client.collection('groups').getFullList()
  await a.client.collection('items').create({ id: 'aaaaaaaaaaaaaa1', group: ga.id, list: 'shopping', text: 'Молоко', source: 'text' })
  expect(await b.client.collection('items').getFullList()).toHaveLength(0)
  await expect(b.client.collection('items').create({ group: ga.id, list: 'todo', text: 'x', source: 'text' })).rejects.toMatchObject({ status: 400 })
})
test('client-generated id is kept', async () => { /* create с id 'abcdefghij12345' → getOne по нему */ })
test('users cannot be created by clients', async () => { /* new PocketBase(url).collection('users').create(...) → reject */ })
test('normalizeKey matches shared cases', async () => { /* для каждой пары из shared/normalize-cases.json вызвать GET /api/buylist/debug/normalize?s=… (маршрут только при BUYLIST_SECRET=test-secret и заголовке секрета) */ })
```

`shared/normalize-cases.json`: `[["Молоко 2 л","молоко 2 л"],["  Ёжик!","ежик"],["Хлеб,  батон","хлеб батон"]]`.
- [ ] **Step 5:** Запуск `cd server/tests && npm i && npx vitest run schema` → FAIL (нет коллекций).
- [ ] **Step 6:** Миграция `1700000001_init.js` по Interfaces; `users.pb.js`: `onRecordAfterCreateSuccess` на `users` — создать `groups{name:'Личное', owner, is_personal:true}` и `memberships`. `lib/util.js` по Interfaces; debug-маршрут normalize в `users.pb.js` под секретом.
- [ ] **Step 7:** `npx vitest run schema` → PASS.
- [ ] **Step 8:** Commit `feat(server): pocketbase schema, rules and personal group`.

---

## Task 2: Группы: создание, выход, исключение, передача владения

**Files:**
- Create: `server/pb_hooks/groups.pb.js`, `server/tests/groups.test.ts`

**Interfaces:**
- Consumes: Task 1 (`isMember`, `httpError`, helpers).
- Produces маршруты (все `$apis.requireAuth()`):
  - создание — обычный `groups.create({name})`; хук `onRecordCreateRequest` ставит `owner = auth`, `is_personal = false`; `onRecordAfterCreateSuccess` добавляет membership владельца.
  - `POST /api/buylist/groups/{id}/leave` → `{ ok: true, deleted: boolean }`.
  - `POST /api/buylist/groups/{id}/members/{userId}/remove` → `{ ok: true }` (только владелец).
  - `GET /api/buylist/groups/{id}/members` → `{ members: [{id, name, email, color, isOwner}] }` (участникам).

- [ ] **Step 1: Failing tests** `groups.test.ts`:
  - `creator becomes owner and member` — `is_personal` в теле игнорируется (передать `true` → в записи `false`).
  - `owner leaves → oldest remaining member becomes owner` (участники добавлены по порядку b, c → владелец b).
  - `last member leaves → group deleted, items gone`.
  - `personal group: leave → 403, delete → 4xx`.
  - `only owner can remove member; removed member no longer sees items`.
  - `members endpoint returns isOwner flag; foreign user → 403`.
  (Участников в тестах добавлять напрямую через superuser в `memberships`, с явным `created`-порядком.)
- [ ] **Step 2:** `npx vitest run groups` → FAIL.
- [ ] **Step 3:** Реализовать `groups.pb.js`; leave/remove в `$app.runInTransaction`.
- [ ] **Step 4:** `npx vitest run` → PASS (все файлы).
- [ ] **Step 5:** Commit `feat(server): group membership routes`.

---

## Task 3: Вход и приглашения

**Files:**
- Create: `server/pb_hooks/invites.pb.js`, `server/pb_hooks/lib/mailer.js`, `server/tests/invites.test.ts`

**Interfaces:**
- Consumes: Task 1–2.
- Produces:
  - `POST /api/buylist/auth/start` `{email, inviteToken?}` (без авторизации) → `200 {ok:true}` если пользователь есть или создан; `403 {code:'invite_required'}`. Создаёт пользователя (verified, случайный пароль, `name` = часть email до `@`), если есть действующее приглашение по `inviteToken` или незакрытое приглашение с этим `email`. После 200 клиент сам вызывает `requestOTP`.
  - `POST /api/buylist/groups/{id}/invites` (участник, не личная группа) → `{token, url, expiresAt}`; переиспользует действующее ссылочное приглашение, если до истечения > 1 дня. `url = PUBLIC_BASE_URL + '/i/' + token`; token — 24 символа `[a-zA-Z0-9]`.
  - `POST /api/buylist/groups/{id}/invites/email` `{email}` → `{ok:true}`; создаёт приглашение с `email`, шлёт письмо (тема «Приглашение в список «<имя группы>»», в теле ссылка).
  - `POST /api/buylist/invites/{token}/revoke` (владелец) → `{ok:true}`.
  - `GET /api/buylist/invites/{token}` → `{groupName, valid: boolean}`.
  - `POST /api/buylist/invites/{token}/accept` (auth) → `{groupId}`; `410 {code:'invite_invalid'}` если истекло/отозвано.
  - `POST /api/buylist/invites/claim-email` (auth) → `{groupIds: string[]}` — вступает во все незакрытые неистёкшие email-приглашения на свой email.
  - `GET /i/{token}` → HTML-страница: название группы, кнопка «Открыть в приложении» (`buylist://join?token=…`, до App Links) и ссылка «Скачать приложение» на `/apk/buylist.apk`.
  - `lib/mailer.js`: `sendMail(app, {to, subject, html})` — при `BUYLIST_MAIL_LOG` дописывает JSON-строку в файл, иначе `app.newMailClient().send(...)`.

- [ ] **Step 1: Failing tests** `invites.test.ts`:
  - `auth/start without invite → 403 invite_required, no user created`.
  - `auth/start with valid link token creates user; then accept makes him member`.
  - `auth/start with expired or revoked token → 403`.
  - `email invite: mail logged with url; auth/start with that email creates user; claim-email joins the group`.
  - `creating link invite twice returns the same token`.
  - `revoke only by owner; accept after revoke → 410`.
  - `invite for personal group → 403`.
  - `GET /i/{token} returns html with group name and buylist://join?token=`.
  - `OTP flow works for created user` — `requestOTP` → код взять из mail log (настроить в миграции шаблон OTP-письма с `{OTP}`; mailer-лог ловит и системные письма через хук `onMailerRecordOTPSend`, который при `BUYLIST_MAIL_LOG` пишет письмо в лог и не отправляет) → `authWithOTP` → токен.
- [ ] **Step 2:** `npx vitest run invites` → FAIL.
- [ ] **Step 3:** Реализовать; шаблон OTP-письма и тема — в миграции `1700000002_otp_mail.js` (тема «Код входа в Buy list», тело «Твой код: {OTP}»).
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat(server): closed registration, invites, otp mail`.

---

## Task 4: Пункты: история, ingest со сверкой повторов, категоризация

**Files:**
- Create: `server/pb_hooks/items.pb.js`, `server/pb_hooks/ingest.pb.js`, `server/pb_hooks/lib/ingest.js`, `server/tests/items.test.ts`, `server/tests/stub-n8n.ts`

**Interfaces:**
- Consumes: Task 1 (`normalizeKey`, `CATEGORIES`, `requireSecret`, `isMember`).
- Produces:
  - Модельные хуки на `items` (срабатывают и для `$app.save`): после create → `item_events{action:'created'}`; после update: `done` false→true → `done` (+ `done_by`/`done_at` ставит хук `onRecordUpdateRequest` из `@request.auth`, если клиент не прислал), true→false → `undone`, `deleted` false→true → `deleted`.
  - Категоризация: после create, если `list='shopping'` и `category` пуст — `$http.send POST {BUYLIST_N8N_URL}/webhook/buylist-categorize` `{itemId, text}` с `X-Buylist-Secret`, timeout 3 с, ошибки глотаются. `cronAdd('buylist-categorize-retry', '*/5 * * * *')` — до 20 таких пунктов старше 2 минут, не удалённых.
  - `POST /api/buylist/items/{id}/category` `{category}` (секрет) → `{ok:true}`; неизвестная категория → `'Другое'`.
  - `lib/ingest.js`: `ingest(app, {opId, groupId, userId, source, items:[{text, qty?, list, category?}]}) → {items: Record[]}`. Идемпотентно по `opId` (`ingest_ops`). Для каждого входного: ключ `normalizeKey(text)`; если в той же группе и списке есть неудалённый с тем же ключом — не отмечен: ничего (кроме `qty`, если пришло непустое — перезаписать); отмечен: `done=false`. Иначе создать (category вне списка → `'Другое'`, для `todo` — пусто). Возвращает затронутые записи.
  - `POST /api/buylist/ingest` (auth, участник `groupId`) — тело `{opId, groupId, source:'voice', items}` → результат `ingest`.

- [ ] **Step 1: Failing tests** `items.test.ts` (`stub-n8n.ts` — локальный http-сервер, запоминает запросы):
  - `toggling done writes done/undone events with user and time`.
  - `soft delete writes deleted event; event survives`.
  - `shopping item without category triggers categorize webhook with secret; category route sets it`.
  - `category route without secret → 401; unknown category → Другое`.
  - `ingest dedups: existing undone item untouched, existing done item becomes undone, new item created` (с ключами «молоко» vs «Молоко!»).
  - `ingest same opId twice creates nothing new and returns same ids`.
  - `ingest into foreign group → 403`.
  - `ingest qty overwrite on duplicate`.
- [ ] **Step 2:** `npx vitest run items` → FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat(server): item history, ingest with dedup, categorization`.

---

## Task 5: Алиса на стороне PocketBase

**Files:**
- Create: `server/pb_hooks/alice.pb.js`, `server/tests/alice.test.ts`

**Interfaces:**
- Consumes: Task 4 (`ingest`).
- Produces:
  - `POST /api/buylist/alice/code` (auth) → `{code: '4821', expiresAt}`; upsert `alice_links` для пользователя; `target_group` по умолчанию — первая (по `created`) не-личная группа пользователя, иначе личная.
  - `POST /api/buylist/alice/pair` (секрет) `{code, yandexUserId?, applicationId?}` → `200 {ok:true}` / `404 {code:'bad_code'}`; сбрасывает код.
  - `POST /api/buylist/alice/resolve` (секрет) `{yandexUserId?, applicationId?}` → `{userId, groupId}` / `404`. Поиск сначала по `yandex_user_id`, потом по `application_id`.
  - `POST /api/buylist/alice/ingest` (секрет) `{yandexUserId?, applicationId?, opId, items}` → как `ingest` с `source:'alice'`.
  - Хук `onRecordUpdateRequest` на `alice_links`: пользователь может менять только `target_group`, и только на группу, где он участник.

- [ ] **Step 1: Failing tests** `alice.test.ts`: выдача кода (4 цифры) и группа по умолчанию; pair по коду → resolve по `yandexUserId` даёт пользователя; истёкший код (подменить `code_expires_at` superuser-ом) → 404; resolve fallback по `applicationId`; ingest пишет `source='alice'`, `created_by` = привязанный пользователь, в `target_group`; смена `target_group` на чужую группу → 4xx; без секрета → 401.
- [ ] **Step 2:** `npx vitest run alice` → FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat(server): alice pairing and ingest`.

---

## Task 6: n8n workflow для приложения, Алисы и категоризации

**Files:**
- Create: `n8n/app/{build.js,test.js,prompt.js,app-request.js,parse-items.js,alice-request.js,categorize.js}`, `n8n/app/buylist-app-workflow.json` (результат build), раздел в `README.md` «n8n для приложения».

**Interfaces:**
- Consumes: маршруты Task 4–5.
- Produces webhook-и (имена путей фиксированы, их зовут приложение и PocketBase):
  - `POST /webhook/buylist-app` — заголовок `Authorization: <токен PocketBase>`, тело `{opId, groupId, text}` или `{opId, groupId, audio: <base64>, format}`. Ответ: тело и статус из `/api/buylist/ingest` (`200 {items}`), `422 {code:'parse_failed'}` если LLM не дала JSON, `400 {code:'bad_request'}`.
  - `POST /webhook/buylist-categorize` — Header Auth «PocketBase secret», ответ сразу (`Respond: Immediately`), затем LLM и `POST {pb}/api/buylist/items/{id}/category`.
  - `POST /webhook/alice-buylist` — путь прежний.
- Код-узлы — чистые скрипты в стиле существующего `n8n/test.js` (запуск через `new Function('$input', '$', ...)`):
  - `app-request.js` → `{kind:'text'|'audio'|'bad', opId, groupId, text?, audio?, format?, token}`.
  - `parse-items.js` → `{ok:boolean, items:[{text, qty, list, category}]}`; принимает ответ LLM в ```json-обёртке и без; категории вне списка → «Другое»; для `todo` category пустая.
  - `alice-request.js` → `{kind:'pair'|'ping'|'items'|'deny', code?, utterance?, yandexUserId?, applicationId?, opId, version}`; код распознаётся по `/код\s*(\d{4})/i`; `opId = session_id + ':' + message_id`; проверка `SKILL_ID` как сейчас.
  - `categorize.js` → `{itemId, category}`.
- Промпт (`prompt.js`): существующий из `n8n/build.js` без раздела «Команды», с изменением п.2: «Количество вынеси в поле qty: "Молоко" + qty "2 л"; уточнения без количества оставь в тексте». Формат ответа: `{"items":[{"text":"...","qty":"...","list":"shopping","category":"..."}]}`. Модель как сейчас: `~deepseek/deepseek-v4-flash-latest`, `temperature: 0`.
- Ответы Алисе: pair ok — «Готово, Алиса подключена.»; bad code — «Код не подошёл. Возьми новый в приложении.»; не привязана — «Сначала подключи Алису в приложении: Настройки, Подключить Алису.»; items — «Записала.» (ответ до разбора, как сейчас).

- [ ] **Step 1: Проверка формата аудио RouterAI.** Записать на любом Android/ПК 3 с речи в AAC (`.m4a`) и WebM/Opus; `curl` к `https://routerai.ru/api/v1/audio/transcriptions` с `input_audio.format` = `m4a`, `aac`, `webm`. Зафиксировать в README, какой принят; это значение — `format` по умолчанию в Task 11. Если не принят ни один — остановиться и сообщить владельцу.
- [ ] **Step 2: Failing tests** `n8n/app/test.js` (`node:assert`): `app-request` отклоняет тело без `opId`/`groupId`, различает text/audio, берёт токен из заголовка; `parse-items` — обёрнутый JSON, мусор → `ok:false`, неизвестная категория → «Другое», `qty` сохраняется; `alice-request` — «попроси Мой список, код 4821» → pair `4821`, пустая фраза/«ping» → ping, чужой skill_id → deny, обычная фраза → items с `opId`; `categorize` — разбор ответа LLM в одну категорию из списка.
- [ ] **Step 3:** `node n8n/app/test.js` → FAIL.
- [ ] **Step 4:** Реализовать код-узлы и `build.js` (собирает workflow с нуля: узлы, связи, credentials по имени «RouterAI» и «PocketBase secret», `--pb-url` подставляется во все HTTP-узлы к PocketBase; запросы к `/api/buylist/ingest` пробрасывают `Authorization` пользователя). Ветка Алисы для `items`: resolve → ответ → LLM → parse → `/alice/ingest`.
- [ ] **Step 5:** `node n8n/app/build.js --pb-url http://host.docker.internal:8090 && node n8n/app/test.js` → `ok`.
- [ ] **Step 6: Ручная проверка на локальном n8n** (`LOCAL.md`): импорт workflow, credentials, локальный PocketBase (`server/scripts/dev.sh`), `curl` на `/webhook/buylist-app` с токеном тестового пользователя и текстом «молоко 2 литра и позвонить маме» → в PocketBase 2 пункта в нужных списках, `qty='2 л'`.
- [ ] **Step 7:** Commit `feat(n8n): app/alice/categorize workflow`.

---

## Task 7: Каркас мобильного приложения и чистые модули

**Files:**
- Create: `mobile/{package.json,nuxt.config.ts,capacitor.config.ts,vitest.config.ts,.env.example}`, `mobile/app/app.vue`, `mobile/app/lib/{ids.ts,normalize.ts,categories.ts,view.ts}`, `mobile/tests/{ids,normalize,view}.test.ts`

**Interfaces:**
- Produces:
  - `newId(): string` — 15 символов `[a-z0-9]`, `crypto.getRandomValues`.
  - `normalizeKey(s: string): string` (Global Constraints).
  - `CATEGORIES: readonly string[]`, `categoryIndex(c: string | null | undefined): number` (null/неизвестная → индекс «Другое»).
  - `type Item = { id; group; list: 'shopping'|'todo'; text; qty: string; category: string; done: boolean; done_by: string; done_at: string; created_by: string; source: 'text'|'voice'|'alice'; deleted: boolean; created: string; updated: string }`.
  - `type Section = { title: string | null; items: Item[] }`; `buildSections(items: Item[], list, opts: { hideDone: boolean }): { sections: Section[]; hiddenDone: number; undone: number }` — фильтр `!deleted && list`, покупки по `categoryIndex` затем `created`, дела одной секцией (`title: null`) по `created`; отмеченные при `hideDone` не попадают в секции и считаются в `hiddenDone`, иначе остаются на своих местах.
- Конфиг: `nuxt.config.ts` — `ssr: false`, `runtimeConfig.public.{pbUrl, n8nAppUrl}`, модули `@pinia/nuxt`; `capacitor.config.ts` — `appId: 'ru.buylist.app'`, `appName: 'Buy list'`, `webDir: '.output/public'`.

- [ ] **Step 1:** `npx nuxi@latest init mobile` (Nuxt 4.6.x), убрать стартовый контент, поставить зависимости из Tech Stack (точные версии), `npx cap init` по конфигу выше. `npm run generate` → успешно, есть `.output/public/index.html`.
- [ ] **Step 2: Failing tests:**

```ts
// ids.test.ts
expect(newId()).toMatch(/^[a-z0-9]{15}$/)
// normalize.test.ts — все пары из ../../shared/normalize-cases.json
// и: CATEGORIES совпадает с массивом в server/pb_hooks/lib/util.js (прочитать файл, вытащить литерал регэкспом)
// view.test.ts
const s = buildSections([milk, bread, cheeseDone, eggsNoCat, todoA], 'shopping', { hideDone: true })
expect(s.sections.map(x => x.title)).toEqual(['Молочное и яйца', 'Хлеб и выпечка', 'Другое'])
expect(s.hiddenDone).toBe(1); expect(s.undone).toBe(3)
// hideDone:false → cheeseDone внутри «Молочное и яйца» на своём месте по created
// deleted не попадает никуда; todo — одна секция title:null
```
- [ ] **Step 3:** `cd mobile && npx vitest run` → FAIL.
- [ ] **Step 4:** Реализовать модули.
- [ ] **Step 5:** `npx vitest run` → PASS.
- [ ] **Step 6:** Commit `feat(mobile): scaffold and pure list logic`.

---

## Task 8: Локальная база, операции, очередь и слияние с сервером

**Files:**
- Create: `mobile/app/lib/{db.ts,ops.ts,outbox.ts,sync.ts}`, `mobile/tests/{ops,outbox,sync}.test.ts`

**Interfaces:**
- Consumes: Task 7 (`Item`, `newId`, `normalizeKey`).
- Produces:
  - `db.ts`: Dexie `BuylistDB` с таблицами `items` (`id, group, [group+list], updated`), `groups` (`id`), `members` (`[group+user]`), `outbox` (`++seq, itemId, group`), `voiceJobs` (`opId, group`), `meta` (`key`). `openDb(name = 'buylist'): BuylistDB`.
  - `type Op = { seq?: number; kind: 'create'; item: Item } | { kind: 'patch'; itemId: string; group: string; fields: Partial<Item> }`.
  - `ops.ts` (все пишут в `items` и `outbox` одной транзакцией; `me` — id текущего пользователя):
    `addItem(db, me, group, list, text): Promise<Item>` — сверка повторов по локальной копии: неотмеченный дубль → возвращает его без операции; отмеченный → `setDone(false)`; иначе create с `source:'text'`, `category:''`.
    `setDone(db, me, id, done)`, `editText(db, id, text)`, `removeItem(db, id)`, `restoreItem(db, id)`, `clearDone(db, group, list): Promise<string[]>` (возвращает id для отмены), `restoreMany(db, ids)`.
  - `outbox.ts`: `interface Transport { create(item: Item): Promise<void>; update(id: string, fields: Partial<Item>): Promise<void> }`; ошибки транспорта — `class TransportError { kind: 'network' | 'auth' | 'gone' | 'conflict_exists' | 'fatal' }`. `flush(db, t: Transport): Promise<'done'|'offline'|'auth'>` — по порядку `seq`; `network` → остановиться, `'offline'`; `auth` → остановиться, `'auth'`, операции сохранены; `gone` (403/404 по группе) → удалить из очереди все операции этой группы и саму группу с пунктами локально, продолжить; `conflict_exists` у `create` → считать успехом; `fatal` → выкинуть операцию, продолжить.
  - `sync.ts`: `applyRemote(db, records: Item[]): Promise<void>` — запись поверх локальной, кроме полей, которые есть в неотправленных `patch`-операциях этого пункта, и кроме пунктов с неотправленным `create`. `getCursor(db)`/`setCursor(db, updated)` в `meta`.

- [ ] **Step 1: Failing tests** (`fake-indexeddb/auto`, отдельное имя БД на тест):
  - `ops`: `addItem` дважды «Молоко»/«молоко!» → один пункт, одна операция; отмеченный дубль → `done=false` и patch в очереди; `clearDone` помечает только отмеченные текущего списка и возвращает их id; `restoreMany` возвращает.
  - `outbox`: порядок вызовов транспорта соответствует порядку операций; `network` на второй операции → `'offline'`, вторая и третья остались; **новый экземпляр `openDb` с тем же именем видит оставшиеся операции и `flush` их отправляет** (Review Focus 1); `auth` → `'auth'`, ничего не удалено (Review Focus 4, локальная часть); `gone` для группы G → операции G и пункты G удалены, операции другой группы отправлены; `conflict_exists` на create → операция удалена, следующая отправлена.
  - `sync`: локально `setDone(true)` (в очереди), приходит remote с `done=false` и новым `text` → `done` остаётся `true`, `text` обновился (Review Focus 3); после отправки очереди тот же remote применяется полностью; пункт с неотправленным create не перезаписывается.
- [ ] **Step 2:** `npx vitest run ops outbox sync` → FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat(mobile): local db, ops, outbox, remote merge`.

---

## Task 9: Связь с PocketBase: вход, транспорт, pull и realtime

**Files:**
- Create: `mobile/app/lib/{api.ts,transport.ts,prefs.ts}`, `mobile/app/pages/login.vue`, `mobile/app/stores/ui.ts`, `mobile/tests/{transport,login}.test.ts`
- Modify: `mobile/app/app.vue` (старт: refresh токена, pull, подписки, flush по событиям)

**Interfaces:**
- Consumes: Task 3 (`auth/start`, `accept`, `claim-email`), Task 8.
- Produces:
  - `api.ts`: `pb: PocketBase` (на `runtimeConfig.public.pbUrl`, `LocalAuthStore` поверх `@capacitor/preferences`); `startLogin(email, inviteToken?): Promise<'ok'|'invite_required'>`; `requestCode(email): Promise<string /* otpId */>`; `confirmCode(otpId, code): Promise<void>`; `acceptInvite(token): Promise<string /* groupId */>`; `claimEmailInvites(): Promise<void>`; `me(): string | null`.
  - `transport.ts`: `pbTransport(pb): Transport` — маппинг ошибок SDK: нет ответа/`status 0` → `network`; 401 → `auth`; 403/404 → `gone`; 400 с ошибкой уникальности `id` на create → `conflict_exists`; прочие 4xx → `fatal`.
  - `syncLoop(pb, db)`: `start()` — pull групп полностью, участников — `GET /api/buylist/groups/{id}/members` по каждой группе → `db.members` (имя, цвет для аватарок), и пунктов `updated >= cursor` по всем группам → `applyRemote`, подписки `items`/`groups`/`memberships` (`subscribe('*')`) → `applyRemote`/обновление групп; `flush` при: старте, изменении очереди (debounce 300 мс), `Network` online, `App` resume, раз в 30 с. Результат `'auth'` → `ui.needLogin = true`.
  - `prefs.ts`: `getHideDone(group, list): boolean` / `setHideDone(...)`, `getLastSeen(group)` / `setLastSeen(group, iso)`, `pendingInvite` get/set — через `localStorage` в try/catch.
  - `stores/ui.ts` (Pinia): `currentGroup`, `currentList: 'shopping'|'todo'`, `needLogin`, `snackbar`.
  - Экран входа: email → «Получить код» → поле кода (6 цифр) → вход; на `invite_required` текст «Вход только по приглашению. Попроси ссылку у того, кто уже пользуется приложением.»; после входа: `pendingInvite` → `acceptInvite`, затем `claimEmailInvites`, затем `syncLoop.start()`.

- [ ] **Step 1: Failing tests:** `transport.test.ts` — по каждому классу ответа (подменённый `fetch`) правильный `kind`, включая **create, повторённый после потерянного ответа: сервер отвечает 400 `{data:{id:{code:'validation_not_unique'}}}` → `conflict_exists`** (Review Focus 2); `login.test.ts` (`@vue/test-utils`, api замокан) — `invite_required` показывает текст; успешный код вызывает `acceptInvite` при `pendingInvite` и затем `claimEmailInvites`; **при `needLogin` после 401 очередь в БД не тронута** (Review Focus 4).
- [ ] **Step 2:** `npx vitest run transport login` → FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5: Ручная проверка в браузере** (`npm run dev` + `server/scripts/dev.sh`, пользователь создан приглашением через superuser): вход по коду из лога, пункт, созданный через админку PocketBase, появляется без перезагрузки.
- [ ] **Step 6:** Commit `feat(mobile): auth, transport, sync loop`.

---

## Task 10: Главный экран (вариант B)

**Files:**
- Create: `mobile/app/pages/index.vue`, `mobile/app/components/{ListChips,BottomBar,ItemList,ItemRow,AddItemRow,Snackbar,MenuSheet}.vue`, `mobile/app/composables/useLive.ts`, `mobile/tests/{ItemList,ItemRow,ListChips}.test.ts`

**Interfaces:**
- Consumes: Task 7 `buildSections`, Task 8 ops, Task 9 `ui`, `prefs`.
- Produces:
  - `useLive<T>(query: () => Promise<T>, initial: T): Ref<T>` — Dexie `liveQuery`.
  - `ListChips` props `{groups: {id,name,is_personal}[], current: string, badges: Record<string, number>}`, emits `select(id)`, `add()`. Личная группа первой с подписью «Личное».
  - `BottomBar` props `{list, counts: {todo, shopping}}`, emits `switch(list)`; слот в центре — `MicButton` (Task 11).
  - `ItemRow` props `{item, showAuthor: boolean, authorColor?, authorInitial?}`, emits `toggle`, `edit(text)`, `remove`. Чекбокс вызывает `toggle` синхронно (без ожидания); тап по тексту → поле ввода, Enter — `edit`, пустой текст или Escape — отмена; свайп влево > 40% ширины → `remove`.
  - `AddItemRow` emits `add(text)`; после Enter очищается и остаётся в фокусе.
  - `Snackbar` — `ui.snackbar = {text, action?: {label:'Отменить', run}}`, 5 с.
  - `MenuSheet` — «Убрать отмеченные», «Участники и приглашение» (→ `/groups/[id]`), «Переименовать», «Выйти из группы», «Настройки». Для личной группы — только «Убрать отмеченные» и «Настройки».
  - Бейджи: число пунктов группы с `created_by != me`, `!deleted`, `created > lastSeen[group]`; `lastSeen` обновляется при выборе группы и при уходе с неё.
  - Шапка: название таба, 👁 (подсвечен, когда отмеченные скрыты); под списком при скрытых — «N отмеченных скрыто».

- [ ] **Step 1: Failing tests:**
  - `ItemList`: при `hideDone` отмеченных нет и есть подпись «1 отмеченных скрыто» (ровно строка из спеки с числом); заголовки секций по категориям.
  - `ItemRow`: клик по чекбоксу эмитит `toggle` и чекбокс сразу отмечен (до любого await); Enter в режиме правки эмитит `edit('Сметана 20%')`; пустой текст не эмитит.
  - `ListChips`: «Личное» первым; бейдж показывается только при > 0.
  - Страница (интеграция с fake-indexeddb): «Убрать отмеченные» → пункты скрыты, снекбар «Отменить» возвращает их.
- [ ] **Step 2:** `npx vitest run ItemList ItemRow ListChips` → FAIL.
- [ ] **Step 3:** Реализовать (визуально по макету `.superpowers/brainstorm/*/content/main-screen-b-v2.html`).
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5: Ручная проверка в браузере** (мобильный viewport 375×812): два окна под разными пользователями одной группы — отметка в одном видна в другом за ≤ 2 с; в DevTools Offline — отметки и добавление работают, после Online уходят.
- [ ] **Step 6:** Commit `feat(mobile): main screen variant B`.

---

## Task 11: Голосовой ввод

**Files:**
- Create: `mobile/app/lib/{voice.ts,voiceQueue.ts}`, `mobile/app/components/{MicButton,VoicePending}.vue`, `mobile/tests/{voice,voiceQueue}.test.ts`

**Interfaces:**
- Consumes: Task 6 (`/webhook/buylist-app`, формат аудио из Task 6 Step 1), Task 8 (`db.voiceJobs`), Task 9 (`pb.authStore.token`).
- Produces:
  - `voice.ts`: `interface Recognizer { available(): Promise<boolean>; start(onPartial: (t: string) => void): Promise<void>; stop(): Promise<string>; onEnd(cb): void; onError(cb): void }`, `interface Recorder { start(): Promise<void>; stop(): Promise<{base64: string; format: string}>; cancel(): Promise<void> }`, реализации на плагинах. `createHoldSession(rec: Recognizer, recorder: Recorder): { press(): Promise<void>; release(): Promise<VoiceResult | null>; cancel(): Promise<void>; partial: Ref<string>; mode: Ref<'recognizer'|'recorder'> }`, где `type VoiceResult = {text: string} | {audio: string; format: string}`. Логика: при `press` — если `available()` → распознаватель, иначе рекордер; распознаватель сам закончился, пока кнопка зажата → перезапуск, текст копится через пробел; ошибка распознавателя до первого текста → переключение на рекордер до конца удержания; `release` с пустым текстом → `null`.
  - `voiceQueue.ts`: `type VoiceJob = { opId; group; payload: VoiceResult; state: 'sending'|'waiting'|'failed'; createdAt }`. `enqueueVoice(db, group, payload): Promise<VoiceJob>`; `flushVoice(db, send: (job) => Promise<{status: number}>): Promise<void>` — 200 → удалить задание (пункты придут через realtime); сетевая ошибка → `state='waiting'`, оставить; 401 → оставить, `ui.needLogin`; прочие 4xx (включая 422 `parse_failed`) → удалить и показать снекбар «Не понял, повтори, пожалуйста».
  - `VoicePending` — плашки по `voiceJobs` текущей группы: `sending` → «Разбираю…», `waiting` → «Ждёт сети…».
  - `MicButton` — удержание: `pointerdown` → `press`, `pointerup` → `release` + `enqueueVoice` + `flushVoice`; смахивание влево > 80 px → `cancel`; во время записи — панель с текстом подсказки «отпусти — отправить, смахни влево — отмена» и `partial`.
  - Android-разрешение `RECORD_AUDIO` запрашивается при первом нажатии.

- [ ] **Step 1: Failing tests** (фейковые `Recognizer`/`Recorder`):
  - `voice`: распознаватель доступен → результат `{text}` из частичных; `onEnd` во время удержания → `start` вызван повторно, тексты склеены; ошибка до текста → режим `recorder`, результат `{audio, format}`; недоступен → сразу `recorder`; `cancel` → `release` даёт `null`, рекордер отменён.
  - `voiceQueue` (**Review Focus 5**): 200 → задания нет; `TypeError('Failed to fetch')` → `state='waiting'`, задание осталось, повторный `flushVoice` с 200 удаляет; 422 → задания нет и `ui.snackbar.text === 'Не понял, повтори, пожалуйста'`; 401 → задание осталось, `ui.needLogin`.
- [ ] **Step 2:** `npx vitest run voice voiceQueue` → FAIL.
- [ ] **Step 3:** Реализовать; `send` — `fetch(n8nAppUrl, {method:'POST', headers:{Authorization: token, 'Content-Type':'application/json'}, body: JSON.stringify({opId, groupId, ...payload})})`.
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat(mobile): voice input with on-device recognizer and whisper fallback`.

---

## Task 12: Группы, приглашения, вступление

**Files:**
- Create: `mobile/app/pages/groups/[id].vue`, `mobile/app/pages/join.vue`, `mobile/app/components/InviteSheet.vue`, `mobile/app/lib/invites.ts`, `mobile/tests/invites.test.ts`
- Modify: `mobile/app/app.vue` (обработка `appUrlOpen`), `mobile/app/components/ListChips.vue` («＋» → «Новая группа» / «Вступить по QR»)

**Interfaces:**
- Consumes: Task 2–3 маршруты, Task 9 `api`.
- Produces:
  - `parseInviteToken(url: string): string | null` — принимает `buylist://join?token=T`, `https://<любой хост>/i/T`, `…/pb/i/T`; иначе `null`.
  - Экран группы: участники (`GET members`), «Пригласить» → `InviteSheet` (QR из `url`, кнопка «Поделиться ссылкой» → `Share.share({url, text:'Присоединяйся к списку «<имя>»'})`, поле email → `invites/email`), для владельца — «Исключить» у участника и «Отозвать ссылку»; «Переименовать»; «Выйти из группы» с подтверждением; владельцу — «Удалить группу».
  - `join.vue`: кнопка «Сканировать QR» (`BarcodeScanner.scan()`), поле «Вставить ссылку»; токен → `acceptInvite` → переход на главный экран с выбранной группой; ошибка 410 → «Приглашение недействительно».
  - Deep link: `App.addListener('appUrlOpen')` → `parseInviteToken`; не вошёл → `pendingInvite` и `/login`; вошёл → `acceptInvite`.

- [ ] **Step 1: Failing tests** `invites.test.ts`: `parseInviteToken` для трёх форм и для мусора; `join.vue` с замоканным api — 410 показывает «Приглашение недействительно»; успешный accept выставляет `ui.currentGroup`.
- [ ] **Step 2:** `npx vitest run invites` → FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5: Ручная проверка в браузере:** пользователь A создаёт группу, получает ссылку; в другом профиле браузера B открывает `/join`, вставляет ссылку, входит (регистрация по приглашению) и видит группу; A исключает B → у B группа пропадает.
- [ ] **Step 6:** Commit `feat(mobile): groups, invites, join flow`.

---

## Task 13: Настройки и Алиса в приложении

**Files:**
- Create: `mobile/app/pages/settings.vue`, `mobile/tests/settings.test.ts`

**Interfaces:**
- Consumes: Task 5 (`alice/code`, коллекция `alice_links`).
- Produces: экран «Настройки»: блок «Алиса» — кнопка «Подключить Алису» → показывает код и фразу «Скажи: «Алиса, попроси Мой список, код 4821»» и таймер 10 минут; если привязка есть (`yandex_user_id` или `application_id` не пусты) — «Алиса подключена» и селект «Алиса добавляет в: [группа ▾]» (обновление `alice_links.target_group`); «Выйти из аккаунта» (очистить authStore и локальную БД после подтверждения, предупредив о неотправленных операциях, если очередь не пуста).

- [ ] **Step 1: Failing tests:** кнопка показывает код из замоканного api; селект шлёт `update` с выбранной группой; выход при непустой очереди показывает предупреждение «Есть неотправленные изменения, они пропадут».
- [ ] **Step 2:** `npx vitest run settings` → FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat(mobile): settings and alice pairing`.

---

## Task 14: Android-сборка и проверка на Samsung S23

**Files:**
- Create/Modify: `mobile/android/**` (генерация), `mobile/android/app/src/main/AndroidManifest.xml` (разрешения `INTERNET`, `RECORD_AUDIO`; intent-filter схемы `buylist` хост `join`; `<queries>` для `android.speech.RecognitionService`), `mobile/README.md` (сборка и подпись)

- [ ] **Step 1:** Установить Android command-line tools (SDK platform и build-tools версий, которых требует Capacitor 8), `ANDROID_HOME`; `cd mobile && npx cap add android && npm run generate && npx cap sync android`.
- [ ] **Step 2:** Debug-сборка с `NUXT_PUBLIC_PB_URL`/`NUXT_PUBLIC_N8N_APP_URL` на технический домен (после Task 15) или на IP машины в LAN (только для debug: `server.cleartext: true` в `capacitor.config.ts` под условием `NODE_ENV !== 'production'`). `cd android && ./gradlew assembleDebug` → APK.
- [ ] **Step 3:** Keystore для release (`*.keystore` вне git, пароли в `~/.gradle/gradle.properties`), `./gradlew assembleRelease` → подписанный APK.
- [ ] **Step 4: Ручной чек-лист на S23** (записать результат в `mobile/README.md`):
  1. вход по коду из письма;
  2. тап по чекбоксу без задержки; в режиме полёта отметки и добавление работают, после выхода из режима уходят на сервер;
  3. голос через распознаватель: «молоко два литра, хлеб и позвонить маме» → пункты в обоих табах;
  4. голос через whisper: выключить в настройках телефона голосовой ввод Google (или режим полёта без офлайн-пакета) → плашка «Ждёт сети…» → после сети пункты появляются;
  5. приложение убито с непустой очередью → после запуска изменения ушли;
  6. `buylist://join?token=…` из браузера открывает приложение и вступает в группу; QR сканируется.
- [ ] **Step 5:** Commit `build(mobile): android project and release signing`.

---

## Task 15: Развёртывание на VPS и переключение источников

**Files:**
- Create: `server/deploy/{pocketbase.service,nginx-pb.conf,backup.sh}`, раздел «PocketBase» в `DEPLOY.md`

**Interfaces:**
- Produces: PocketBase на `127.0.0.1:8090` (systemd, пользователь `pocketbase`, данные `/opt/pocketbase/pb_data`, env в `/opt/pocketbase/.env` 600: `PUBLIC_BASE_URL=https://3552083-hi85986.twc1.net/pb`, `BUYLIST_N8N_URL=https://3552083-hi85986.twc1.net`, `BUYLIST_SECRET=<сгенерировать>`); nginx `location /pb/ { proxy_pass http://127.0.0.1:8090/; proxy_buffering off; proxy_read_timeout 360s; ... }` в существующем server-блоке n8n.

- [ ] **Step 1:** Перед любыми изменениями на сервере показать владельцу точный список команд и получить «да» (изменение боевого сервера). Затем: бинарник, `pb_migrations`, `pb_hooks`, `pb_public`, unit, nginx location, `nginx -t && systemctl reload nginx`. Проверка: `curl -s https://3552083-hi85986.twc1.net/pb/api/health` → `{"code":200,...}`.
- [ ] **Step 2:** Админка: superuser; SMTP Яндекс (`smtp.yandex.ru:465`, TLS, ящик владельца, пароль приложения — вводит владелец сам); sender address; встроенный rate limit PocketBase включён. Проверка: письмо с OTP приходит на почту владельца.
- [ ] **Step 3:** Аккаунт владельца: создать через админку (verified), затем вход в приложении по коду.
- [ ] **Step 4:** `backup.sh` (ежедневный `pocketbase` backup API или копия `pb_data` с ротацией 14 дней) в cron.
- [ ] **Step 5:** n8n: `node n8n/app/build.js --pb-url https://3552083-hi85986.twc1.net/pb`; владелец импортирует workflow, создаёт credential «PocketBase secret» (`X-Buylist-Secret`), снимает с публикации и архивирует старый Telegram-workflow (освобождает путь `alice-buylist`), публикует новый. Проверка: `curl` на `/webhook/buylist-app` с токеном владельца → 200 и пункты в приложении.
- [ ] **Step 6:** Алиса: «Настройки → Подключить Алису» → фраза с кодом на ТВ → «Готово, Алиса подключена.» → «Алиса, попроси Мой список купить батарейки» → пункт в группе «Семья».
- [ ] **Step 7:** Release APK положить в `/opt/pocketbase/pb_public/apk/buylist.apk`.
- [ ] **Step 8:** Commit `ops: pocketbase deployment`.

---

## Task 16: Переезд на новый домен и рассылка приглашений (последний шаг)

**Files:**
- Modify: `server/pb_hooks/invites.pb.js` (маршрут `GET /.well-known/assetlinks.json` из env `ANDROID_CERT_SHA256`, пакет `ru.buylist.app`), `mobile/android/app/src/main/AndroidManifest.xml` (intent-filter `https://<домен>/i/*` с `android:autoVerify="true"`), `mobile/.env.example`, `DEPLOY.md`
- Test: `server/tests/invites.test.ts` (+ тест assetlinks)

- [ ] **Step 1: Failing test:** `GET /.well-known/assetlinks.json` → JSON с `package_name: 'ru.buylist.app'` и отпечатком из env.
- [ ] **Step 2:** `npx vitest run invites` → FAIL; реализовать; → PASS.
- [ ] **Step 3:** Владелец покупает домен и направляет A-запись на VPS. nginx: новый server-блок домена целиком на PocketBase (`/` → `127.0.0.1:8090`), сертификат Let's Encrypt (не через webroot сайта darts — отдельный `--nginx` или webroot в собственном каталоге). `PUBLIC_BASE_URL=https://<домен>`. n8n: пересобрать с `--pb-url https://<домен>`, переимпортировать.
- [ ] **Step 4:** Release APK с `NUXT_PUBLIC_PB_URL=https://<домен>` и App Links; выложить в `pb_public/apk/`. Проверка: `adb shell pm get-app-links ru.buylist.app` → домен `verified`; ссылка-приглашение из Telegram открывает приложение.
- [ ] **Step 5:** Владелец рассылает приглашения семье.
- [ ] **Step 6:** Commit `feat: move to production domain with app links`.
