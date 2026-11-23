# Buy List

## Публикация Android APK

Сразу после успешной сборки подписанного release APK опубликуй его на VPS PocketBase, заменив `/opt/pocketbase/pb_public/apk/buylist.apk`. Используй настройки production из [DEPLOY.md](DEPLOY.md).

Если для публикации нужен пароль `sudo`, загрузи на VPS APK и скрипт `apply.sh`. Скрипт должен сверить SHA-256 нового APK и заменить публичный файл через переименование в том же каталоге. Дай пользователю одну команду `ssh -t … 'sudo bash …/apply.sh'`.

Проверь, что SHA-256 файла по адресу `https://pocketbase.ab-dev.ru/apk/buylist.apk` совпадает с SHA-256 собранного APK. Сообщи результат публикации вместе с результатом сборки.
