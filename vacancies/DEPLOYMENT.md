# Публикация системы трудоустройства Coffeeman

GitHub Pages публикует страницы каталога `vacancies/` из корня ветки `main`. Сервер работает в Firebase проекта `bonoid-2c468`. Касса, официанты и административная панель используют другой проект, `gbank-838eb`.

## Первичная настройка Firebase

1. В Firebase Console проекта `bonoid-2c468` проверьте доступность экземпляра Realtime Database `bonoid-2c468-default-rtdb`. Если база деактивирована, восстановите её. Для Cloud Functions второго поколения нужен тариф Blaze. В Authentication включите провайдер **Anonymous** и добавьте `dalordjot-svg.github.io` в список **Authorized domains**. Вход HR использует Firebase Custom Authentication.
2. Настройте отдельную учётную запись выполнения. Пользователю, выполняющему развёртывание, нужен доступ к Firebase CLI, Cloud Functions, IAM и Secret Manager, включая право использовать эту сервисную учётную запись. Команды выполняются из корня репозитория. Используйте Node.js 22, Firebase CLI и Google Cloud CLI.

   ```bash
   firebase login
   gcloud auth login
   gcloud iam service-accounts create coffeeman-recruitment --project bonoid-2c468
   gcloud projects add-iam-policy-binding bonoid-2c468 \
     --member=serviceAccount:coffeeman-recruitment@bonoid-2c468.iam.gserviceaccount.com \
     --role=roles/firebasedatabase.admin
   gcloud iam service-accounts add-iam-policy-binding coffeeman-recruitment@bonoid-2c468.iam.gserviceaccount.com \
     --project bonoid-2c468 \
     --member=serviceAccount:coffeeman-recruitment@bonoid-2c468.iam.gserviceaccount.com \
     --role=roles/iam.serviceAccountTokenCreator
   ```
3. В Realtime Database → **Rules** скопируйте актуальные правила в закрытый временный файл. Просмотрите существующую ветку `vacancies` и проверьте интеграции, которые к ней обращаются. Если там есть рабочие вакансии или анкеты, проверьте их структуру и сделайте резервную копию перед публикацией. Скрипт заменяет только правила ветки `vacancies` и сохраняет остальные ветки. Сверьте результат с текущими правилами перед нажатием **Publish** в консоли.

   ```bash
   umask 077
   recruitment_setup_dir="$(mktemp -d)"
   # Сохраните действующие правила в "$recruitment_setup_dir/current.json".
   node recruitment-functions/merge-rules.mjs \
     "$recruitment_setup_dir/current.json" "$recruitment_setup_dir/merged.json"
   diff -u "$recruitment_setup_dir/current.json" "$recruitment_setup_dir/merged.json"
   ```

   Если анонимный запрос к корню базы возвращает HTTP 200, дочернее правило не сможет запретить доступ к анкетам. Перенесите разрешающие корневые правила в явные ветки интеграций после проверки их клиентов. Подготовьте это изменение в копии правил, проверьте основные операции этих интеграций в симуляторе Firebase и опубликуйте правила вместе с защищённой веткой `vacancies`. Корневые разрешения, которые распространяются на `vacancies`, должны быть закрыты.

   После публикации проверьте коды ответов. Для опубликованных вакансий ожидается HTTP 200, а для анонимного запроса анкет — HTTP 401.

   ```bash
   curl -sS -o /dev/null -w '%{http_code}\n' 'https://bonoid-2c468-default-rtdb.firebaseio.com/vacancies/jobs.json?orderBy=%22published%22&equalTo=true'
   curl -sS -o /dev/null -w '%{http_code}\n' 'https://bonoid-2c468-default-rtdb.firebaseio.com/vacancies/applications.json?shallow=true'
   ```

   Файл `firebase.recruitment.emulator.json` подключает отдельные правила только для эмулятора. Боевой файл `firebase.recruitment.json` развёртывает функции. Объединённые правила публикуются в консоли.

