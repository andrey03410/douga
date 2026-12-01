# AI Video SDK (студия)

Это единственная точка входа в видео Douga. Ролик (топ, пикер или тир-лист;
низкоуровневый SDK также поддерживает доски) описывается каноническим
версионированным JSON `VideoDocument`. Его правят на сайте и через MCP,
проверяют, ведут историю и рендерят через устойчивую очередь.


## Медиатека Hibiki (задача 39)

- **Привязка** `{kind:"hibiki", itemId, fileId, stream?, trackId?, hash, role?}` ([`schema.ts`](../../packages/video/src/schema.ts)); `hash` (SHA-256 файла в Hibiki, = его ETag) обязателен; id — только `[A-Za-z0-9_-]{1,200}`; `role: "sound"|"video"` — как документ использует запись (её пишут панель, MCP и короткая форма; без неё роль выводится из полей документа). `stream`+`trackId` — видео-только поток видеоряда аудиозаписи; `trackId` без `stream` — видеоряд отдельным файлом. Компилятор сверяет `manifest[key].id` с `itemId` (`ASSET_ID_MISMATCH`) и хэш (`ASSET_HASH_MISMATCH`).
- **Короткая форма:** `visualAssetId`/`audioAssetId`/`musicAssetId`/`backgroundAssetId` принимают `hibiki:<itemId>[:visual|:sound]`. Без суффикса роль — по полю (звук: основной файл; видео: видеоряд, иначе основной файл видео-записи, иначе `HIBIKI_NO_VIDEO`). Разрешает `hibikiContentResolver` ([`refs.ts`](../../src/server/hibiki/refs.ts)) одним `POST items`; `buildVideoContent(doc, input, {binding})` в SDK только кладёт готовую привязку. Новый участник без `label` получает название записи (P06).
- **Разрешение:** `resolveAssets` отдаёт используемые привязки `hibiki` (поля медиа и токены; неиспользуемые не проверяются и не отмечаются) в `resolveHibikiAssets` — один `POST refs/check`, метаданные из ответа Hibiki (без пробы; проба по подписанной ссылке — только если Hibiki файл больше не описывает, например сменённый видеоряд; `HEAD` и один `ffmpeg` с жёстким сроком 15 с, кэш по `fileId+stream+hash`). `src` — прокси `/api/hibiki/files/<fileId>[?stream=N]` (режим `file` — подписанная ссылка). Диагностика на `bindings.<key>`: `HIBIKI_SOURCE_MISSING` (ошибка), `HIBIKI_SOURCE_REPLACED` (предупреждение, «4:12 вместо 1:30», играет прежний файл), `HIBIKI_UNAVAILABLE` (ошибка), `HIBIKI_DISABLED` (ошибка). `references()` Hibiki не вызывает: он идёт внутри транзакций SQLite, а сломанный источник не должен мешать сохранить черновик; владение проверяют `refs/check` и сама Hibiki при каждом чтении файла.
- **Удалённые файлы снимка:** `StudioFile.remote {provider:"hibiki", itemId, fileId, stream?, mime}`, `path` — метка `hibiki/<fileId>[/<stream>]`. Заморозка/коммит не копируют и не перехэшируют их, `StudioSnapshot.bytes`, бюджет входа заданий и учёт места (`localBytes`) их не считают. Раскадровка (`copyFrozen`, проверки ревизии) их пропускает. Анализ активного отрезка декодирует подписанную ссылку, кеш `StudioAnalysis` — по хэшу, как раньше.
- **Публичные страницы:** `/watch` и интерактив называют файл `<sha256><ext по mime>` и отдают его прокси с subject владельца публикации; одинаковые байты целым файлом и потоком видеоряда — одно имя, отдаётся целый файл. Источник, удалённый в Hibiki, отвечает 404; `/watch` при открытии проверяет удалённые файлы снимка одним `refs/check` от имени владельца (`missingPublicHashes` в [`snapshot-sources.ts`](../../src/server/hibiki/snapshot-sources.ts), память 45 с, Hibiki недоступен — без изменений) и убирает их из плана (`withoutMedia`): карточка остаётся без медиа. Интерактивный снимок их не убирает.
- **Состояние и обновление ссылок:** [`project-refs.ts`](../../src/server/hibiki/project-refs.ts) — `checkStudioHibikiRefs` (ok/replaced/missing/unavailable/disabled по редактируемому документу) и `updateStudioHibikiRefs` (заменённые → текущий источник той же роли — сохранённой `role`, иначе по использованию — через `rebindStudioDraft`, CAS `expectedVersion`). Успешная проверка или обновление пересчитывает устаревшую проверку: с `HIBIKI_UNAVAILABLE`/`HIBIKI_DISABLED` или с `HIBIKI_SOURCE_MISSING`/`REPLACED`, не совпадающими с ответом Hibiki. `validateStudioProject` (MCP `video_project_validate`, открытие студии) делает эту проверку перед ответом.
- **Задания и публикации:** заморозка сохранённой ревизии проверяет её файлы Hibiki (`assertSnapshotSources`): удалённый источник — `HIBIKI_SOURCE_MISSING` (422) с ключами привязок, Hibiki недоступен — `HIBIKI_UNAVAILABLE`; ни снимка, ни задания, ни публикации. Черновик, не готовый из-за Hibiki, разрешается заново, причина отдаётся кодом Hibiki. HTTP: `POST /api/studio/projects/:id/hibiki/refs[/update]`, поиск панели — `GET /api/studio/hibiki/search?q=&kind=&cursor=`.
- **Отметки использования в Hibiki:** [`uses.ts`](../../src/server/hibiki/uses.ts). После сохранения черновика, коммита, заморозки с черновиком, создания/копии, публикации и снятия (обычной и интерактивной) и удаления проекта `queueHibikiUses` в фоне шлёт `PUT …/projects/:id/uses` (черновик + голова + снимки публикаций; `published`, если есть публикация) или `DELETE`. Сбой не ломает сохранение: строка `HibikiUseSync {pending, attempts, lastError, sentHash}` досылается следующей синхронизацией и `hibiki_refs_check` (в фоне, через ту же очередь проекта; проверка ссылок досылку не ждёт). Проект, который никогда не ссылался на Hibiki, в Hibiki не ходит; неизменный набор повторно не шлётся (`sentHash`).

