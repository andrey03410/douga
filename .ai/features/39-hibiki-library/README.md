---
id: 39
title: Медиатека Hibiki как источник медиа
track: product
stage: merged
branch: feat/39-hibiki-library
pr: https://github.com/andrey03410/douga/pull/23
started: 2026-12-01
merged: 2026-12-01
---

# 39. Медиатека Hibiki как источник медиа

Студия Douga использует записи из медиатеки Hibiki того же участника по ссылке,
без копирования: превью, анализ, рендер, страницы просмотра и экспорт читают файл
из Hibiki. Собственный пул Douga остаётся. Парная задача —
[Hibiki 31](https://github.com/andrey03410/hibiki/tree/codex/31-service-library-access/.ai/features/31-service-library-access).

**Автономный режим** по разрешению владельца 01.12.2026, вплоть до деплоя
(дословно — в [brief.md](brief.md#режим)).

## Стадии

- [x] Бриф — [brief.md](brief.md)
- [x] Продукт — [product.md](product.md)
- [x] Техника — [tech.md](tech.md)
- [x] План — [plan.md](plan.md)
- [x] Реализация и QG — [verify.md](verify.md)
- [x] Проверка владельцем — автономный режим, без гейта
- [x] Влито

## Хвосты

- `video_asset_inspect` (`inspection.ts`) — только пул; осмотр записи Hibiki агент делает через `hibiki_items`.
- Удаление аккаунта Douga не снимает отметки использования в Hibiki.
- Интерактивная публикация с файлами Hibiki без отдельного интеграционного теста.
