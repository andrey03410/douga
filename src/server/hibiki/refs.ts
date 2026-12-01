import "server-only";
import { spawn } from "node:child_process";
import ffmpegPath from "ffmpeg-static";
import { collectVideoAssetUses, videoDocumentSchema, type AssetBinding, type Diagnostic, type ResolvedAsset } from "@douga/video";
import { StudioError } from "@/server/studio/errors";
import type { StudioFile, StudioManifestMode } from "@/server/studio/types";
import { hibikiEnabled } from "./config";
import { hibikiClient, hibikiItems, hibikiSubject } from "./client";
import { hibikiProxyUrl, remotePath } from "./files";
import type { ConsumerFile, ConsumerItem, HibikiUse, RefState } from "./schemas";
import { signedFileUrl } from "./sign";

export type HibikiBinding = Extract<AssetBinding, { kind: "hibiki" }>;
export type HibikiRole = "sound" | "visual";
export type ContentChannel = "visual" | "audio" | "music" | "background";

const REF = /^hibiki:([^:]+)(?::(visual|sound))?$/;

/** `hibiki:<itemId>[:visual|:sound]` as accepted by the short form, or null for any other id. */
export function parseHibikiRef(value: string): { itemId: string; role?: HibikiRole } | null {
  const m = REF.exec(value);
  return m ? { itemId: m[1], ...(m[2] ? { role: m[2] as HibikiRole } : {}) } : null;
}

export const isHibikiBinding = (binding: unknown): binding is HibikiBinding =>
  !!binding && typeof binding === "object" && (binding as { kind?: unknown }).kind === "hibiki";

export const hibikiUse = (binding: HibikiBinding): HibikiUse => ({
  itemId: binding.itemId,
  fileId: binding.fileId,
  ...(binding.trackId ? { visualTrackId: binding.trackId } : {}),
});

/** Well-formed hibiki bindings of any document-like value, before schema validation. */
export function collectHibikiBindings(value: unknown): [string, HibikiBinding][] {
  const bindings = (value as { bindings?: unknown } | null)?.bindings;
  if (!bindings || typeof bindings !== "object") return [];
  return Object.entries(bindings as Record<string, unknown>).filter(
    (entry): entry is [string, HibikiBinding] => {
      const b = entry[1] as Partial<HibikiBinding> | null;
      return isHibikiBinding(b) && typeof b.itemId === "string" && typeof b.fileId === "string" && typeof b.hash === "string";
    },
  );
}

/**
 * Hibiki bindings the document actually uses (directly or via participant/segment media).
 * Declared but unused bindings neither keep use marks nor show up or fail checks.
 * A document that does not pass the schema keeps all of them (nothing is dropped by mistake).
 */
export function usedHibikiBindings(value: unknown): [string, HibikiBinding][] {
  const all = collectHibikiBindings(value);
  if (!all.length) return all;
  const parsed = videoDocumentSchema.safeParse(value);
  if (!parsed.success) return all;
  const uses = collectVideoAssetUses(parsed.data);
  return all.filter(([key]) => uses.has(key));
}

const fileBinding = (item: ConsumerItem, file: ConsumerFile, role: "sound" | "video"): HibikiBinding => ({
  kind: "hibiki",
  itemId: item.id,
  fileId: file.fileId,
  hash: file.hash,
  role,
});

/** The visual track, else the main file of a video record. */
function visualBinding(item: ConsumerItem): HibikiBinding | null {
  if (item.visual)
    return {
      kind: "hibiki",
      itemId: item.id,
      fileId: item.visual.fileId,
      ...(item.visual.streamIndex !== null ? { stream: item.visual.streamIndex } : {}),
      trackId: item.visual.trackId,
      hash: item.visual.hash,
      role: "video",
    };
  if (item.preferred?.kind === "video") return fileBinding(item, item.preferred, "video");
  return null;
}

function contentFailure(code: string, path: string, message: string): never {
  throw new StudioError("VALIDATION_FAILED", [{ severity: "error", code, path, message }]);
}

