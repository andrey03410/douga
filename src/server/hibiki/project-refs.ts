import "server-only";
import { z } from "zod";
import { StudioError } from "@/server/studio/errors";
import { owned } from "@/server/studio/shared";
import { getStudioProject, rebindStudioDraft, refreshStudioDraftValidation, view } from "@/server/studio/projects";
import type { StudioProjectView } from "@/server/studio/types";
import { collectVideoAssetUses, videoDocumentSchema, type VideoAssetUse } from "@douga/video";
import { hibikiEnabled } from "./config";
import { hibikiClient, hibikiSubject } from "./client";
import { bindingForItem, hibikiUse, usedHibikiBindings, type HibikiBinding } from "./refs";
import type { ConsumerItem, RefState } from "./schemas";
import { kickHibikiUsesFlush } from "./uses";

export type HibikiRefStatus = "ok" | "replaced" | "missing" | "unavailable" | "disabled";
export interface HibikiRefView {
  key: string;
  itemId: string;
  fileId: string;
  stream?: number;
  trackId?: string;
  status: HibikiRefStatus;
  title?: string;
  sourcePath?: string[];
  /** Duration of the pinned file and of the record's current source, seconds. */
  pinnedDurationSec?: number | null;
  currentDurationSec?: number | null;
  /** Binding "Обновить" would write; only for replaced refs. */
  next?: HibikiBinding;
}

function pinnedDuration(binding: HibikiBinding, item: ConsumerItem | null) {
  if (!item) return null;
  if (binding.trackId) return item.visual?.trackId === binding.trackId ? item.visual.duration : null;
  return item.files.find((f) => f.fileId === binding.fileId)?.duration ?? null;
}

/**
 * How the link is used: the role stored at creation, else what the document does with
 * the key (sound fields vs. visual fields), else a visual track/stream means video.
 */
export function bindingRole(binding: HibikiBinding, uses?: Set<VideoAssetUse>): "sound" | "video" {
  if (binding.role) return binding.role;
  if (binding.trackId || binding.stream !== undefined) return "video";
  if (uses?.has("sound") && !uses.has("video")) return "sound";
  if (uses?.has("video") && !uses.has("sound")) return "video";
  return "sound";
}

/** The current source of the record for the same role. */
export function rebinding(binding: HibikiBinding, item: ConsumerItem, uses?: Set<VideoAssetUse>): HibikiBinding {
  return bindingForItem(item, bindingRole(binding, uses) === "video" ? "visual" : "sound", "bindings");
}

function editable(project: StudioProjectView) {
  return project.draft ? project.draft.document : project.document;
}

async function states(userId: string, entries: [string, HibikiBinding][]): Promise<RefState[] | HibikiRefStatus> {
  if (!hibikiEnabled()) return "disabled";
  try {
    const subject = await hibikiSubject(userId);
    return await hibikiClient(subject).checkRefs(entries.map(([, b]) => hibikiUse(b)));
  } catch {
    return "unavailable";
  }
}

const keysWith = (project: StudioProjectView, code: string) =>
  [...new Set(project.validation.diagnostics.filter((d) => d.code === code && d.path?.startsWith("bindings.")).map((d) => d.path!.slice(9)))].sort().join("\n");

/** Saved diagnostics disagree with what Hibiki answers now. */
function staleValidation(project: StudioProjectView, entries: [string, HibikiBinding][], answer: RefState[]) {
  if (project.validation.diagnostics.some((d) => d.code === "HIBIKI_UNAVAILABLE" || d.code === "HIBIKI_DISABLED")) return true;
  const now = (status: RefState["status"]) => [...new Set(entries.filter((_, i) => answer[i].status === status).map(([key]) => key))].sort().join("\n");
  return keysWith(project, "HIBIKI_SOURCE_MISSING") !== now("missing") || keysWith(project, "HIBIKI_SOURCE_REPLACED") !== now("replaced");
}

/**
 * Explicit validation (MCP `video_project_validate`, the studio page): Hibiki links are
 * checked first, so a source deleted or restored in Hibiki shows up. Hibiki unreachable
 * keeps the saved validation.
 */
export async function validateStudioProject(userId: string, projectId: string) {
  if (hibikiEnabled()) await checkStudioHibikiRefs(userId, projectId).catch(() => undefined);
  return (await getStudioProject(userId, projectId)).validation;
}

