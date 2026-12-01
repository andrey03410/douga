import "server-only";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { kanameEnabled } from "@/server/kaname";
import { StudioError } from "@/server/studio/errors";
import { hibikiEnabled } from "./config";
import { redactError } from "./sign";
import { hibikiClient, hibikiSubject } from "./client";
import { hibikiUse, usedHibikiBindings } from "./refs";
import type { HibikiUse } from "./schemas";

const MAX_USES = 5000;
const FLUSH_BATCH = 20;

function parse(text: string | null | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function siteUrl() {
  return ((kanameEnabled() ? process.env.KANAME_SITE_URL : undefined) ?? process.env.DOUGA_PUBLIC_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

/** What Hibiki should know about one project: draft, head and published snapshots (T06). */
async function usesPayload(userId: string, projectId: string, known: boolean) {
  const head = await prisma.studioProject.findFirst({
    where: { id: projectId, userId },
    select: { documentJson: true, draftText: true },
  });
  if (!head) return null;
  // A project Hibiki has never heard of and without any hibiki binding: skip the snapshots.
  if (!known && !head.documentJson.includes('"hibiki"') && !head.draftText?.includes('"hibiki"'))
    return { title: "", url: "", state: "draft" as const, uses: [] };
  const project = await prisma.studioProject.findFirstOrThrow({
    where: { id: projectId, userId },
    select: {
      title: true,
      documentJson: true,
      draftText: true,
      publications: { select: { snapshot: { select: { payloadJson: true } } } },
      interactivePublications: { select: { snapshot: { select: { payloadJson: true } } } },
    },
  });
  const published = [...project.publications, ...project.interactivePublications];
  const documents = [
    parse(project.documentJson),
    parse(project.draftText),
    ...published.map((p) => (parse(p.snapshot.payloadJson) as { document?: unknown } | null)?.document),
  ];
  const uses = new Map<string, HibikiUse>();
  for (const document of documents)
    for (const [, binding] of usedHibikiBindings(document)) {
      const use = hibikiUse(binding);
      uses.set(JSON.stringify([use.itemId, use.fileId, use.visualTrackId]), use);
    }
  return {
    title: (project.title.trim() || "Проект Douga").slice(0, 200),
    url: `${siteUrl()}/studio/${encodeURIComponent(projectId)}`,
    state: (published.length ? "published" : "draft") as "draft" | "published",
    uses: [...uses.values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))).slice(0, MAX_USES),
  };
}

/**
 * One sync of one project: `PUT …/uses`, or `DELETE` when empty or deleted.
 * Never throws: a failure stays in HibikiUseSync and is retried later.
 * Always runs through `enqueue`, so one project is never synced twice at once.
 */
async function syncOnce(userId: string, projectId: string) {
  if (!hibikiEnabled()) return;
  const row = await prisma.hibikiUseSync.findUnique({ where: { projectId } });
  if (row && row.userId !== userId) return; // Never speak about another account's project.
  const payload = await usesPayload(userId, projectId, !!row);
  const empty = !payload || !payload.uses.length;
  const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  if (!row && empty) return; // Hibiki has never heard of this project.
  if (row && !row.pending && row.sentHash === digest) return;
  try {
    const client = hibikiClient(await hibikiSubject(userId));
    if (empty) await client.deleteUses(projectId);
    else await client.putUses(projectId, payload);
    if (!payload)
      await prisma.hibikiUseSync.deleteMany({ where: { projectId } });
    else
      await prisma.hibikiUseSync.upsert({
        where: { projectId },
        create: { projectId, userId, pending: false, attempts: 0, sentHash: digest },
        update: { userId, pending: false, attempts: 0, lastError: null, sentHash: digest },
      });
  } catch (error) {
    const code = error instanceof StudioError ? error.code : "HIBIKI_UNAVAILABLE";
    await prisma.hibikiUseSync
      .upsert({
        where: { projectId },
        create: { projectId, userId, pending: true, attempts: 1, lastError: code },
        update: { userId, pending: true, attempts: { increment: 1 }, lastError: code },
      })
      .catch((e) => console.error("Hibiki use sync bookkeeping failed", redactError(e)));
  }
}

/** Per-project chain: every sync of a project, direct or a resend, runs strictly in turn. */
const queue = new Map<string, Promise<void>>();
/** Background resends that are still looking up their pending rows. */
const kicks = new Set<Promise<void>>();

function enqueue(userId: string, projectId: string): Promise<void> {
  const next = (queue.get(projectId) ?? Promise.resolve())
    .then(() => syncOnce(userId, projectId))
    .catch((error) => console.error("Hibiki use sync failed", redactError(error)));
  queue.set(projectId, next);
  void next.then(() => {
    if (queue.get(projectId) === next) queue.delete(projectId);
  });
  return next;
}

/** Sync one project now (after earlier syncs of it) and wait; resends of others run in the background. */
export async function syncHibikiUses(userId: string, projectId: string) {
  if (!hibikiEnabled()) return;
  kickHibikiUsesFlush(userId, projectId);
  await enqueue(userId, projectId);
}

/** Resend what Hibiki has not received yet (oldest first, a bounded batch); waits for it. */
export async function flushHibikiUses(userId: string, except?: string) {
  if (!hibikiEnabled()) return;
  const rows = await prisma.hibikiUseSync.findMany({
    where: { userId, pending: true, ...(except ? { projectId: { not: except } } : {}) },
    orderBy: { updatedAt: "asc" },
    take: FLUSH_BATCH,
  });
  await Promise.all(rows.map((row) => enqueue(userId, row.projectId)));
}

/** Start a resend without waiting for it (links check, every project change). */
export function kickHibikiUsesFlush(userId: string, except?: string): void {
  if (!hibikiEnabled()) return;
  const kick = flushHibikiUses(userId, except).catch((error) => console.error("Hibiki use resend failed", redactError(error)));
  kicks.add(kick);
  void kick.then(() => kicks.delete(kick));
}

/** Fire-and-forget after a project change: saves never wait for or fail on Hibiki. */
export function queueHibikiUses(userId: string, projectId: string): void {
  if (!hibikiEnabled()) return;
  kickHibikiUsesFlush(userId, projectId);
  void enqueue(userId, projectId);
}

/** Test seam: wait until every queued sync and background resend has finished. */
export async function settleHibikiUses() {
  while (queue.size || kicks.size) await Promise.all([...queue.values(), ...kicks]);
}
