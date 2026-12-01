import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { removePath } from "@/lib/storage";
import { compiledMediaUsages, createVideoDocument } from "@douga/video";
import * as studio from "@/server/studio";
import { settleHibikiUses } from "@/server/hibiki/uses";
import { publicSourcesOptions } from "@/server/hibiki/snapshot-sources";
import type { FakeHibiki } from "@/test/fake-hibiki";
import { enableHibiki, startHibikiLibrary } from "@/test/hibiki-fixture";

// P04: a Hibiki record used by a published project is deleted in Hibiki.
let fake: FakeHibiki;
let owner: string;
let H: Record<"fA1" | "fV2" | "fA3" | "fV1", string>;

beforeAll(async () => {
  fake = await startHibikiLibrary();
  H = { fA1: fake.hash("fA1"), fV2: fake.hash("fV2"), fA3: fake.hash("fA3"), fV1: fake.hash("fV1") };
  owner = (await prisma.user.create({ data: { email: `hibiki-gone-${randomUUID()}@test.local`, passwordHash: "x" } })).id;
});
afterAll(async () => {
  await settleHibikiUses();
  await fake.stop();
  for (const row of await studio.listStudioProjects(owner).catch(() => [])) {
    await studio.unpublishStudioProject(owner, row.id).catch(() => {});
    await studio.deleteStudioProject(owner, row.id).catch(() => {});
  }
  await prisma.hibikiUseSync.deleteMany({ where: { userId: owner } });
  await prisma.studioJob.deleteMany({ where: { userId: owner } });
  await prisma.user.delete({ where: { id: owner } }).catch(() => {});
  await removePath(`studio/${owner}`);
});
beforeEach(() => {
  enableHibiki(fake);
  publicSourcesOptions.ttlMs = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  fake.mode = "ok";
  restoreSong();
});

/** The record "song" is deleted in Hibiki: its refs answer missing with no item. */
let song: unknown;
function deleteSong() {
  const items = fake.library("local-login").items;
  song = items.get("song");
  items.delete("song");
}
function restoreSong() {
  if (song) fake.library("local-login").items.set("song", song as never);
  song = undefined;
}

/** Committed top: p1 takes sound and video from "song", p2 sound from "plain" and video from "clip". */
async function committed() {
  const document = createVideoDocument({
    kind: "top",
    participants: [
      { id: "p1", label: "Первый", rank: 2 },
      { id: "p2", label: "Второй", rank: 1 },
    ],
  });
  document.settings.top = { ...document.settings.top, durationSec: 2, snippet: { mode: "active", durationSec: 2 } };
  const created = await studio.createStudioProject(owner, { document, idempotencyKey: randomUUID() });
  const draft = await studio.setStudioContent(owner, created.id, {
    expectedVersion: created.version,
    content: {
      kind: "top",
      mode: "merge",
      participants: [
        { id: "p1", label: "Первый", rank: 2, audioAssetId: "hibiki:song", visualAssetId: "hibiki:song" },
        { id: "p2", label: "Второй", rank: 1, audioAssetId: "hibiki:plain", visualAssetId: "hibiki:clip" },
      ],
    },
  });
  const project = await studio.commitStudioDraft(owner, created.id, { expectedVersion: draft.version });
  expect(project.validation.ready).toBe(true);
  return project;
}
const hashesOf = (plan: Parameters<typeof compiledMediaUsages>[0]) => new Set([...compiledMediaUsages(plan)].map((u) => u.asset.hash));

