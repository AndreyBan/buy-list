# Buy list — мобильное приложение

Nuxt 4 (SPA) + Capacitor 8, пакет `ru.buylist.app`.

## Разработка

```bash
npm i
cp .env.example .env   # NUXT_PUBLIC_PB_URL, NUXT_PUBLIC_N8N_APP_URL
npm run dev
npx vitest run
```

## Android: окружение

- JDK 21 с компилятором: `sudo apt install openjdk-21-jdk-headless` (одного JRE мало).
- Android SDK в `~/Android/Sdk`: `platform-tools`, `platforms;android-36`,
  `build-tools;35.0.0` (его требует Android Gradle Plugin) и `build-tools;36.0.0`.
- `android/local.properties` (не в git): `sdk.dir=/home/<user>/Android/Sdk`.

## Debug-сборка

```bash
npm run generate && npx cap sync android
cd android && ./gradlew assembleDebug
# → app/build/outputs/apk/debug/app-debug.apk
```

Для debug-сборок (`NODE_ENV !== 'production'`) включён `cleartext`, поэтому
`NUXT_PUBLIC_PB_URL` может указывать на IP машины в LAN по http.

## Release-сборка и подпись

Keystore создаётся один раз и хранится вне git (`*.keystore` в `.gitignore`).
Потеря keystore = невозможность обновить установленное приложение.

```bash
keytool -genkeypair -v -keystore ~/keys/buylist.keystore -alias buylist \
  -keyalg RSA -keysize 2048 -validity 10000
```

В `~/.gradle/gradle.properties` (или переменные окружения с теми же именами):

```properties
BUYLIST_KEYSTORE=/home/<user>/keys/buylist.keystore
BUYLIST_KEYSTORE_PASSWORD=...
BUYLIST_KEY_ALIAS=buylist
BUYLIST_KEY_PASSWORD=...
```

```bash
NODE_ENV=production npm run generate && NODE_ENV=production npx cap sync android
cd android && ./gradlew assembleRelease
# → app/build/outputs/apk/release/app-release.apk
```

Без этих свойств `assembleRelease` соберёт неподписанный APK.

## Чек-лист на Samsung S23

Не пройден. Заполнить после развёртывания сервера (Task 15).

| # | Проверка | Результат |
|---|----------|-----------|
| 1 | Вход по коду из письма | — |
| 2 | Тап по чекбоксу без задержки; режим полёта: отметки и добавление работают, после — уходят на сервер | — |
| 3 | Голос через распознаватель: «молоко два литра, хлеб и позвонить маме» → пункты в обоих табах | — |
| 4 | Голос через whisper (распознаватель выключен) → «Ждёт сети…» → пункты после сети | — |
| 5 | Приложение убито с непустой очередью → после запуска изменения ушли | — |
| 6 | `buylist://join?token=…` из браузера открывает приложение и вступает в группу; QR сканируется | — |
