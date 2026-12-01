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