## Создание и дизайн (задача 35)

- Начинай с `video_design_guide({kind,subject,format})`: `kind` — `top`, `picker`
  или `tier-list`; `subject` — characters/anime/music. После состава и пожелания
  владельца агент выбирает палитру, пару шрифтов и движение. `video_project_create`
  принимает kind/subject/format/design, sourceId для топа из турнира и factory counts;
  обязательного styleId нет. На сайте `/studio/new` тот же порядок: тип →
  содержимое/формат → оформление. Топ из турнира может выбрать subject по составу.
- [`authoring.ts`](../../packages/video/src/authoring.ts) содержит
  `createVideoFromIntent`, `getVideoDesignGuide`, `getCompositionRecipes`.
  [`composition-presets.ts`](../../packages/video/src/composition-presets.ts)
  отдаёт 12 новых композиций: `composition.top.portrait.<format>`,
  `composition.top.music.<format>`, `composition.picker.<format>`,
  `composition.tier-list.<format>`, где format — wide/vertical/square.
  Галерея и обычное discovery предлагают эти композиции и личные оформления.
- Полный совместимый SDK registry сохраняет старые IDs/версии.
  `video_preset_get` читает их явно, raw document/edit/copy/restore поддерживаются.
  Обычный create по retired presetId даёт `PRESET_RETIRED` после receipt replay.
  Default `createVideoDocument` сохранён для старых callers/asobiba;
  новый авторинг использует `createVideoFromIntent`. Документ без
  `settings.composition` либо с null не получает новую геометрию.
- `design` задаёт accent/palette и существующие typography/motion/backdrop.
  В versioned `settings.composition` хранятся variant и палитра; геометрию
  создаёт [`composition-compiler.ts`](../../packages/video/src/composition-compiler.ts).
  Free layout конфликтует с ней (`COMPOSITION_GEOMETRY_CONFLICT`), плотность
  диагностируется адресно (`COMPOSITION_DENSITY_EXCEEDED`). Схема остаётся закрытой.
- Короткая форма content: participant subtitle/kind/tier; groups с label/cardIds,
  answerGroupIds; musicAssetId/backgroundAssetId на раунд. Явный null выключает
  музыку раунда, включая наследуемую, либо снимает назначение фона раунда.
  `kind:"tier-list"` при создании становится техническим board; content
  `{kind:"board",tiers:[{id,label,participantIds}]}` генерирует обычные placements.
  Merge/replace/null и stable IDs сохраняются; ownership/media kind проверяются
  до атомарной записи, включая участников вне показанных сцен.
- Guide предлагает Oswald/Manrope либо Cinzel/Cormorant Garamond и Noto fallback
  для JP. Это исходная рекомендация: пользовательские указания и фактический
  состав определяют оформление. Все страницы `video_storyboard`, длинные RU/JP
  имена через `video_text_inspect`, `video_review` и фактический deep/clip со звуком
  обязательны; после правок просмотр повторяется. `ready=true` не оценивает красоту.

Бюджеты в [`resource-limits.ts`](../../packages/video/src/resource-limits.ts):
2 000 000 authored values, 100 000 expanded nodes; остальные пределы сохранены:
node depth 32 (структурный guard 96), 2 000 scenes, 20 000 cues,
200 000 audio-policy windows и 7 200 с. Серверные JSON serialize и text-save
используют один предел 32 МиБ UTF-8 из
[`document-size.ts`](../../src/server/studio/document-size.ts), включая кириллицу
и surrogate pairs/escaping. Ошибка `RESOURCE_BUDGET_EXCEEDED` называет
resource/used/limit и path; серверный size error сохраняет `DOCUMENT_TOO_LARGE`.
`video_resource_estimate({document})` — pure read-only preflight: complete=false
при раннем отказе. Это консервативная оценка, authored audio.cues без неявной
музыки/playlist; фактические timeline/audio budgets проверяет compiler с manifest.
32 МиБ документа не повышают прежний потолок offline HTML 400 МиБ или память worker.

Техника и локальные доказательства реализации — [задача 35](../features/35-studio-design-quality/README.md).

## Интерактивные ролики для asobiba (задача 34)

Ядро SDK вынесено в npm-пакеты `packages/*`, которые asobiba подключает через `file:`:
- `@douga/video` ([`packages/video/src/`](../../packages/video/src/)) — документ, компилятор, интерактивный слой;
- `@douga/render` ([`packages/render/src/`](../../packages/render/src/)) — `StudioVideo` и [`hit-test.ts`](../../packages/render/src/hit-test.ts);
- `@douga/player` ([`packages/player/src/`](../../packages/player/src/)) — [`InteractivePlayer.tsx`](../../packages/player/src/InteractivePlayer.tsx) на серверных часах; ставит `data-frame` с показанным кадром;
- `@douga/node` ([`packages/node/src/`](../../packages/node/src/)) — измерение текста по файлам шрифтов с проверкой SHA-256.

Точка входа Remotion осталась в приложении: [`src/remotion-entry/`](../../src/remotion-entry/).

- **Интерактивный слой** документа ([`interactive-schema.ts`](../../packages/video/src/interactive-schema.ts), [`interactive.ts`](../../packages/video/src/interactive.ts)):
  моменты (`moments`, кадр ожидания по событию сцены), выборы (`choices`, нажимаемые карточки), данные партии
  `MatchData` (`players`, `participants` с votes/rank/pickedBy, `text`) и пример `sample`. `applyMatchData` подставляет
  данные; без слоя документ не меняется. В плане — `plan.interaction`, нарезка — `slicePlan`.
- **Публикация** ([`src/server/studio/interactive.ts`](../../src/server/studio/interactive.ts)): `publishInteractive` замораживает
  последнюю ревизию с интерактивным слоем (без слоя — `INTERACTIVE_LAYER_MISSING`) и запускает раскадровку
  кадров сцен (`stillJobId`). Статус `preparing` → `ready`. Снимок `douga-interactive-snapshot@1`
  ([`interactive-snapshot.ts`](../../packages/video/src/interactive-snapshot.ts)): документ, манифест с файлами
  `<sha256><ext>`, шрифты, сцены с кадрами, сегменты, `sample`; хэш — SHA-256 канонического JSON.
  Публичные маршруты по токену: `GET /api/interactive/<token>/manifest` (409 `SNAPSHOT_NOT_READY`, пока кадры не готовы)
  и `/api/interactive/<token>/files/<file>` — только файлы манифеста. `unpublishInteractive` снимает публикацию.