/** Role-aware choice of the pinned file for a record (tech T02). */
export function bindingForItem(item: ConsumerItem, role: HibikiRole, path = "hibiki"): HibikiBinding {
  if (!item.preferred)
    contentFailure("HIBIKI_SOURCE_MISSING", path, `У записи Hibiki «${item.title}» нет собственного файла.`);
  if (role === "sound") {
    if (item.preferred.hasAudio === false)
      contentFailure("ASSET_KIND_MISMATCH", path, `В основном файле записи Hibiki «${item.title}» нет звука.`);
    return fileBinding(item, item.preferred, "sound");
  }
  const visual = visualBinding(item);
  if (!visual) contentFailure("HIBIKI_NO_VIDEO", path, `У записи Hibiki «${item.title}» нет видео и видеоряда.`);
  return visual;
}

/**
 * Resolves `hibiki:` ids of short-form content into pinned bindings with one Hibiki call.
 * Returns undefined for ordinary pool ids.
 */
export async function hibikiContentResolver(
  userId: string,
  assignments: { id: string; channel: ContentChannel; path: string }[],
): Promise<((assetId: string, channel: ContentChannel) => HibikiBinding | undefined) & { titles: Map<string, string> }> {
  const wanted = assignments.flatMap((a) => {
    const ref = parseHibikiRef(a.id);
    return ref ? [{ ...a, ref }] : [];
  });
  const resolved = new Map<string, HibikiBinding>();
  const titles = new Map<string, string>();
  if (wanted.length) {
    if (!hibikiEnabled())
      contentFailure("HIBIKI_DISABLED", wanted[0].path, "Интеграция с Hibiki не настроена в этой установке Douga.");
    const subject = await hibikiSubject(userId);
    const { items } = await hibikiItems(subject, wanted.map((w) => w.ref.itemId));
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const w of wanted) {
      const item = byId.get(w.ref.itemId);
      if (!item) contentFailure("HIBIKI_SOURCE_MISSING", w.path, `Запись Hibiki ${w.ref.itemId} не найдена.`);
      const audioChannel = w.channel === "audio" || w.channel === "music";
      const role = w.ref.role ?? (audioChannel ? "sound" : "visual");
      if (audioChannel && role === "visual")
        contentFailure("ASSET_KIND_MISMATCH", w.path, "Видеоряд без звука нельзя назначить звуком.");
      if (!audioChannel && role === "sound" && item.preferred?.kind !== "video")
        contentFailure("ASSET_KIND_MISMATCH", w.path, `Запись Hibiki «${item.title}» — аудио, а не видео.`);
      // `hibiki:<id>:sound` in a visual field: the main video file, used as video.
      const binding = !audioChannel && role === "sound"
        ? fileBinding(item, item.preferred!, "video")
        : bindingForItem(item, role, w.path);
      resolved.set(`${w.id}\n${w.channel}`, binding);
      titles.set(w.id, item.title);
    }
  }
  return Object.assign(
    (assetId: string, channel: ContentChannel) => resolved.get(`${assetId}\n${channel}`),
    { titles },
  );
}

interface Pinned {
  kind: "audio" | "video";
  hash: string;
  mime: string;
  bytes: number;
  durationSec?: number;
  hasAudio?: boolean;
  width?: number;
  height?: number;
}

/** Metadata of the pinned file from Hibiki's answer; null when Hibiki no longer lists it. */
function pinnedFromItem(binding: HibikiBinding, item: ConsumerItem | null): Pinned | null {
  if (!item) return null;
  const file = item.files.find((f) => f.fileId === binding.fileId) ??
    (item.preferred?.fileId === binding.fileId ? item.preferred : undefined);
  if (binding.trackId) {
    const visual = item.visual;
    if (!visual || visual.trackId !== binding.trackId || visual.fileId !== binding.fileId ||
      (visual.streamIndex ?? undefined) !== binding.stream) return null;
    return {
      kind: "video", hash: visual.hash, mime: "video/mp4", bytes: file?.bytes ?? 0,
      durationSec: visual.duration, hasAudio: false,
      ...(visual.width && visual.height ? { width: visual.width, height: visual.height } : {}),
    };
  }
  if (!file) return null;
  const stream = binding.stream !== undefined;
  return {
    kind: stream ? "video" : file.kind,
    hash: file.hash,
    mime: stream ? "video/mp4" : file.mime,
    bytes: file.bytes,
    ...(file.duration ? { durationSec: file.duration } : {}),
    ...(stream ? { hasAudio: false } : file.hasAudio !== null ? { hasAudio: file.hasAudio } : file.kind === "audio" ? { hasAudio: true } : {}),
    ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
  };
}

