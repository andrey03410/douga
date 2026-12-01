import "server-only";
import type { StudioFile, StudioRemoteFile } from "@/server/studio/types";
import { signedFileUrl } from "./sign";

export type RemoteStudioFile = StudioFile & { remote: StudioRemoteFile };

export const isRemoteFile = (file: Pick<StudioFile, "remote"> | undefined | null): file is RemoteStudioFile =>
  !!file?.remote;

/** Ledger label of a remote file: never a storage path (no such directory exists). */
export const remotePath = (fileId: string, stream?: number) =>
  `hibiki/${fileId}${stream === undefined ? "" : `/${stream}`}`;

/** Same-origin URL for the signed-in owner (studio preview, frozen manifests). */
export const hibikiProxyUrl = (fileId: string, stream?: number) =>
  `/api/hibiki/files/${encodeURIComponent(fileId)}${stream === undefined ? "" : `?stream=${stream}`}`;

const EXT: Record<string, string> = {
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/aac": ".aac",
  "audio/flac": ".flac",
  "audio/x-flac": ".flac",
  "audio/ogg": ".ogg",
  "audio/opus": ".opus",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/webm": ".webm",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "video/x-matroska": ".mkv",
};
/** Public file names are `<sha256><ext>`; a remote file takes its extension from the mime. */
export function remoteExt(file: RemoteStudioFile) {
  if (file.remote.stream !== undefined) return ".mp4";
  return EXT[file.remote.mime.split(";")[0].trim().toLowerCase()] ?? ".bin";
}

export const remoteFileUrl = (subject: string, file: RemoteStudioFile) =>
  signedFileUrl(subject, file.remote.fileId, file.remote.stream);

/** Bytes Douga itself stores: remote files are not counted. */
export function localBytes(files: Iterable<StudioFile>) {
  let total = 0;
  for (const file of files) if (!isRemoteFile(file)) total += file.bytes + (file.posterBytes ?? 0);
  return total;
}

/** Signed Hibiki URLs are fetched as-is: no redirects, no compression (sizes must be exact). */
export const remoteFetchInit = (init: RequestInit = {}): RequestInit => ({
  cache: "no-store",
  redirect: "error",
  ...init,
  headers: { "accept-encoding": "identity", ...(init.headers as Record<string, string> | undefined) },
});

const length = (value: string | null) => {
  const n = value === null || value.trim() === "" ? NaN : Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/**
 * Exact size of a signed file: HEAD content-length, else the total of a one-byte range.
 * Null when Hibiki does not tell it (the caller refuses rather than guessing).
 */
export async function remoteSize(url: string, timeoutMs = 10_000): Promise<number | null> {
  const head = await fetch(url, remoteFetchInit({ method: "HEAD", signal: AbortSignal.timeout(timeoutMs) })).catch(() => null);
  if (!head?.ok) return null;
  const direct = length(head.headers.get("content-length"));
  if (direct !== null) return direct;
  const probe = await fetch(url, remoteFetchInit({ headers: { range: "bytes=0-0" }, signal: AbortSignal.timeout(timeoutMs) })).catch(() => null);
  if (!probe) return null;
  await probe.body?.cancel().catch(() => undefined);
  if (probe.status === 206) return length(/\/(\d+)\s*$/.exec(probe.headers.get("content-range") ?? "")?.[1] ?? null);
  return probe.status === 200 ? length(probe.headers.get("content-length")) : null;
}