- **Копия проекта** `copyStudioProject` (HTTP `POST projects/:id/copy`, MCP `video_project_copy`): готовый линейный
  ролик превращается в игру на копии, исходник не меняется.
- **`matchData` в заданиях** ([`match-data.ts`](../../src/server/studio/match-data.ts)): storyboard, review, still, clip,
  audio и timeline принимают `matchData`, он сливается поверх `sample` и в документ не пишется. Ключ повторного
  задания учитывает `matchDataHash`. Финальный MP4 доступен всем зарегистрированным: `user` совместим с правами `admin`.
- **Рецепты** ([`interactive-recipes.ts`](../../packages/video/src/interactive-recipes.ts)): 15 рецептов
  `recipe.interactive.{quiz-question,quiz-media,quiz-reveal,vote-result,scoreboard}.{wide,vertical,square}`.
  Короткая форма `video_content_set` принимает часть `interactive` (слияние по id, `replace`, `null` удаляет).
- Привязка текста принимает `plural: [1, 2–4, 5+]` — окончание по числу (`2 голоса`, `5 голосов`); для нечисел остаётся `suffix`. Рецепты и пример видео-квиза пишут голоса и очки так.
- Модель `StudioInteractivePublication` (одна на проект, `token`, `snapshotId`, `revision`, `stillJobId`).
- Отклонения от плана: визуальных фикстур на интерактивные рецепты нет; поле момента в asobiba называется `start`.

## Рецепты, раскадровка и проверка (задача 32)

- Совместимый SDK-каталог сохраняет 54 прежних пресета и 33
  `recipe.<style>.<kind>.<format>`. Они относятся к прежнему authoring;
  текущий вход и 12 композиций описаны выше.
  [`recipes.ts`](../../packages/video/src/recipes.ts) и [`content.ts`](../../packages/video/src/content.ts)
  дают metadata/contentForm/examples и предметное заполнение без ручных nodes/bindings.
  `merge` обновляет именованные части, `replace` явно заменяет содержимое;
  ownership, media kind, CAS и atomic receipt проверяются сервером.
- [`storyboard.ts`](../../packages/video/src/storyboard.ts) выбирает устойчивые состояния
  сцен, события и сравнение по scene/state; default12/max24 плитки страницы.
  Coverage относится к текущей странице; custom heuristic и отсутствие устойчивого
  окна явно обозначены. Для всех сцен длинного ролика нужны остальные страницы.
- [`server/studio/storyboard.ts`](../../src/server/studio/storyboard.ts) читает
  row/view без reconcile/commit. Current draft оценивается сейчас; revision берёт
  закреплённые plan/assets/fonts из сохранённого ledger, даже после смены обложки.
  Invalid JSON не подменяется preview. Только TEXT_OVERFLOW допускает diagnostic PNG.
- Inspection jobs хранят frozen input в inputJson и копии в studio-jobs/<user>/<job>/inputs,
  без StudioSnapshot FK/новой ревизии. Worker проверяет hashes и обычный fenced lease.
  Повтор по origin+media/fonts+engine+options возвращает тот же active/done job.
- [`video-review.ts`](../../packages/video/src/video-review.ts) объясняет measured overflow/glyphs,
  ограниченные safe-area/readable-window риски и поддержанные authoring targets.
  Сервер пересчитывает кандидат на реальном measureText перед выдачей; ineffective/no-op
  и stale fixes отвергаются. Motion/audio/contrast не становятся passed по наличию плана.
- Review apply меняет только черновик, атомарно сохраняет before backup и ссылки на
  материалы (128/16MiB на проект, без вытеснения), выдаёт draftBackupId. Чтение backup
  требует owned project, exact key/hash. Удаление проекта очищает его backups.
- Применение `recipe.*` использует applyVideoRecipe: default preserve отличает
  наследуемый дизайн от author overrides по exact base preset version. Оба режима
  сохраняют сцены/порядок/IDs/nodes/media/geometry и тайминги; explicit replace
  сбрасывает только оформление. Try-on использует тот же helper и даёт тот же plan.
  Старые не-recipe пресеты без mode сохраняют прежнюю полную template replacement.
- `sourceJobId` продолжает страницы по полному frozen plan/media/fonts/engine
  исходного storyboard, даже если текущий draft/cover поменялся. `nextPageAction`
  сохраняет scope. Review и deep принимают тот же sourceJobId; адресный deep
  принимает sceneId/segmentId/frame и действительно охватывает выбранный момент.
- Сравнение возвращает bounded property changes, resolved/new/remaining issues
  и coverage; изменение пользовательского содержимого отмечается как ожидаемое.
- Deep review готовит до трёх representative clip окон начала/середины/конца,
  ≤15 секунд/720 long edge; decode/volumedetect не являются оценкой красоты.
- `/studio/recipes` — synthetic examples и до трёх read-only примерок на своих медиа;
  Apply отдельный. `/studio/<id>/storyboard` — кадры/страницы/проблемы/до-после/restore.
  Локальный dirty buffer другой вкладки не заменяется.
- [SDK-гид](../features/32-storyboard-reference/sdk-guide.md),
  [проверка](../features/32-storyboard-reference/verify.md).

## Моушен-кит

- [`motion-types.ts`](../../packages/video/src/motion-types.ts), [`motion-schema.ts`](../../packages/video/src/motion-schema.ts),
  [`motion-catalog.ts`](../../packages/video/src/motion-catalog.ts) и [`motion-compiler.ts`](../../packages/video/src/motion-compiler.ts)
  — закрытый каталог v1: 40 эффектов, 10 хореографий, 8 новых переходов,
  5 фонов и виджеты timer/versus/badge/progress. Короткий [SDK-гид](../features/30-motion-kit/sdk-guide.md).
- `settings.motion`: profile `smooth|snappy|bouncy|cinematic`, intensity
  `subtle|normal|bold`, общая `duration:Time`, каналы `enter/exit/loop/emphasis`,
  `stagger:{interval:Time,order:forward|reverse|center|rows}`, `choreography`.
  Узел переопределяет параметры через `motion`. Канал — имя либо
  `{name,duration?,delay?,intensity?,direction?,at?}`; `flip` нормализуется в `flip-y`.