describe("the public page after a source is deleted in Hibiki", () => {
  it("plays without the missing media and keeps the rest; Hibiki down keeps everything", async () => {
    const project = await committed();
    const publication = await studio.publishStudioProject(owner, project.id, { idempotencyKey: randomUUID() });
    const before = await studio.loadPublicWatch(publication.token);
    if (!before.ok) throw new Error("watch");
    expect(hashesOf(before.plan)).toEqual(new Set([H.fA1, H.fV2, H.fA3, H.fV1]));

    deleteSong();
    const after = await studio.loadPublicWatch(publication.token);
    if (!after.ok) throw new Error("watch");
    const left = hashesOf(after.plan);
    expect(left.has(H.fA1)).toBe(false);
    expect(left.has(H.fV2)).toBe(false);
    expect(left).toEqual(new Set([H.fA3, H.fV1]));
    for (const usage of compiledMediaUsages(after.plan)) expect(usage.asset.src).toMatch(/^\/api\/watch\//);
    // The card of p1 stays, without media.
    expect(after.plan.scenes.length).toBe(before.plan.scenes.length);

    // Hibiki unreachable: fail-open, the page keeps its media as is.
    fake.mode = "down";
    const down = await studio.loadPublicWatch(publication.token);
    if (!down.ok) throw new Error("watch");
    expect(hashesOf(down.plan)).toEqual(hashesOf(before.plan));
  });
});

describe("jobs and publications refuse a revision whose Hibiki source is gone", () => {
  it("names the bindings, creates no job or publication; Hibiki down refuses too", async () => {
    const project = await committed();
    deleteSong();
    const jobs = await prisma.studioJob.count({ where: { projectId: project.id } });
    const refused = await studio.startStudioJob(owner, project.id, { kind: "still", frame: 0 }).catch((e) => e);
    expect(refused).toBeInstanceOf(studio.StudioError);
    expect(refused.code).toBe("HIBIKI_SOURCE_MISSING");
    expect(refused.diagnostics.map((d: { path: string }) => d.path).sort()).toEqual(
      Object.keys(project.document.bindings).filter((k) => (project.document.bindings[k] as { itemId?: string }).itemId === "song").map((k) => `bindings.${k}`).sort(),
    );
    expect(refused.diagnostics[0].message).toMatch(/удалён в Hibiki/);
    expect(refused.diagnostics[0].message).toContain(refused.diagnostics[0].path.slice("bindings.".length));
    expect(await prisma.studioJob.count({ where: { projectId: project.id } })).toBe(jobs);
    await expect(studio.publishStudioProject(owner, project.id, { idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: "HIBIKI_SOURCE_MISSING" });
    expect(await prisma.studioPublication.count({ where: { projectId: project.id } })).toBe(0);
    expect(await prisma.studioSnapshot.count({ where: { projectId: project.id } })).toBe(0);

    fake.mode = "down";
    await expect(studio.startStudioJob(owner, project.id, { kind: "still", frame: 0 })).rejects.toMatchObject({ code: "HIBIKI_UNAVAILABLE" });
    fake.mode = "ok";

    // An edited draft is resolved on freeze: the same clear refusal.
    const doc = structuredClone(project.document);
    doc.title = "Черновик";
    const draft = await studio.saveStudioDraft(owner, project.id, { expectedVersion: project.version, document: doc });
    await expect(studio.startStudioJob(owner, project.id, { kind: "still", frame: 0 })).rejects.toMatchObject({ code: "HIBIKI_SOURCE_MISSING" });
    expect(await prisma.studioJob.count({ where: { projectId: project.id } })).toBe(jobs);

    restoreSong();
    fake.mode = "down";
    await expect(studio.startStudioJob(owner, project.id, { kind: "still", frame: 0 })).rejects.toMatchObject({ code: "HIBIKI_UNAVAILABLE" });
    expect(draft.draft).toBeTruthy();
    expect(await prisma.studioJob.count({ where: { projectId: project.id } })).toBe(jobs);
  });
});

describe("validation follows the current state of Hibiki links", () => {
  it("validate reports a deleted source and clears it once the source is back", async () => {
    const project = await committed();
    deleteSong();
    const missing = await studio.validateStudioProject(owner, project.id);
    expect(missing.ready).toBe(false);
    expect(missing.diagnostics.filter((d) => d.code === "HIBIKI_SOURCE_MISSING").length).toBe(2);
    // The studio reads the same stored validation.
    expect((await studio.getStudioProject(owner, project.id)).validation.ready).toBe(false);
    restoreSong();
    const back = await studio.validateStudioProject(owner, project.id);
    expect(back.ready).toBe(true);
    expect(back.diagnostics.some((d) => d.code.startsWith("HIBIKI_"))).toBe(false);
  });
});
