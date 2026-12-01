# Технические решения

Автономный режим: решения приняты агентом и сверены с кодом `main` (31ddb51).
Контракт Hibiki — [Hibiki 31, tech.md](https://github.com/andrey03410/hibiki/blob/codex/31-service-library-access/.ai/features/31-service-library-access/tech.md)
(маршруты `/internal/consumer/v1`, подписанные ссылки, отметки использования).

## Исходная система

- **Привязки.** `assetBindingSchema` ([schema.ts](../../../packages/video/src/schema.ts)) — `pool`,
  `track`, `builtin`; необязательный `hash` закрепляет байты. Манифест `ResolvedAsset.src` —
  любая строка. Компилятор проверяет `ASSET_ID_MISMATCH` (pool) и `ASSET_HASH_MISMATCH`.
  Короткая форма `content.ts` пишет только `{kind:"pool"}`; `content-assets.ts` проверяет `Art`.
- **Разрешение.** `resolveAssets` ([assets.ts](../../../src/server/studio/assets.ts)) работает
  только с локальными файлами: `safeFile` → SHA-256 → (копия в `versions/` при `directory`) →
  проба → URL `/api/arts|tracks|studio/builtin`. `StudioFile {path, hash, bytes, poster…}`
  ([types.ts](../../../src/server/studio/types.ts)) — путь относительно storage; на нём
  держатся заморозка (`revisions.ts` перехэширует), рендер (`render-frames.ts` копирует
  в `serve/public` и отдаёт через `staticFile`), раскадровка (`storyboard.ts`),
  интерактив (`interactive.ts` `copyFrozen`), `/api/studio/media` (`http-media.ts`),
  `/watch` (`watch-public.ts` по имени `<sha256><ext>`) и экспорт .html
  (`export-slice.ts`: нарезка ffmpeg с кешем `StudioExportCache` на диске).
- **Плеер.** `StudioVideo` `assetMode: "url" | "static"`; `static` оборачивает всё в
  `staticFile`. Превью в студии — `url`.
- **Анализ.** `decodePcm`/`probeMediaInfo` принимают строку для `ffmpeg -i`; статический
  ffmpeg поддерживает http. Анализ «активного отрезка» кешируется в `StudioAnalysis` по хэшу.
- **Kaname.** `KanameIdentity {userId, issuer, subject}`; Douga спрашивает Kaname только
  о своём назначении. Площадки на проде — в сети `friends_default`, Hibiki — `http://hibiki:8790`.
  Caddy срезает `Authorization` на общих маршрутах, поэтому Douga ходит в Hibiki напрямую.
- **MCP.** `video_content_set` (короткая форма), `video_draft_patch/replace` (сырые привязки),
  `video_asset_list/inspect` (пул). Ошибки студии — `StudioError(code, diagnostics)`.
- **Диагностика.** `{severity, code, message, path}`; ошибка снимает `ready` и блокирует
  заморозку и задания, предупреждение — нет.
- **UI.** Выбора медиа «в карточке» нет; есть панель «Медиа» в `StudioWorkspace.tsx`
  с поиском по пулу и кнопкой «Копировать привязку».
- **Прод.** Отдельного процесса воркера студии в compose нет; рендер на проде не запускается.

## Решения

### T01. Клиент Hibiki и настройки

- **Решение:** модуль `src/server/hibiki/` (`server-only`).
  - Переменные: `HIBIKI_URL` (внутренний адрес), `HIBIKI_SERVICE_TOKEN` (ключ сервиса
    `douga` в Hibiki), `HIBIKI_PUBLIC_URL` (ссылки на сайт Hibiki, необязательна),
    `HIBIKI_LOCAL_LOGIN` (только без Kaname: логин Hibiki для локальной установки).
    Без `HIBIKI_URL`/`HIBIKI_SERVICE_TOKEN` интеграция выключена: вкладки и инструментов нет,
    привязка `hibiki` даёт `HIBIKI_DISABLED`.
  - Личность: `KanameIdentity.subject` пользователя; без Kaname — `HIBIKI_LOCAL_LOGIN`.
  - JSON-вызовы — `fetch` с `Authorization` и `X-Kaname-Subject`, `cache: "no-store"`,
    таймаут 5 с; ответы проверяются zod-схемами (копия `ConsumerItemDto`).
  - `signedFileUrl(subject, fileId, stream?)` — HMAC-SHA256 ключом сервиса, срок 6 ч
    (рендер), формат — Hibiki T04.

### T02. Привязка `hibiki`

- **Решение:** `{kind:"hibiki", itemId, fileId, stream?: int ≥ 0, trackId?, hash}`;
  `hash` (SHA-256 файла Hibiki) обязателен. `stream`+`trackId` — видео-только поток
  видеоряда аудиозаписи. Компилятор сверяет `manifest[key].id` с `itemId` и `hash`.
- Разрешение ссылки агента `hibiki:<itemId>[:visual|:sound]`:
  - звук: основной файл записи со звуком;
  - видео: видеоряд (`trackId`, `stream`, файл дорожки), иначе основной файл видео-записи,
    иначе ошибка `HIBIKI_NO_VIDEO`;
  - без суффикса роль берётся из поля: `audioAssetId`/`musicAssetId` — звук,
    `visualAssetId`/`backgroundAssetId` — видео.
- `references()` проверяет все привязки `hibiki` одним вызовом `refs/check`: запись
  участника и файл/дорожка принадлежат записи, иначе `ASSET_NOT_FOUND`.

### T03. Файл снимка без копии

- **Решение:** `StudioFile.remote?: {provider:"hibiki", itemId, fileId, stream?}`; `path`
  такого файла — метка `hibiki/<fileId>[/<stream>]`, `bytes` — размер в Hibiki.
  `isRemoteFile()` и `remoteFileUrl()` в `src/server/hibiki/files.ts`. Каждый потребитель
  `files` ветвится:
  - заморозка/коммит/создание — не копирует, не перехэширует (хэш закреплён в привязке
    и равен ETag Hibiki), `StudioSnapshot.bytes` не учитывает удалённые файлы;
  - рендер и раскадровка — `src` = подписанная абсолютная ссылка; `StudioVideo` в режиме
    `static` пропускает `http(s)://` без `staticFile`. Remotion скачивает файл во
    временный кеш рендера и удаляет его после — постоянной копии нет;
  - интерактив — `copyFrozen` пропускает удалённые файлы, отдача — прокси;
  - `/api/studio/media` и превью — прокси T04;
  - `/watch` и интерактив по ссылке — прокси от имени владельца публикации;
  - экспорт .html — нарезка удалённого источника во временный каталог запроса без записи
    в `StudioExportCache`, целый файл встраивается потоком из Hibiki; временные файлы
    удаляются по завершении ответа;
  - анализ звука — `ffmpeg -i <подписанная ссылка>`, кеш `StudioAnalysis` по хэшу как раньше;
  - метаданные (длительность, звук, размеры) берутся из ответа Hibiki, без пробы.

### T04. Прокси файлов

- **Решение:** `GET|HEAD /api/hibiki/files/:fileId[?stream=N]` и
  `/api/hibiki/items/:itemId/artwork?size=` для сессии/токена Douga. Сервер строит
  подписанную ссылку для участника, передаёт `Range`/`If-None-Match`, возвращает статус,
  `content-range`, `content-length`, `content-type`, `etag`, `accept-ranges` и тело потоком.
  `cache-control: private`. Hibiki сам проверяет, что файл принадлежит участнику.
  Публичные маршруты `/api/watch/...` и интерактив используют ту же функцию с subject
  владельца публикации.

### T05. Состояние ссылок

- **Решение:** при разрешении привязок один вызов `refs/check`:
  - `missing` (нет записи, файла или дорожки) — ошибка `HIBIKI_SOURCE_MISSING`;
  - `replaced` (основной источник или видеоряд записи сменился) — предупреждение
    `HIBIKI_SOURCE_REPLACED` с прежней и новой длительностью;
  - Hibiki недоступен или нет назначения — ошибка `HIBIKI_UNAVAILABLE`.
  Опубликованная страница не пересчитывается: недоступный файл отдаёт 404, страница
  показывает карточку без этого медиа.
- `hibikiRefsUpdate(projectId, keys|all)` переписывает привязки черновика на текущий
  источник (новые `fileId`/`stream`/`trackId`/`hash`); активный отрезок пересчитается по
  новому хэшу.

### T06. Учёт использования в Hibiki

- **Решение:** `syncHibikiUses(userId, projectId)` собирает привязки `hibiki` из черновика,
  головы и снимков публикаций (обычной и интерактивной). Запись из публикации —
  `published`, иначе `draft`. `PUT …/projects/:id/uses` с названием и ссылкой
  `<публичный адрес>/studio/<id>`; удаление проекта — пустой набор.
  Вызывается после сохранения черновика, коммита, публикации, снятия публикации и удаления.
  Таблица `HibikiUseSync {projectId @id, userId, attempts, lastError, updatedAt}` хранит
  невыполненные синхронизации; каждая следующая синхронизация и `hibiki_refs_check`
  сначала досылают их. Сбой Hibiki не ломает сохранение проекта.

### T07. MCP

- **Решение:** короткая форма (`video_content_set`) принимает `hibiki:<id>[:visual|:sound]`
  в `visualAssetId`, `audioAssetId`, `musicAssetId`, `backgroundAssetId`; сырые привязки —
  `{kind:"hibiki", …}`. Новые инструменты (регистрируются только при включённой интеграции):
  - `hibiki_search` — фильтры Hibiki (`query`, `kind`, `tagIds`, `tagMode`,
    `performanceFilter`, `needsClassification`, `sort`, `cursor`, `limit ≤ 200`);
  - `hibiki_items {ids ≤ 200}`, `hibiki_tags`, `hibiki_playlists`,
    `hibiki_playlist_items {playlistId, offset, limit}`;
  - `hibiki_refs_check {projectId}` и `hibiki_refs_update {projectId, keys?}`.
  Инструкции MCP: подбор по разметке лучше вести через MCP Hibiki, ссылки передавать
  как `hibiki:<id>`; Douga не копирует медиа Hibiki.

### T08. UI

- **Решение:** в панели «Медиа» `StudioWorkspace` переключатель «Пул · Hibiki» (если
  интеграция включена). Вкладка Hibiki: поиск, список (обложка через прокси, название,
  тип и длительность, отметка «видеоряд»), прослушивание через прокси, «Копировать
  привязку» (звук/видео — готовая `hibiki`-привязка). Блок «Ссылки Hibiki в проекте»:
  состояние каждой ссылки и «Обновить» для заменённых. Вызовы — новые маршруты
  `GET /api/studio/hibiki/search`, `POST /api/studio/projects/:id/hibiki/refs[/update]`.

### T09. Квоты и место

- **Решение:** файлы Hibiki не входят в квоту пула и размер снимков Douga; Douga их не
  хранит. Временные файлы рендера и экспорта удаляются после операции.

## Мобильная раскладка

Вкладка повторяет поведение панели пула на узкой ширине: переключатель на всю ширину,
поиск, строки результатов с целями ≥ 44 px, без горизонтальной прокрутки. Проверка —
встроенный браузер на 375 px и в альбоме; десктоп — сравнение со старым видом панели.

## Затронутые зоны

- [`.ai/map/media.md`](../../map/media.md) — второй источник медиа, прокси.
- [`.ai/map/studio-sdk.md`](../../map/studio-sdk.md) — привязка `hibiki`, удалённые файлы снимка,
  диагностика, учёт использования.
- [`.ai/map/render.md`](../../map/render.md) — `http(s)` в режиме `static`, экспорт без кеша.
- [`.ai/map/mcp.md`](../../map/mcp.md) — инструменты `hibiki_*`, ссылки `hibiki:`.
- [`.ai/map/dev-env.md`](../../map/dev-env.md) — переменные `HIBIKI_*`.

## Живые проверки

- Локально с настоящим Hibiki: проект с музыкой раундов и видео карточек из Hibiki;
  превью со звуком и перемоткой, кадры и клип воркера, `/watch`, экспорт .html, анализ
  отрезка; удаление и замена в Hibiki → состояния в студии и предупреждения в Hibiki;
  настоящий MCP по трём сценариям владельца на проверочной медиатеке.
- Прод: сайт и вкладка Hibiki открываются, поиск по боевой медиатеке andrey работает,
  без записи в чужие проекты.