- `at:Time` отсчитывается от node.from; `{event,offset?}` — от scene-local события.
  События scene.start/card.reveal/timer.start/answer.reveal и board.*; board event
  уточняется cardId/actionId/slotId. У card.reveal допустим cardId текущей сцены;
  остальные phase events selectors не принимают. Недоступное событие/карточка —
  диагностическая ошибка, fallback на начало первого reveal запрещён.
- Отсутствие наследует настройку, `null` выключает канал/хореографию/фон.
  Неявный global enter применяется к листьям. Собственный transform контейнера
  не копируется детям; container.motion.stagger задаёт локальный каскад их анимаций.
- IR сохраняет optional `node.motion[]` с scene-local from/duration/window;
  старые keyframes, исходные окна, аудио и число кадров не переписываются.
  Длительности вписываются в reveal/visible окно, включая короткие сцены.
  Порядок versus-impact: карточки → VS → timer; rank-reveal: номер → арт → текст.
- `settings.backdrop` выбирает art-blur/gradient-flow/light-orbs/particles/vignette.
  Источники current-card/round/asset; explicit asset обязателен для source asset.
  Переключение на round/current-card очищает унаследованный asset. В decision
  фон раунда либо нейтральная подложка, победитель — только после answer.
  Resolved медиа лежат в `scene.backdrop.layers[].media`; обходы медиа
  обязаны учитывать эти слои. У preset перенос назначений независим по settings-уровням.
- `settings.timer.variant`: digits/ring/segments/bar. Новые узлы versus
  (clean/neon/slash/impact), badge (rank/round/winner/label) и progress (scene/video).
  Explicit badge.text отключает auto-binding. Video progress получает общую длину
  после сборки v2 и scene-local from = -scene.from.
- Частицы ≤32, текстовые motion fragments ≤500 на сцену. Случайность по seed,
  без wall-clock/произвольного JS/CSS. Без новых настроек старый IR не меняется;
  проверка задачи 30 сравнивает полный JSON всех 54 пресетов × 5 FPS.

## Где код
- [`packages/video/src/`](../../packages/video/src/) (`@douga/video`) — домен SDK без I/O. Публичный вход — [`index.ts`](../../packages/video/src/index.ts) (authoring, types, schema, builders, compiler, layout, presets, patches, assets); сервер напрямую берёт ещё `resource-limits.ts` и `settings.ts`
  - [`schema.ts`](../../packages/video/src/schema.ts) / [`types.ts`](../../packages/video/src/types.ts) — строгие Zod-схемы (v1 и v2, неизвестные поля отвергаются), JSON Schema через `getVideoDocumentJsonSchema()`
  - [`builders.ts`](../../packages/video/src/builders.ts) — `createVideoDocument`, `scene`/`textNode`/`containerNode`/`time`/`frame`: строят тот же JSON
  - [`compiler.ts`](../../packages/video/src/compiler.ts) + `blocks.ts`/`nodes.ts`/`audio.ts` — `compileVideo(doc, manifest)` → `{plan, diagnostics, ready}`; план — чистый JSON без замыканий
  - [`layout.ts`](../../packages/video/src/layout.ts) — размеры форматов (`OUTPUT_DIMENSIONS`) и раскладки `grid`/`arc`/`free`
  - [`presets.ts`](../../packages/video/src/presets.ts) — совместимый registry прежних IDs и новых композиций, `extractVideoPreset`/`applyVideoPreset`
  - [`board-state.ts`](../../packages/video/src/board-state.ts) — чистые атомарные правила доски; [`board-compiler.ts`](../../packages/video/src/board-compiler.ts) — действия в обычный план; [`board-presets.ts`](../../packages/video/src/board-presets.ts) — 8 семейств и factory
  - [`patches.ts`](../../packages/video/src/patches.ts) — `patchVideoDocument`: атомарные `set`/`unset` по стабильным ID (document/segment/participant/round/card/group/scene/node)
  - [`resource-limits.ts`](../../packages/video/src/resource-limits.ts) — технические бюджеты (глубина, развёртка сцен/узлов/звука, ≤ 7200 с)
- [`packages/render/src/StudioVideo.tsx`](../../packages/render/src/StudioVideo.tsx) — единый рендерер плана (композиция `Studio` в [`Root.tsx`](../../src/remotion-entry/Root.tsx)) для Player, PNG, клипов и финального MP4; покадровая математика — [`studio-frame.ts`](../../packages/render/src/studio-frame.ts), градиент/тень → CSS — [`studio-paint.ts`](../../packages/render/src/studio-paint.ts)
- [`src/server/studio/`](../../src/server/studio/) — сервисы (вход `index.ts`, все `import "server-only"`):
  - [`projects.ts`](../../src/server/studio/projects.ts) — создание, черновик (replace/patch/preset), commit/restore, CAS
  - [`revisions.ts`](../../src/server/studio/revisions.ts) — история, `freezeStudioProject` → `StudioSnapshot`
  - [`sources.ts`](../../src/server/studio/sources.ts) — `reconcileSource`: синхронизация с рейтингом турнира
  - [`assets.ts`](../../src/server/studio/assets.ts), [`inspection.ts`](../../src/server/studio/inspection.ts) — разрешение привязок, хэши, явный осмотр медиа
  - [`jobs.ts`](../../src/server/studio/jobs.ts), [`worker.ts`](../../src/server/studio/worker.ts), [`engine.ts`](../../src/server/studio/engine.ts), [`render.ts`](../../src/server/studio/render.ts), [`imports.ts`](../../src/server/studio/imports.ts) — очередь, lease, бандл Remotion, рендер, импорт по ссылке
  - [`http.ts`](../../src/server/studio/http.ts) + [`http-origin.ts`](../../src/server/studio/http-origin.ts) — HTTP-адаптер, коды ошибок, проверка `Origin`
  - [`publication.ts`](../../src/server/studio/publication.ts) — одна публичная ссылка на проект
  - [`watch-public.ts`](../../src/server/studio/watch-public.ts) — план для гостя и раздача файлов снимка
  - [`export-html.ts`](../../src/server/studio/export-html.ts) + [`export-slice.ts`](../../src/server/studio/export-slice.ts) — один офлайн-`.html`
