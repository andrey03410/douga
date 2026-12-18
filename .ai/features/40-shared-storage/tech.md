# Технические решения

## Исходная система

- `src/server/kaname-usage.ts`: `assertStorage` сравнивает `storedBytes` + резервы `Art` с `limits.storageBytes`.
- `src/server/studio/imports.ts`: `importBudget` смотрел только на `quotasFor(role).maxPoolBytes`. Для ролей Kaname это `null`, поэтому импорт ограничивался только техническим `maxOutputBytes`.
- `src/app/account/KanameUsage.tsx`: строка «Хранилище · N из лимита байт».
- `src/app/api/arts/route.ts`: для ролей без локальной квоты текст `POOL_QUOTA` был пустым.

## Решения

### T01. Проверка
- **Решение:** проверка остаётся в Douga. Kaname отдаёт `limits.storageBytes` = общий лимит − занятое на других площадках.
- Новый `storageRemaining(userId, db)` возвращает лимит минус живой `storedBytes` и резервы или `null`, если лимита нет.
- `assertStorage` использует эту функцию, условие не меняется.
- `importBudget` берёт минимум из локального и общего остатка.

### T02. Контракт
- `grantSchema` принимает необязательный блок `storage { poolBytes, usedBytes, byService, unreported }`. Douga продолжает работать и со старым Kaname.

### T03. Тексты
- `SHARED_STORAGE_FULL` в `src/server/kaname.ts` используется в загрузке в пул, импорте по ссылке, импорте Shikimori, скачивании и в `ERROR_TEXT` студии.

## Затронутые зоны

- [`.ai/map/roles.md`](../../map/roles.md) — режим Kaname, квота
