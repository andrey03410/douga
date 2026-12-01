# План

**Цель:** студия Douga использует записи Hibiki по ссылке — превью, анализ, рендер, `/watch`,
экспорт — без копий; агент и сайт выбирают медиа из Hibiki; Hibiki знает об использовании.

**Подход:** клиент `src/server/hibiki/`, привязка `hibiki` в SDK, ветка «удалённый файл»
у каждого потребителя `StudioFile`, прокси с Range, синхронизация отметок с очередью
повторов, инструменты MCP и вкладка в панели «Медиа».

## Задачи

- [x] **1. Клиент.** `src/server/hibiki/{config,client,schemas,sign}.ts`, `.env.example`.
  Тесты: подпись совпадает с эталоном Hibiki, subject из Kaname/локального логина,
  выключенная интеграция, разбор ответов, таймаут → `HIBIKI_UNAVAILABLE`.
- [x] **2. Привязка в SDK.** `packages/video` schema/types/context/compiler: `kind:"hibiki"`,
  сверка id/hash. Тесты SDK: валидная/невалидная привязка, mismatch.
- [x] **3. Разрешение и состояние.** `assets.ts` (references, resolveAssets), `content.ts`/
  `content-assets.ts` (`hibiki:<id>[:role]`), `refs.ts` (check/update). Тесты с поддельным
  Hibiki (http-сервер с Range): манифест без копии, диагностика missing/replaced/unavailable,
  короткая форма, обновление ссылок.
- [x] **4. Удалённые файлы снимка.** `StudioFile.remote`, заморозка, `StudioSnapshot.bytes`,
  рендер (`render-frames.ts`, `StudioVideo` http в static), раскадровка, интерактив,
  `/api/studio/media`, `/watch`, экспорт .html без кеша, анализ по ссылке.
  Тесты: заморозка не создаёт файлов, публичная отдача проксирует Range, экспорт не пишет
  `StudioExportCache` для удалённых срезов.
- [x] **5. Прокси.** `/api/hibiki/files/:fileId`, `/api/hibiki/items/:id/artwork`.
  Тесты: Range/HEAD/304 проходят, чужой пользователь без subject — 403.
- [x] **6. Учёт использования.** `HibikiUseSync` (schema), `uses.ts`, вызовы из
  сохранения/коммита/публикации/снятия/удаления. Тесты: набор и состояние, повтор после сбоя.
- [x] **7. MCP.** `hibiki_*` инструменты, инструкции. Тесты: настоящий MCP-клиент на
  поддельном Hibiki — поиск, проверка, обновление ссылок, `video_content_set` с `hibiki:`.
- [x] **8. UI.** Вкладка «Hibiki» и блок ссылок в панели «Медиа», маршруты студии.
  Готово: браузер десктоп + 375 px.
- [x] **9. Знания.** Карточки `media`, `studio-sdk`, `render`, `mcp`, `dev-env`; README env.

## Живые проверки

- Локально Douga + настоящий Hibiki 31: три сценария владельца через настоящий MCP на
  проверочной медиатеке, превью со звуком, кадры/клип воркера, `/watch`, экспорт .html,
  удаление и замена в Hibiki → состояния и предупреждения.
- Прод после деплоя: вход, вкладка Hibiki и поиск по медиатеке andrey (только чтение),
  `df` до и после, удаление старых образов.