- [`scripts/studio-worker.ts`](../../scripts/studio-worker.ts) — исполнитель очереди (`npm run studio:worker`); [`scripts/studio-render-child.ts`](../../scripts/studio-render-child.ts) — дочерний процесс bundle/render/import
- UI: [`src/app/studio/`](../../src/app/studio/) — `/studio/new` (`new/`), `/studio/<id>` (`StudioWorkspace.tsx`, `editor-state.ts`); список SDK-проектов — [`/projects`](../../src/app/projects/page.tsx); SDK-кнопка в результатах турнира — `src/app/tournaments/[id]/ResultsPanel.tsx`
  - страница просмотра [`/watch/<token>`](../../src/app/watch/[token]/page.tsx) и плеер [`src/watch/WatchPlayer.tsx`](../../src/watch/WatchPlayer.tsx). Чистые функции плеера (главы, клавиши, автоскрытие, окно предзагрузки) лежат в [`packages/player/src/model.ts`](../../packages/player/src/model.ts), функции офлайн-файла — в [`src/watch/offline.ts`](../../src/watch/offline.ts). Шапку на `/watch` убирает [`src/middleware.ts`](../../src/middleware.ts)
- API: [`src/app/api/studio/`](../../src/app/api/studio/) — catch-all `[[...path]]/route.ts` → `studioHttp`
- MCP: [`src/mcp/studio-tools.ts`](../../src/mcp/studio-tools.ts) — `video_*`-инструменты поверх тех же сервисов, подробности в [mcp.md](mcp.md)
- [`scripts/verify-studio.mjs`](../../scripts/verify-studio.mjs) — повторяемая проверка через настоящий stdio MCP

## Данные
- Модели Prisma: `StudioProject`, `StudioRevision`, `StudioAssetReference`, `StudioSnapshot`, `StudioPublication`, `StudioExportCache`, `StudioPreset`, `StudioMutation`, `StudioAnalysis`, `StudioJob`, `StudioWorkerLease` ([schema](../../prisma/schema.prisma))
- Привязки медиа в документе (`bindings`): `pool` (Art пула), `track` (трек турнира, `media:"cover"` — его обложка), `builtin`; `StudioAssetReference` держит Art/Track/Tournament по scope `head`/`draft`/`revision:N`
- Диск (`storage/`): `studio/<userId>/<projectId>/versions/<uuid>` — подготовленные ассеты ревизии; `studio-jobs/<userId>/<jobId>` — результаты; `studio-engines/<sha256>` — бандлы Remotion; `studio-exports/<userId>/<projectId>/<key>.m4a|.mp4` — нарезки ffmpeg для `.html`, `key` считается от содержания окна

## Как устроено
- Форматы `wide`/`vertical`/`square` = 1920×1080 / 1080×1920 / 1080×1080. Встроенные пресеты — 30 FPS (схема допускает 24/25/30/50/60). Действуют технические бюджеты схемы.
- Документ v1: `source` (`manual`|`tournament`, participants, rounds с cards/groups/answer), `bindings`, `settings` + `formatSettings`, `scenes` (`block: custom|top|picker`, `repeat: participants|rounds`, узлы container/text/shape/image/video/card/timer/audio с анимациями) и `audio` (плейлист, cues с ролями primary/music/sfx/voice). Произвольный JS/TSX документ не исполняет: новый эффект = расширение схемы + компилятора + `StudioVideo`.
- Документ v2: корневой `scenes: []` и `segments[]` с id/kind/title/subtitle/poster/sourceSegmentId/participantIds/roundIds/scenes/settings/audio/enabled. В одном видео top, picker, board и custom. Общие settings/пресет наследуются, локальные overrides сохраняются. Патч target segment меняет один сегмент, set массива document.segments позволяет копировать (с новыми ID), переставлять и удалять.
- Примитивы v2: text bindings `segment.title/subtitle/number/count` (count — число мест), `participant.comment/album/score`; asset tokens `$participant.visual`, `$participant.audio`, `$segment.poster`; container `repeat:"participants"` + `selection:"segment"|"document"|"revealed"` + дочерний шаблон. `style.blur` = 0..200 px. `bestMomentSec` приоритетнее автоматического и ручного offset. Бюджеты развёртки суммируются по включённым сегментам и вложенным повторам.
- План остаётся IR schemaVersion1/compilerVersion1.0.0 и дополняется `segments:[{id,title,kind,from,to}]`; у сцен segmentId/segmentTitle. Timeline возвращает границы [from,to), watch/offline называют главы по сегментам. Старый v1 проходит прежний путь; проверка задачи27 подтвердила идентичные планы, lossless PNG и PCM.
- `StudioProject.version` — CAS-токен (`expectedVersion`), растёт при любой записи: черновик, синхронизация источника, commit. `revision` — номер сохранённой ревизии, растёт только при commit/restore/смене источника. Это разные числа.
- Черновик хранится текстом (`draftText`) даже при невалидном JSON. `previewJson` обновляется только готовым планом; происхождение превью — `previewRevision` (`null` = из черновика) и `previewVersion`; `previewStale` = превью не от текущей версии.
- Restore создаёт новую ревизию со старым содержимым. Идемпотентность — `idempotencyKey` в `StudioMutation`: ключ общий на аккаунт, тот же ключ с другим запросом → `IDEMPOTENCY_CONFLICT`.
- Каждое чтение проекта вызывает `reconcileSource`. Новый проект по турниру — v2: `source.segments` содержит готовые непустые сегменты в порядке турнира, участники — top-N каждого с локальными rank. ID участника = trackId; metadata (label/comment/album/score/bestMoment/cover) авторитетны из турнира, оформление сохраняется по ID. Новый готовый сегмент наследует общий пресет и встаёт после последнего исходного перед аутро. Авторский порядок, копии и удаление video-сегментов сохраняются. Временно неготовый source-сегмент остаётся в документе с enabled:false и восстанавливает оформление после готовности; `source.dormantSegments` хранит авторский enabled по video segment ID, а `source.suppressedSegmentIds` удерживает авторское удаление через этот цикл (в том числе удаление уже dormant части). V1 закрепляется за `source.segmentId`, не смешивает локальные рейтинги. При смене отпечатка head получает ревизию reason source.
- Задание: `startStudioJob` → `freezeStudioProject` (снимок: resolved document, manifest, файлы с SHA-256, план) + `engineId` → `StudioJob` в статусе `queued`. Воркер берёт единственный тяжёлый слот `StudioWorkerLease` (lease 30 с, heartbeat 5 с, ≤ 3 попытки) и форкает `studio-render-child.ts`. Виды: `still`/`clip`/`audio` (≤ 15 с, длинная сторона 720) и `render` (весь таймлайн).
- Пресеты (54 встроенных + личные `StudioPreset`) содержат только оформление и абстрактные слоты; схема отвергает участников и реальные медиа-привязки. Применение переносит медиа только по совместимой структуре, иначе `PRESET_INCOMPATIBLE`.

