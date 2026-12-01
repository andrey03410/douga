import { kanameEnabled, freshUser } from "@/server/kaname";
import "server-only";
import path from "node:path";
import { prisma } from "@/lib/db";
import type { CompiledVideo } from "@douga/video";
import { rewritePlanMedia, type WatchMediaName, watchMediaPath, withoutMedia } from "@douga/player/model";
import { safeFile } from "./assets";
import { streamStudioFile, studioMimeType } from "./http-media";
import type { StudioFrozenRevision, StudioRemoteFile } from "./types";
import { isRemoteFile, remoteExt } from "@/server/hibiki/files";
import { hibikiSubject } from "@/server/hibiki/client";
import { proxyHibikiFile } from "@/server/hibiki/proxy";
import { missingPublicHashes } from "@/server/hibiki/snapshot-sources";

const PUBLIC_FILE = /^[a-f0-9]{64}\.[a-z0-9]{1,8}$/i;
const INDEX_LIMIT = 32;

export type PublicWatch =
  | { ok: false }
  | { ok: true; title: string; plan: CompiledVideo };

interface SnapshotIndex {
  title: string;
  plan: CompiledVideo;
  names: Record<string, WatchMediaName>;
  /** Public file name, lower case → stored path and the hash that name carries. */
  files: Map<string, { path: string; hash: string; remote?: StudioRemoteFile }>;
  /** Publication owner: Hibiki files are read on their behalf. */
  ownerId: string;
  snapshotId: string;
  /** What the Hibiki check needs: files and bindings of the snapshot. */
  sources: Pick<StudioFrozenRevision, "files" | "document" | "resolvedDocument">;
}

/** A snapshot never changes after the freeze, so its parsed index is kept by id. */
const indexes = new Map<string, SnapshotIndex>();

function indexSnapshot(frozen: StudioFrozenRevision, ownerId: string): SnapshotIndex {
  const names: Record<string, WatchMediaName> = {};
  const files = new Map<string, { path: string; hash: string; remote?: StudioRemoteFile }>();
  // Same bytes as a whole file and as a video-only stream: the whole file serves both.
  const ordered = Object.values(frozen.files).sort((a, b) =>
    Number(a.remote?.stream !== undefined) - Number(b.remote?.stream !== undefined));
  for (const file of ordered) {
    if (names[file.hash]) continue;
    const name: WatchMediaName = {
      file: `${file.hash}${isRemoteFile(file) ? remoteExt(file) : path.extname(file.path)}`.toLowerCase(),
    };
    files.set(name.file, { path: file.path, hash: file.hash, ...(file.remote ? { remote: file.remote } : {}) });
    if (file.posterHash && file.posterPath) {
      name.poster = `${file.posterHash}${path.extname(file.posterPath)}`.toLowerCase();
      files.set(name.poster, { path: file.posterPath, hash: file.posterHash });
    }
    names[file.hash] = name;
  }
  const plan = structuredClone(frozen.plan);
  for (const face of plan.fonts ?? []) {
    for (const hash of [face.hash, face.licenseHash]) {
      const file = frozen.fontFiles?.[hash];
      if (!file) throw new Error("PUBLIC_FONT_UNKNOWN");
      files.set(`${hash}${path.extname(file.path)}`, { path: file.path, hash });
    }
  }
  return {
    title: frozen.document.title,
    plan,
    names,
    files,
    ownerId,
    snapshotId: frozen.snapshotId,
    sources: { files: frozen.files, document: frozen.document, resolvedDocument: frozen.resolvedDocument },
  };
}

async function indexByToken(token: string): Promise<SnapshotIndex | null> {
  const row = await prisma.studioPublication.findUnique({
    where: { token },
    select: { snapshotId: true, userId: true },
  });
  if (!row || (kanameEnabled() && !(await freshUser(row.userId).catch(() => null)))) return null;
  const cached = indexes.get(row.snapshotId);
  if (cached) return cached;
  const snapshot = await prisma.studioSnapshot.findUnique({
    where: { id: row.snapshotId },
    select: { payloadJson: true },
  });
  if (!snapshot) return null;
  const index = indexSnapshot(JSON.parse(snapshot.payloadJson) as StudioFrozenRevision, row.userId);
  if (indexes.size >= INDEX_LIMIT) indexes.delete(indexes.keys().next().value!);
  indexes.set(row.snapshotId, index);
  return index;
}

export async function loadPublicWatch(token: string): Promise<PublicWatch> {
  const index = await indexByToken(token);
  if (!index) return { ok: false };
  // P04: media deleted in Hibiki after publication is left out; the page keeps playing.
  const missing = await missingPublicHashes(index.ownerId, index.snapshotId, index.sources);
  const plan = rewritePlanMedia(withoutMedia(index.plan, missing), index.names, token);
  for (const face of plan.fonts ?? []) {
    face.src = watchMediaPath(token, `${face.hash}.ttf`);
    face.license = watchMediaPath(token, `${face.licenseHash}.txt`);
  }
  return { ok: true, title: index.title, plan };
}

export async function publicWatchMedia(
  token: string,
  fileName: string,
  req: Request,
): Promise<Response> {
  if (!PUBLIC_FILE.test(fileName)) return new Response(null, { status: 404 });
  const index = await indexByToken(token);
  const file = index?.files.get(fileName.toLowerCase());
  if (!file) return new Response(null, { status: 404 });
  try {
    // Task 39: the page is never re-resolved; a source deleted in Hibiki answers 404.
    if (file.remote)
      return await proxyHibikiFile(req, await hibikiSubject(index!.ownerId), file.remote.fileId, file.remote.stream);
    return await streamStudioFile(req, {
      path: await safeFile(file.path),
      mimeType: studioMimeType(fileName),
      hash: file.hash,
      immutable: !kanameEnabled(),
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