/** Test seam: hard limit for one probe (HEAD + one ffmpeg read). */
export const hibikiProbeOptions = { timeoutMs: 15_000 };
const PROBE_CACHE_LIMIT = 500;
/** fileId/stream/hash → metadata: the bytes behind a pinned hash never change. */
const probes = new Map<string, Pinned>();

/** One ffmpeg read of the input header, killed at the deadline. */
function ffmpegHeader(url: string, deadline: number) {
  return new Promise<string>((resolve, reject) => {
    const proc = spawn(ffmpegPath as unknown as string, ["-hide_banner", "-i", url], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    const timer = setTimeout(() => proc.kill("SIGKILL"), Math.max(1, deadline - Date.now()));
    proc.stderr.on("data", (d) => {
      err = (err + d.toString()).slice(-64_000);
    });
    proc.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    proc.on("close", (_code, signal) => {
      clearTimeout(timer);
      if (signal === "SIGKILL") reject(new StudioError("HIBIKI_UNAVAILABLE"));
      else resolve(err);
    });
  });
}

/** Last resort for a file Hibiki keeps but no longer describes (e.g. a replaced visual track). */
async function probePinned(url: string, binding: HibikiBinding): Promise<Pinned> {
  const key = `${binding.fileId}/${binding.stream ?? ""}/${binding.hash}`;
  const cached = probes.get(key);
  if (cached) {
    probes.delete(key);
    probes.set(key, cached);
    return cached;
  }
  const deadline = Date.now() + hibikiProbeOptions.timeoutMs;
  const head = await fetch(url, {
    method: "HEAD", cache: "no-store", redirect: "error",
    headers: { "accept-encoding": "identity" },
    signal: AbortSignal.timeout(hibikiProbeOptions.timeoutMs),
  }).catch(() => null);
  if (!head?.ok) throw new StudioError(head && [404, 410].includes(head.status) ? "HIBIKI_SOURCE_MISSING" : "HIBIKI_UNAVAILABLE");
  const etag = head.headers.get("etag")?.replace(/^W\//, "").replace(/"/g, "") ?? "";
  const text = await ffmpegHeader(url, deadline);
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  const durationSec = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
  const streams = text.split("\n").filter((l) => /Stream #\d+/.test(l));
  const hasAudio = streams.some((l) => /:\s*Audio:/.test(l));
  const videoLine = streams.find((l) => /:\s*Video:/.test(l) && !l.includes("attached pic"));
  if (!streams.length) throw new StudioError("HIBIKI_UNAVAILABLE");
  const size = videoLine && /(?:,|\s)(\d{1,6})x(\d{1,6})(?:[\s,[])/.exec(videoLine);
  const stream = binding.stream !== undefined || !!binding.trackId;
  const pinned: Pinned = {
    kind: stream || videoLine ? "video" : "audio",
    hash: etag,
    mime: head.headers.get("content-type") ?? "application/octet-stream",
    bytes: Number(head.headers.get("content-length") ?? 0),
    ...(durationSec ? { durationSec } : {}),
    hasAudio: stream ? false : hasAudio,
    ...(size ? { width: Number(size[1]), height: Number(size[2]) } : {}),
  };
  if (etag === binding.hash) {
    probes.set(key, pinned);
    if (probes.size > PROBE_CACHE_LIMIT) probes.delete(probes.keys().next().value!);
  }
  return pinned;
}

const seconds = (value: number | null | undefined) => {
  if (!value) return "—";
  const s = Math.round(value);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Current main source (or visual track) of the record, for the "replaced" message. */
function currentDuration(binding: HibikiBinding, item: ConsumerItem | null) {
  return binding.trackId ? item?.visual?.duration : item?.preferred?.duration;
}

export interface HibikiResolution {
  manifest: Record<string, ResolvedAsset>;
  files: Record<string, StudioFile>;
  diagnostics: Diagnostic[];
  subject?: string;
}

/**
 * Hibiki branch of resolveAssets: one `refs/check`, metadata from Hibiki, no copy, no probe
 * unless Hibiki no longer describes the pinned file. Replaced sources keep playing the pinned file.
 */
export async function resolveHibikiAssets(
  userId: string,
  entries: [string, HibikiBinding][],
  mode: StudioManifestMode,
): Promise<HibikiResolution> {
  const result: HibikiResolution = { manifest: {}, files: {}, diagnostics: [] };
  if (!entries.length) return result;
  const fail = (key: string, code: string, message: string, severity: Diagnostic["severity"] = "error") =>
    result.diagnostics.push({ severity, code, message, path: `bindings.${key}` });
  if (!hibikiEnabled()) {
    for (const [key] of entries) fail(key, "HIBIKI_DISABLED", "Интеграция с Hibiki не настроена в этой установке Douga.");
    return result;
  }
  let states: RefState[];
  try {
    result.subject = await hibikiSubject(userId);
    states = await hibikiClient(result.subject).checkRefs(entries.map(([, b]) => hibikiUse(b)));
  } catch (error) {
    const reason = error instanceof StudioError && error.code === "FORBIDDEN" ? "нет доступа к Hibiki у этого участника" : "Hibiki не отвечает";
    for (const [key] of entries) fail(key, "HIBIKI_UNAVAILABLE", `Нет доступа к Hibiki (${reason}).`);
    return result;
  }
  for (const [index, [key, binding]] of entries.entries()) {
    const state = states[index];
    if (state.status === "missing") {
      fail(key, "HIBIKI_SOURCE_MISSING", `Источник «${key}» удалён в Hibiki${state.item ? `: «${state.item.title}»` : ""}. Замените или уберите медиа.`);
      continue;
    }
    const url = signedFileUrl(result.subject!, binding.fileId, binding.stream);
    let pinned = pinnedFromItem(binding, state.item);
    if (!pinned) {
      try {
        pinned = await probePinned(url, binding);
      } catch (error) {
        const code = error instanceof StudioError ? error.code : "HIBIKI_UNAVAILABLE";
        fail(key, code, code === "HIBIKI_SOURCE_MISSING" ? `Источник «${key}» удалён в Hibiki.` : `Нет доступа к файлу Hibiki «${key}».`);
        continue;
      }
    }
    if (pinned.hash !== binding.hash) {
      fail(key, "ASSET_HASH_MISMATCH", `Файл Hibiki для «${key}» изменился: закреплённые байты больше не совпадают. Выберите источник заново.`);
      continue;
    }
    if (state.status === "replaced")
      fail(
        key,
        "HIBIKI_SOURCE_REPLACED",
        `В Hibiki выбран новый источник${state.item ? ` «${state.item.title}»` : ""}: ${seconds(currentDuration(binding, state.item))} вместо ${seconds(pinned.durationSec)}. Играет прежний файл, пока ссылку не обновят.`,
        "warning",
      );
    result.manifest[key] = {
      id: binding.itemId,
      kind: pinned.kind,
      src: mode === "file" ? url : hibikiProxyUrl(binding.fileId, binding.stream),
      hash: binding.hash,
      ...(pinned.durationSec ? { durationSec: pinned.durationSec } : {}),
      ...(pinned.hasAudio !== undefined ? { hasAudio: pinned.hasAudio } : {}),
      ...(pinned.width && pinned.height ? { width: pinned.width, height: pinned.height } : {}),
    };
    result.files[key] = {
      path: remotePath(binding.fileId, binding.stream),
      hash: binding.hash,
      bytes: pinned.bytes,
      remote: {
        provider: "hibiki",
        itemId: binding.itemId,
        fileId: binding.fileId,
        ...(binding.stream !== undefined ? { stream: binding.stream } : {}),
        mime: pinned.mime,
      },
    };
  }
  return result;
}