## Грабли
- `expectedVersion` ≠ `revision`. Устаревшая версия → `VERSION_CONFLICT` (HTTP 409); `revision` в задании выбирает сохранённый документ. Даже чтение может поднять `version` (синхронизация источника), поэтому перед записью перечитывайте.
- Ошибочный JSON сохраняется черновиком и молча к head не откатывается. Commit/freeze/финальное задание по невалидному черновику → `VALIDATION_FAILED`. Последнее корректное превью показывается с пометкой происхождения — не выдавайте его за текущее.
- Редактор (`acceptRemote` в `editor-state.ts`) при параллельной правке не трогает грязный буфер: держит локальный текст и его `baseVersion`, ставит `conflict`. Буфер заменяет только явная «Загрузить серверную версию».
- Задание фиксирует frozen inputs (снимок + `engineId`). Правка или новый рейтинг меняют проект, но не старые задания; новый MP4 — только новым заданием, автоматического перерендера нет. Снимок защищён FK `Restrict`, пока на него ссылаются задания.
- `CardStyle.gradient`/`shadow` структурные: отсутствие поля наследует, явный `null` сбрасывает наследованный эффект. Не подменяйте их произвольным CSS/URL (цвет проходит regex, URL запрещены).
- Осмотр `Art.kind=image` (`inspection.ts`) не делает input seek даже к нулю: крупный JPEG теряет единственный кадр, и ffmpeg отдаёт 0 байт.
- Финальный `render` требует `render:run`: право есть у всех зарегистрированных, включая старый `user`. Это проверяется при постановке и повторно в воркере. Превью доступны с `media:upload`. Лимиты ([`job-types.ts`](../../src/server/studio/job-types.ts) `studioJobLimits`): не больше 4 активных заданий на аккаунт; техническая ветка квоты 512 МиБ результатов (`JOB_QUOTA_EXCEEDED`) сохраняется для ролей без `render:run`, но у зарегистрированных `user`/`admin` этой квоты нет.
- HTML-плеер — второй выход той же сохранённой ревизии, не замена MP4. Публикация (`POST /api/studio/projects/<id>/publication`) зовёт `freezeStudioProject` с явным номером ревизии и не коммитит черновик. На проект одна `StudioPublication`: обновление меняет снимок и оставляет токен, снятие удаляет строку. Снимок, на который ссылается публикация, не удаляют `releaseUnclaimedSnapshot`, `deleteStudioJob` и `deleteStudioSnapshot` (`PUBLICATION_IN_USE`). Удаление проекта и аккаунта сначала снимает публикации.
- Транзакции публикации и снятия первой командой пишут строку `StudioProject` и так берут блокировку записи SQLite. Внутри одного процесса Prisma и так выполняет транзакции по очереди, а сайт, MCP и воркер — разные процессы. Снятие сверяет `expectedVersion`. Тело `publication` разбирается строго: пустое тело — без опций, кривое — `MALFORMED_JSON`.
- Гость открывает `/watch/<token>` без сессии. Клиенту уходят название (оно же заголовок вкладки, `generateMetadata`) и план, в котором `src` переписан на `/api/watch/<token>/media/<sha256><ext>`. Файл отдаёт `streamStudioFile`: Range, без чтения целиком, `ETag` с хэшем и `private, max-age=31536000, immutable`, потому что имя файла и есть хэш. Разобранный индекс снимка хранится в памяти по `snapshotId`, снимок после заморозки не меняется. Чужой hash и снятый токен — 404, страница говорит «Ролик снят с публикации».
- Middleware срабатывает на всех страницах, кроме `/api`, `_next/static`, `_next/image` и `favicon.ico`. Заголовок `x-douga-chrome: bare` ставится только на `/watch`, на остальных страницах присланный клиентом снимается.
- Плеер `/watch` и офлайн-файла плавный за счёт трёх мер. Сцены и звуковые реплики `StudioVideo` монтируются за 2 с до начала (`premountFor`, только в Player). Картинки на 30 с вперёд заранее декодирует `new Image().decode()`: уже декодированный адрес не включает `pauseWhenLoading` (`packages/render/src/image-ready.ts`). Звук, который ещё не начался, заранее скачивается `fetch` в HTTP-кэш, а `src` у `<audio>` не меняется. Remotion `prefetch` не годится: его поздняя подмена на blob перезагружает уже играющую реплику. Предпросмотр в студии и `/watch` берут `numberOfSharedAudioTags` из `sharedAudioTagCount`: смонтированные заранее реплики тоже занимают общий тег. Без этого каждое монтирование `<Img>` на миг ставит Player в буферизацию, а та ставит на паузу звук.
- «Скачать .html» работает и без ссылки: `GET .../export.html?estimate=1` готовит файлы и возвращает точный размер, сам `GET` стримит один файл с `Content-Length`. Окна плана считаются по ролям с запасом 0,5 с (`mediaSlices`):
  - картинка и источник, который используется от края до края, встраиваются из ревизии как есть;
  - звук реплики режется в AAC `.m4a`;
  - картинка видео-узла режется в H.264 `.mp4` без звука: `StudioVideo` не играет собственный звук узла;
  - постеры видео встраиваются отдельно.

  Ключ нарезки — проект, hash, роль, окно, fps и версия энкодера. Поэтому коммит без правок медиа берёт готовые файлы. Подготовка файлов одного проекта идёт по очереди, это гарантирует процесс сайта. Сначала удаляются нарезки, которые этой ревизии не нужны, поэтому старые не занимают квоту новых. Исключение — нарезки, которые ещё держит незаконченное скачивание или оценка. Пропавший файл режется заново. Окно не выходит за конец источника. Квоту 512 МиБ для ролей без `render:run` считают только нарезки (`EXPORT_QUOTA_EXCEEDED`); к зарегистрированным `user`/`admin` она не применяется. Проверка и вставка строки идут в одной транзакции с записью в `User`, поэтому два одновременных экспорта не проскакивают порог. ffmpeg убивается через 120 с (`EXPORT_SLICE_FAILED`). Сам `.html` на диске не хранится. Бандл плеера (esbuild) кэшируется по хэшу lock-файла и своих исходников. В файле Arimo 400/700 latin+cyrillic. Если транзакция публикации откатилась, квитанция `publish-freeze:` снимается вместе с невостребованным снимком, и тот же ключ идемпотентности можно повторить.
