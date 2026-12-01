"use client";
import React, { useState } from "react";
import type { HibikiPanelItem } from "@/server/hibiki/panel";
import type { HibikiRefView } from "@/server/hibiki/project-refs";
import { studioRequest } from "./StudioWorkspace";

type SearchPage = { items: HibikiPanelItem[]; nextCursor: string | null; hibikiUrl: string | null };
type RefsAnswer = { version: number; refs: HibikiRefView[] };

const STATUS: Record<HibikiRefView["status"], string> = {
  ok: "в порядке",
  replaced: "в Hibiki новый источник",
  missing: "удалено в Hibiki",
  unavailable: "нет доступа к Hibiki",
  disabled: "Hibiki не подключена",
};

export const formatSeconds = (value: number | null | undefined) => {
  if (!value) return "—";
  const s = Math.round(value);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** The «Hibiki» tab of the studio Media panel: search, preview, copy binding, project links. */
export function HibikiMediaPanel({
  projectId,
  busy,
  locked,
  run,
  onNotice,
  onProjectChanged,
}: {
  projectId: string;
  busy: boolean;
  /** Unsaved or conflicting editor text: links are not rewritten under it. */
  locked: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
  onNotice: (text: string) => void;
  onProjectChanged: () => void;
}) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [page, setPage] = useState<SearchPage | null>(null);
  const [preview, setPreview] = useState<{ id: string; src: string; video: boolean } | null>(null);
  const [refs, setRefs] = useState<RefsAnswer | null>(null);

  async function search(cursor?: string) {
    const params = new URLSearchParams({ q: query, ...(kind ? { kind } : {}), ...(cursor ? { cursor } : {}) });
    const next = await studioRequest<SearchPage>(`hibiki/search?${params}`);
    setPage((old) => (cursor && old ? { ...next, items: [...old.items, ...next.items] } : next));
  }
  async function copy(binding: unknown, what: string) {
    await navigator.clipboard.writeText(JSON.stringify(binding, null, 2));
    onNotice(`Привязка Hibiki (${what}) скопирована. Вставьте её в bindings JSON-документа. Файл не копируется в Douga.`);
  }
  async function checkRefs() {
    setRefs(await studioRequest<RefsAnswer>(`projects/${projectId}/hibiki/refs`, "POST", {}));
  }
  async function update(keys?: string[]) {
    const result = await studioRequest<{ updated: unknown[]; skipped: { key: string; reason: string }[] }>(
      `projects/${projectId}/hibiki/refs/update`,
      "POST",
      { expectedVersion: refs?.version, ...(keys ? { keys } : {}), idempotencyKey: crypto.randomUUID() },
    );
    onNotice(
      result.updated.length
        ? `Обновлено ссылок: ${result.updated.length}. Отрезок звучания подберётся заново.`
        : "Обновлять нечего.",
    );
    onProjectChanged();
    await checkRefs();
  }
  const replaced = refs?.refs.filter((r) => r.status === "replaced" && r.next) ?? [];

  return (
    <div className="hibiki-panel">
      <label htmlFor="hibiki-search">Поиск в Hibiki</label>
      <div className="hibiki-search">
        <input
          id="hibiki-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void run(() => search());
          }}
        />
        <select aria-label="Тип записи" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Все</option>
          <option value="audio">Аудио</option>
          <option value="video">Видео</option>
        </select>
        <button className="btn secondary" disabled={busy} onClick={() => void run(() => search())}>
          Найти в Hibiki
        </button>
      </div>
      {page?.hibikiUrl ? (
        <a href={page.hibikiUrl} target="_blank" rel="noreferrer">
          Открыть медиатеку Hibiki →
        </a>
      ) : null}
      {page ? (
        <ul className="studio-list hibiki-results">
          {page.items.length === 0 ? <li className="muted">Ничего не найдено.</li> : null}
          {page.items.map((item) => (
            <li key={item.id} className="hibiki-item">
              <div className="hibiki-row">
                {item.artworkUrl ? (
                  <img
                    className="hibiki-art"
                    src={item.artworkUrl}
                    alt=""
                    loading="lazy"
                    // Hibiki answers 404 artwork_not_found when the file has no cover.
                    onError={(e) => {
                      e.currentTarget.style.visibility = "hidden";
                    }}
                  />
                ) : (
                  <span className="hibiki-art" aria-hidden="true" />
                )}
                <div className="hibiki-meta">
                  <b>{item.title}</b>
                  <small>
                    {item.kind === "video" ? "видео" : "аудио"} · {formatSeconds(item.durationSec)}
                    {item.hasVisual ? " · видеоряд" : ""}
                    {item.voices.length ? ` · ${item.voices.map((v) => (v === "female" ? "жен." : "муж.")).join(", ")}` : ""}
                  </small>
                  {item.sourcePath.length ? <small>{item.sourcePath.join(" › ")}</small> : null}
                </div>
              </div>
              <div className="studio-toolbar">
                {item.previewUrl ? (
                  <button
                    className="btn ghost"
                    aria-pressed={preview?.id === item.id && !preview.video}
                    onClick={() =>
                      setPreview(preview?.id === item.id && !preview.video ? null : { id: item.id, src: item.previewUrl!, video: item.kind === "video" })
                    }
                  >
                    {item.kind === "video" ? "Смотреть" : "Слушать"}
                  </button>
                ) : null}
                {item.visualPreviewUrl && item.hasVisual ? (
                  <button
                    className="btn ghost"
                    aria-pressed={preview?.id === item.id && preview.video}
                    onClick={() =>
                      setPreview(preview?.id === item.id && preview.video ? null : { id: item.id, src: item.visualPreviewUrl!, video: true })
                    }
                  >
                    Видеоряд
                  </button>
                ) : null}
                {item.bindings.sound ? (
                  <button className="btn ghost" onClick={() => void run(() => copy(item.bindings.sound, "звук"))}>
                    Копировать привязку · звук
                  </button>
                ) : null}
                {item.bindings.visual ? (
                  <button className="btn ghost" onClick={() => void run(() => copy(item.bindings.visual, "видео"))}>
                    Копировать привязку · видео
                  </button>
                ) : null}
              </div>
              {preview?.id === item.id ? (
                preview.video ? (
                  <video className="hibiki-preview" controls autoPlay preload="metadata" src={preview.src} />
                ) : (
                  <audio className="hibiki-preview" controls autoPlay preload="metadata" src={preview.src} />
                )
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {page?.nextCursor ? (
        <button className="btn ghost" disabled={busy} onClick={() => void run(() => search(page.nextCursor!))}>
          Ещё из Hibiki
        </button>
      ) : null}
      <h3>Ссылки Hibiki в проекте</h3>
      <p className="muted">
        Douga хранит ссылку на запись и конкретный файл. Если в Hibiki выбран другой источник, видео играет прежний файл, пока ссылку не обновят.
      </p>
      <div className="studio-toolbar">
        <button className="btn secondary" disabled={busy} onClick={() => void run(checkRefs)}>
          Проверить ссылки
        </button>
        {replaced.length > 1 ? (
          <button className="btn ghost" disabled={busy || locked} onClick={() => void run(() => update())}>
            Обновить все ({replaced.length})
          </button>
        ) : null}
      </div>
      {refs ? (
        refs.refs.length ? (
          <ul className="studio-list">
            {refs.refs.map((ref) => (
              <li key={ref.key} className="hibiki-ref">
                <div className="hibiki-meta">
                  <b>{ref.title ?? ref.itemId}</b>
                  <small>
                    <code>{ref.key}</code>
                  </small>
                  <span className={`hibiki-status hibiki-status-${ref.status}`}>
                    {STATUS[ref.status]}
                    {ref.status === "replaced"
                      ? `: ${formatSeconds(ref.currentDurationSec)} вместо ${formatSeconds(ref.pinnedDurationSec)}`
                      : ""}
                  </span>
                </div>
                {ref.status === "replaced" && ref.next ? (
                  <button className="btn ghost" disabled={busy || locked} onClick={() => void run(() => update([ref.key]))}>
                    Обновить
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">В проекте нет ссылок на Hibiki.</p>
        )
      ) : null}
      {locked && replaced.length ? <p className="muted">Сохраните или отмените правки в редакторе, чтобы обновить ссылки.</p> : null}
    </div>
  );
}
