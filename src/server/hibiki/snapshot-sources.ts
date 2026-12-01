import "server-only";
import type { Diagnostic, VideoDocument } from "@douga/video";
import { StudioError } from "@/server/studio/errors";
import type { StudioFile } from "@/server/studio/types";
import { hibikiEnabled } from "./config";
import { hibikiClient, hibikiSubject } from "./client";
import { isRemoteFile, type RemoteStudioFile } from "./files";
import { hibikiUse, isHibikiBinding } from "./refs";
import type { HibikiUse } from "./schemas";

export interface MissingSource {
  key: string;
  itemId: string;
  fileId: string;
  hash: string;
  title: string | null;
}
export type SnapshotSources =
  | { status: "ok"; missing: MissingSource[] }
  | { status: "unavailable" | "disabled"; missing: [] };

interface FrozenLike {
  files: Record<string, StudioFile>;
  document: VideoDocument;
  resolvedDocument?: VideoDocument;
}

/**
 * Task 39 (P04): Hibiki files of a frozen revision, checked with ONE `refs/check` on behalf
 * of `ownerId`. A file counts as missing when its record or its file is gone in Hibiki.
 */
export async function checkSnapshotSources(ownerId: string, frozen: FrozenLike): Promise<SnapshotSources> {
  const remote = Object.entries(frozen.files).filter((entry): entry is [string, RemoteStudioFile] => isRemoteFile(entry[1]));
  if (!remote.length) return { status: "ok", missing: [] };
  if (!hibikiEnabled()) return { status: "disabled", missing: [] };
  const uses: HibikiUse[] = remote.map(([key, file]) => {
    const binding = frozen.resolvedDocument?.bindings[key] ?? frozen.document.bindings[key];
    return isHibikiBinding(binding) && binding.fileId === file.remote.fileId
      ? hibikiUse(binding)
      : { itemId: file.remote.itemId, fileId: file.remote.fileId };
  });
  let states;
  try {
    states = await hibikiClient(await hibikiSubject(ownerId)).checkRefs(uses);
  } catch {
    return { status: "unavailable", missing: [] };
  }
  const missing = remote.flatMap(([key, file], index) =>
    states[index].status === "missing"
      ? [{ key, itemId: file.remote.itemId, fileId: file.remote.fileId, hash: file.hash, title: states[index].item?.title ?? null }]
      : [],
  );
  return { status: "ok", missing };
}

/** Jobs and publications never start on a revision whose Hibiki source is gone. */
export async function assertSnapshotSources(ownerId: string, frozen: FrozenLike) {
  const sources = await checkSnapshotSources(ownerId, frozen);
  if (sources.status === "disabled") throw new StudioError("HIBIKI_DISABLED");
  if (sources.status === "unavailable") throw new StudioError("HIBIKI_UNAVAILABLE");
  if (!sources.missing.length) return;
  const diagnostics: Diagnostic[] = sources.missing.map((m) => ({
    severity: "error",
    code: "HIBIKI_SOURCE_MISSING",
    message: `Источник «${m.key}» удалён в Hibiki${m.title ? `: «${m.title}»` : ""}. Замените или уберите медиа и сохраните ревизию заново.`,
    path: `bindings.${m.key}`,
  }));
  throw new StudioError("HIBIKI_SOURCE_MISSING", diagnostics);
}

/** Public pages: a short memory of the answer, keyed by owner and snapshot. */
export const publicSourcesOptions = { ttlMs: 45_000 };
const publicChecks = new Map<string, { at: number; hashes: Promise<Set<string>> }>();
const PUBLIC_LIMIT = 256;

/**
 * Hashes the public page must leave out: remote files missing in Hibiki whose bytes no
 * other file of the snapshot carries. Hibiki unreachable or disabled → nothing is left
 * out (fail-open: the page keeps its media as is).
 */
export function missingPublicHashes(ownerId: string, snapshotId: string, frozen: FrozenLike): Promise<Set<string>> {
  const key = `${ownerId}:${snapshotId}`;
  const cached = publicChecks.get(key);
  if (cached && Date.now() - cached.at < publicSourcesOptions.ttlMs) return cached.hashes;
  const hashes = checkSnapshotSources(ownerId, frozen).then((sources) => {
    const gone = new Set(sources.missing.map((m) => m.hash));
    const missingKeys = new Set(sources.missing.map((m) => m.key));
    for (const [fileKey, file] of Object.entries(frozen.files))
      if (!missingKeys.has(fileKey)) gone.delete(file.hash);
    return gone;
  }, () => new Set<string>());
  publicChecks.delete(key);
  publicChecks.set(key, { at: Date.now(), hashes });
  if (publicChecks.size > PUBLIC_LIMIT) publicChecks.delete(publicChecks.keys().next().value!);
  return hashes;
}