- Импорт по ссылке закрыт от SSRF тем же `assertPublicUrl`, что и пул ([media.md](media.md)). Схема `startStudioImportSchema` нормализует ссылку через `new URL(...).href`. yt-dlp получает ровно ту ссылку, которую проверил гард: Python `urlparse` читает `http://a.com\@127.0.0.1/` с хостом 127.0.0.1. `startStudioImport` отвечает `BLOCKED_HOST` на loopback или LAN (в MCP `{code: "BLOCKED_HOST"}`, задание не создаётся; HTTP-маршрута импорта нет), а нерезолвящийся хост ставит в очередь. `importStudioAttempt` проверяет адрес ещё раз прямо перед `probeUrl`. Там `BLOCKED_HOST` терминален: он есть в `terminalErrors` и падает с первой попытки. Сбой DNS — обычный `IMPORT_FAILED` с повторами. Дочерний процесс наследует `MEDIA_URL_ALLOW_PRIVATE` от worker.
- Удаление аккаунта (`deleteUser`, [roles.md](roles.md)) блокирует только активное задание: `queued`/`running` или с живой арендой. Это `JOB_IN_USE`, 409. Завершённые задания уходят вместе с аккаунтом, файлы `studio-jobs/<userId>` тоже, общие движки остаются.
- Тесты гоняются на той же `prisma/dev.db` (env в `vitest.config.ts`, `fileParallelism: false`) и делят тяжёлый слот. Общий `npm run studio:worker` перехватит задания интеграционных тестов — останавливайте его. Для одного задания: `npm run studio:worker -- --once --job JOB_ID`.
- Правка в `src/remotion-entry`, `packages/render/src`, `packages/video/src`, `src/lib` или `package-lock.json` меняет `engineId`: первое задание пересобирает бандл (таймаут 120 с) в `storage/studio-engines/`.
- `src/server/studio` не должен импортировать клиентский `remotion` (`server-boundary.test.ts`).
- HTTP-мутации отвергают чужой `Origin` (сверка с `x-forwarded-host`/`Host`); прокси обязан подставлять публичный origin.
- MCP отдаёт не больше 12 MiB за медиарезультат; больший файл скачивается на сайте: `/api/studio/jobs/<id>/result?download=1`. `MCP_ACTOR_EMAIL` должен совпадать с веб-аккаунтом.

## Как проверить
- Домен: `npx vitest run packages/video` (схема, компилятор, дуга, пресеты, бюджеты, градиент/тень)
- Рендерер/UI/сервис: `npx vitest run packages/render/src/studio-frame.test.ts packages/render/src/studio-player.test.ts src/app/studio src/server/studio`
- Интеграция: `npx vitest run src/integration/studio-` — реальная БД, рендер, yt-dlp в `studio-imports` (медленно). Общий worker на это время останавливайте.
- Обязательно после последних правок: `npm test` → `npm run build` → `npx tsc --noEmit`
- Живой сайт: `npm run dev` (сначала проверьте, что порт 3000 свободен) + `npm run studio:worker`. Путь: `/projects` → `/studio/new` → `/studio/<id>`: «Сохранить и проверить», «Показать превью», задания PNG/клип/аудио.
- MCP: `node scripts/verify-studio.mjs --actor you@example.com --project PROJECT_ID --kind clip --seconds 3 --output storage/studio-verification/<run>`. Нужны ровно один `--project`/`--document` и новый каталог. Код 0 — байты сверены; 1 — ошибка/отмена/таймаут; 2 — результат > 12 MiB, нужна аутентифицированная загрузка на сайте (это не подтверждение download).
- HTML-плеер: `/watch/<token>` и скачанный `.html` (открывать с выключенной сетью) прогоняйте в headless Chrome (`puppeteer-core`). Смотрите события `waiting` у `<audio>` во время просмотра, уход кадра от часов и кадры на паузе против MP4 того же номера (PSNR). Так сделана приёмка [задачи 25](../features/25-html-player-polish/verify.md).
- Приёмка: смотрите реальные кадры, декодированный звук и живой Player/сайт. Parity по типам, юнитам или метаданным не объявляйте.

## История
- [спека 20](../specs/20-ai-video-product.md) — продуктовые решения: внешний агент через MCP, автообновление по рейтингу, пресеты, очередь
- [спека 21](../specs/21-ai-video-technical-discussion.md) — развилки T01–T18: JSON + TS SDK, новый эффект добавляет разработчик
- [спека 22](../specs/22-ai-video-sdk-contract.md) — **актуальный контракт** SDK: функции, документ, план, патчи, пресеты
- [спека 23](../specs/23-ai-video-service-contract.md) — **актуальный контракт** сервиса: проекты, черновики, CAS, история, ассеты, пресеты
- [спека 24](../specs/24-ai-video-job-contract.md) — **актуальный контракт** очереди: задания, frozen snapshot, воркер, технические бюджеты
- [спека 25](../specs/25-ai-video-http-contract.md) — **актуальный контракт** сайта/HTTP: `/api/studio`, Origin, страницы
- [спека 26](../specs/26-sdk-visual-demos.md) — три демо, `CardStyle.gradient`/`shadow`, отказ от seek для JPEG
- Фаза 20: [план](../phases/phase-20-ai-video-sdk-plan.md), [решения](../phases/phase-20-implementation-decisions.md), [приёмка](../phases/phase-20-verification.md). Фаза 21: [план](../phases/phase-21-sdk-demos-plan.md), [приёмка](../phases/phase-21-verification.md) (978/978 на `07a01f8`)
- [задача 34](../features/34-interactive-video/README.md) — пакеты `@douga/*`, интерактивный слой, снимок для asobiba, копия проекта, `matchData`, HTTP MCP