4. Создайте ключ для защиты от повторных анкет. Он должен сохраняться между развёртываниями. Смена ключа сбрасывает сопоставление повторов.

   ```bash
   node --input-type=module -e 'import {randomBytes} from "node:crypto"; process.stdout.write(randomBytes(32).toString("hex"))' \
     > "$recruitment_setup_dir/dedup.key"
   firebase functions:secrets:set RECRUITMENT_DEDUP_KEY --project bonoid-2c468 --data-file "$recruitment_setup_dir/dedup.key"
   ```
5. Выпустите первый PIN менеджера по инструкции ниже. После входа зайдите в **Настройки**, заполните данные реального оператора, контакт для отзыва согласия и действующий текст условий. Только затем опубликуйте первую вакансию. Если раньше использовалась отдельная HR-учётная запись с PIN в качестве пароля, после перехода отключите эту учётную запись и старую функцию входа, если она была развёрнута. Сведения из старого деморежима и из проекта `gbank-838eb` автоматически не переносятся.

## Установка, смена и отзыв PIN

1. Для первого выпуска оставьте файл `hr-keys.json` отсутствующим. При ротации выгрузите действующий секрет в приватный временный каталог командой ниже. Не включайте трассировку команд, запись экрана или запись вывода терминала.

   ```bash
   firebase functions:secrets:access RECRUITMENT_HR_KEYS --project bonoid-2c468 \
     > "$recruitment_setup_dir/hr-keys.json"
   ```
2. Выпустите код из приватного терминала. Используйте устойчивый уникальный идентификатор сотрудника из латинских букв нижнего регистра, цифр, дефисов и подчёркиваний. Повторный выпуск для того же идентификатора меняет его код. Роль `manager` может управлять вакансиями и условиями обработки данных, роль `recruiter` управляет анкетами. При отзыве выполните `remove` вместо `issue` и опустите роль.

   ```bash
   node recruitment-functions/manage-keys.mjs "$recruitment_setup_dir/hr-keys.json" issue manager-01 manager
   ```

   Утилита показывает случайный шестизначный PIN один раз. Передайте его сотруднику по защищённому каналу. В файле есть только версии, соли, хеши и роли. Храните файл как секрет.

3. Загрузите секрет и разверните функции найма.

   ```bash
   firebase functions:secrets:set RECRUITMENT_HR_KEYS --project bonoid-2c468 --data-file "$recruitment_setup_dir/hr-keys.json"
   firebase deploy --only functions:recruitment --project bonoid-2c468 --config firebase.recruitment.json
   ```
4. В Realtime Database установите строковое значение `vacancies/settings/keyVersion`, показанное утилитой. Все прежние сеансы потеряют доступ. Пока версия базы и версия секрета различаются, вход закрыт. Для немедленного отзыва сеансов установите новую версию перед развёртыванием. После проверки удалите временные файлы с секретами и отключите прежнюю версию секрета в Secret Manager, если она больше не нужна для отката.

Сервер допускает до шести попыток за 15 минут для группы IP и до 40 неверных вводов за сутки для проекта. Прямые записи с клиентов закрыты правилами. Функции Firebase выполняют проверку схемы, полномочий, согласия и статусов. Комментарии видны сотрудникам HR. Журнал действий доступен администратору проекта в Firebase Console. Отклики с одинаковым телефоном на одну вакансию сохраняются один раз.

Для экспорта анкеты HR использует системную печать браузера. Выберите «Сохранить как PDF» и формат A4, если браузер позволяет изменить формат. Скачанные анкеты содержат персональные данные и требуют такого же хранения, как данные в самой HR Studio.

## Проверка на эмуляторах

Нужны Node.js, Java, Firebase CLI, доступ к CDN Firebase и Chromium. Из корня репозитория выполните:

```bash
npm ci
npm ci --prefix recruitment-functions
npx playwright install chromium
node recruitment-functions/test/run.mjs
```

Для установленного Chromium задайте переменную `RECRUITMENT_CHROMIUM` с путём к исполняемому файлу. Утилита временно создаёт тестовые ключи, запускает Auth, Realtime Database и Functions на локальных портах и удаляет ключи после завершения.