/** State of every Hibiki link of the editable document (draft, else head). */
export async function checkStudioHibikiRefs(userId: string, projectId: string) {
  const project = await view(await owned(userId, projectId));
  const document = editable(project);
  const parsed = videoDocumentSchema.safeParse(document);
  const uses = parsed.success ? collectVideoAssetUses(parsed.data) : new Map<string, Set<VideoAssetUse>>();
  const entries = usedHibikiBindings(document);
  // Pending use marks are resent in the background: the check never waits for them.
  kickHibikiUsesFlush(userId);
  const answer = entries.length ? await states(userId, entries) : [];
  // Hibiki answered: diagnostics saved during an outage, or before a record was deleted,
  // replaced or restored, no longer match it — re-evaluate them.
  const refreshed = typeof answer !== "string" && entries.length > 0 && staleValidation(project, entries, answer);
  if (refreshed) await refreshStudioDraftValidation(userId, projectId);
  const refs: HibikiRefView[] = entries.map(([key, binding], index) => {
    const base = {
      key,
      itemId: binding.itemId,
      fileId: binding.fileId,
      ...(binding.stream !== undefined ? { stream: binding.stream } : {}),
      ...(binding.trackId ? { trackId: binding.trackId } : {}),
    };
    if (typeof answer === "string") return { ...base, status: answer };
    const state = answer[index];
    const item = state.item;
    let next: HibikiBinding | undefined;
    if (state.status === "replaced" && item)
      try {
        next = rebinding(binding, item, uses.get(key));
      } catch {
        next = undefined;
      }
    return {
      ...base,
      status: state.status,
      ...(item ? { title: item.title, sourcePath: item.sourcePath } : {}),
      pinnedDurationSec: pinnedDuration(binding, item),
      currentDurationSec: binding.trackId ? item?.visual?.duration ?? null : item?.preferred?.duration ?? null,
      ...(next ? { next } : {}),
    };
  });
  return {
    enabled: hibikiEnabled(),
    projectId,
    version: refreshed ? (await owned(userId, projectId)).version : project.version,
    refreshed,
    refs,
    summary: Object.fromEntries(
      (["ok", "replaced", "missing", "unavailable", "disabled"] as const).map((s) => [s, refs.filter((r) => r.status === s).length]),
    ) as Record<HibikiRefStatus, number>,
  };
}

export const updateStudioHibikiRefsSchema = z
  .object({
    expectedVersion: z.number().int().positive().optional(),
    keys: z.array(z.string().min(1).max(200)).min(1).max(5000).optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();
export type UpdateStudioHibikiRefsInput = z.input<typeof updateStudioHibikiRefsSchema>;

/** Rewrites replaced links of the draft to the record's current source (P03 «Обновить»). */
export async function updateStudioHibikiRefs(userId: string, projectId: string, raw: UpdateStudioHibikiRefsInput = {}) {
  const input = updateStudioHibikiRefsSchema.parse(raw);
  const checked = await checkStudioHibikiRefs(userId, projectId);
  if (!checked.enabled) throw new StudioError("HIBIKI_DISABLED");
  if (checked.refs.some((r) => r.status === "unavailable")) throw new StudioError("HIBIKI_UNAVAILABLE");
  if (input.expectedVersion !== undefined && input.expectedVersion !== checked.version)
    throw new StudioError("VERSION_CONFLICT");
  const wanted = input.keys ? new Set(input.keys) : null;
  if (wanted) for (const key of wanted)
    if (!checked.refs.some((r) => r.key === key)) throw new StudioError("NOT_FOUND");
  const updates: Record<string, HibikiBinding> = {};
  const updated: { key: string; from: string; to: string }[] = [];
  const skipped: { key: string; reason: string }[] = [];
  for (const ref of checked.refs) {
    if (wanted && !wanted.has(ref.key)) continue;
    if (ref.status !== "replaced") {
      if (wanted) skipped.push({ key: ref.key, reason: ref.status === "ok" ? "ALREADY_CURRENT" : "HIBIKI_SOURCE_MISSING" });
      continue;
    }
    if (!ref.next) {
      skipped.push({ key: ref.key, reason: "HIBIKI_NO_VIDEO" });
      continue;
    }
    updates[ref.key] = ref.next;
    updated.push({ key: ref.key, from: ref.fileId, to: ref.next.fileId });
  }
  if (!updated.length) return { updated, skipped, project: null };
  const project = await rebindStudioDraft(
    userId,
    projectId,
    { expectedVersion: checked.version, ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}) },
    updates,
  );
  return { updated, skipped, project: { id: project.id, version: project.version, validation: project.validation } };
}
