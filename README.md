svitlo is mobile app, where you can see how long you have light on/off 
firstly this app contain data to Zaporizhzhya, later will be more cities, all for free
# Світло ЗП — готовый проект для Android (APK)

## Как запустить за 3 шага (без Android Studio)

1. **Создай репозиторий на GitHub** (например, `svitlo-zp`) и загрузи в него **все файлы из этого архива**.
2. **Включи GitHub Pages:** зайди в `Settings` -> `Pages` -> `Branch: main` -> `Save`.
   Через минуту появится твоя ссылка на автообновляемый JSON-фид:
   `https://<твой-ник>.github.io/svitlo-zp/data/schedule.json`
3. **Запусти сборку APK:** перейди во вкладку `Actions`:
   - Запусти `Update Svitlo ZP Schedule` (`Run workflow`), чтобы сразу собрались свежие графики.
   - Запусти `Build Android APK` (`Run workflow`). Через 3–5 минут внизу страницы в разделе **Artifacts** скачай готовый `svitlo-zp-debug-apk` (`app-debug.apk`).

## Настройка на телефоне
- Установи APK и разреши **Уведомления**.
- Открой вкладку **Прогноз & Импорт**, вставь свою ссылку `https://<твой-ник>.github.io/svitlo-zp/data/schedule.json` и нажми **Проверить сейчас**.
- Выбери нужные интервалы напоминаний (`5`, `10`, `15`, `30`, `50`, `60`, `120` или любое своё число минут) и нажми **Сохранить и перепланировать**.
- Приложение полностью работает **офлайн** (с маленькой точкой Онлайн/Офлайн сверху возле названия) и само обновляется при появлении интернета.