## Задача 27

- [Техника сегментов](../features/27-segments/tech.md), [приёмка](../features/27-segments/verify.md).
- Тесты: `packages/video/src/segments.test.ts`, `src/integration/studio-segments.integration.test.ts`, `src/app/studio/new/new-project.test.ts`.
- В v2 `card.style.playSound:false` выключает и отдельный participant audio; прежняя семантика v1 сохраняется. При apply общего пресета создаваемые sound slots изолированы по сегментам, разные tick не смешиваются.
- Четыре рецепта `video_examples`: rank-reveal, segment-intro, participant-summary, staircase.
- Пул защищает cover/poster через FK и human 409 TOURNAMENT_ASSET_IN_USE; binding track cover замораживает файл как image.

## Турнир картинок (задача 33)

- Участник SDK получил `subtitle?`, `tier?`, `link?` и `kind?: "audio"|"video"|"image"` ([`types.ts`](../../packages/video/src/types.ts), [`schema.ts`](../../packages/video/src/schema.ts)); текстовые bindings `participant.subtitle` и `participant.tier` ([`nodes.ts`](../../packages/video/src/nodes.ts)).
- [`sources.ts`](../../src/server/studio/sources.ts): участник-картинка называется по имени (без «artist —»), аниме идёт в `subtitle`, ссылка Shikimori — в `link`, `tier` — название корзины, пока сегмент — тир-лист. Звуковой привязки `source:<id>` у картинки нет, только `source:<id>:cover`; `hasAudio` ложно.
- `listStudioSources` ([`queries.ts`](../../src/server/studio/queries.ts)) отдаёт `kinds` (виды участников) у источника и сегментов и `needsMusic` (все участники — картинки). Тогда агент добавляет `audio.playlist` с треком пула, иначе ролик немой. Громкость плейлиста по умолчанию 0,35.
- `video_examples` `top-images`: три участника-картинки с subtitle и link, музыка плейлистом, сцена reveal с карточкой, местом, именем и подписью.
- У прежнего `top.classic.wide` портрет режется под 16:9; это совместимый шаблон.
  Новое создание использует `composition.top.portrait.*` с отдельными арт/ранг/имя/subtitle.
  Старые документы автоматически не мигрируют; им остаётся прежнее
  `settings.card {orientation:"portrait", fit:"contain"}` либо осознанная примерка.
- Тесты: `packages/video/src/segments.test.ts` (binds), `src/integration/studio-images.integration.test.ts` (тир-лист → источник без звука, evaluate ready). Живой маршрут — [гид агента](../features/33-image-tournament/sdk-guide.md), приёмка — [verify.md](../features/33-image-tournament/verify.md).

## Типографика (задача 31)

- `packages/video/src/typography-{types,schema,catalog,compiler,layout,examples}.ts` —
  9 семейств (с Cinzel/Cormorant Garamond), 12 стилей, 6 тем, 8 ролей; строгие поля `settings.typography` и
  `node.typography`, плоские text/bind runs. [SDK-гид](../features/31-typography/sdk-guide.md).
- `compileVideo(doc, manifest, {measureText})` остаётся чистым; серверный
  `typography-fonts.ts` измеряет Fontkit по локальным pinned TTF. Без провайдера
  новые поля/runs дают TEXT_LAYOUT_REQUIRED; legacy без новых полей сохраняет IR.
- `textLayout` хранит итоговые строки/runs/геометрию/fontSize; `plan.fonts` —
  только нужные faces с SHA-256/bytes. JP fallback Noto; неизвестный glyph/face
  диагностируется. Политики shrink/fixed и error/ellipsis/clip, readable minima,
  графемы/японские переносы, балансирование и fitGroup; числа не разбиваются на строки.
- `applyTypographyTheme`/`applyTypographyStyle` immutable, scopes document/segment/scene/node;
  preserve сохраняет authored color/fontSize, replace сбрасывает текстовые overrides.
  Источник/ранги/таймлайн/медиа не меняются; личные пресеты сохраняют оформление runs.
- `public/fonts/typography-v1` содержит 13 pinned variable TTF + OFL,
  400/700 normal; italic Arimo/Rubik/Roboto Mono/Cormorant Garamond. Каталог не встраивает
  шрифты в клиентский JS. Полные JP-файлы могут заметно увеличить offline HTML.
- Снимок копирует selected font/OFL в `fontFiles`; public watch, engine и offline
  используют pinned ресурсы, байты входят в квоты/оценку HTML. Дедупликация по hash.
- `/studio/typography` — примерка текста/шрифтов/тем, рамки/формата/фона, сравнение,
  применение к своему черновику. В workspace грязный буфер блокирует применение;
  backend применяет тему через общий atomic CAS/receipt путь.
- `src/server/studio/typography.ts`: readonly inspect читает owned persisted row
  без reconcileSource. line/run details ограничены и продолжаются offsets. Diagnostic
  PNG без commit/revision/job допускает только готовность либо TEXT_OVERFLOW,
  использует общий heavy lease, bounded child и временные файлы с cleanup.
- Проверка: `packages/video/src/typography.test.ts`, `src/server/studio/typography*.test.ts`,
  `src/integration/typography-*.integration.test.ts`, `src/mcp/typography-tools.test.ts`,
  `packages/render/src/typography*.test.ts`; реальная приёмка — verify.md задачи 31.

Режим Kaname ограничивает число проектов и активных ссылок внутри записывающей транзакции. Веб и MCP используют общие сервисы. Воркер проверяет владельца задания до исполнения, во время heartbeat и перед сохранением результата. В лёгком режиме метаданные читаются из заголовков оригинала, интерактивная ссылка обходится без раскадровки. HTML скачивается с готовым бандлом плеера; операция, требующая ffmpeg-нарезки, отклоняется. MP4, клипы, диагностические кадры и анализ звука остаются у владельца.
