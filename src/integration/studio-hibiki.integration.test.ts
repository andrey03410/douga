import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { prisma } from "@/lib/db";
import { absPath, removePath } from "@/lib/storage";
import { compiledMediaUsages, createVideoDocument, type VideoDocument } from "@douga/video";
import * as studio from "@/server/studio";
import { checkStudioHibikiRefs, updateStudioHibikiRefs } from "@/server/hibiki/project-refs";
import { settleHibikiUses } from "@/server/hibiki/uses";
import type { FakeHibiki } from "@/test/fake-hibiki";
import { enableHibiki, startHibikiLibrary } from "@/test/hibiki-fixture";

let fake: FakeHibiki;
let owner: string;

beforeAll(async () => {
  fake = await startHibikiLibrary();
  owner = (await prisma.user.create({ data: { email: `hibiki-${randomUUID()}@test.local`, passwordHash: "x" } })).id;
});
afterAll(async () => {
  await settleHibikiUses();
  await fake.stop();
  for (const row of await studio.listStudioProjects(owner).catch(() => [])) await studio.deleteStudioProject(owner, row.id).catch(() => {});
  await prisma.hibikiUseSync.deleteMany({ where: { userId: owner } });
  await prisma.user.delete({ where: { id: owner } }).catch(() => {});
  await removePath(`studio/${owner}`);
  await removePath(`studio-exports/${owner}`);
});
beforeEach(() => enableHibiki(fake));
afterEach(() => {
  vi.unstubAllEnvs();
  fake.mode = "ok";
});

async function topProject() {
  const document = createVideoDocument({ kind: "top", participants: [{ id: "p1", label: "Первый", rank: 1 }] });
  document.settings.top = { ...document.settings.top, snippet: { mode: "active", durationSec: 2 } };
  return studio.createStudioProject(owner, { document, idempotencyKey: randomUUID() });
}
const editable = (p: studio.StudioProjectView) => (p.draft ? p.draft.document : p.document) as VideoDocument;
async function resave(p: studio.StudioProjectView) {
  return studio.saveStudioDraft(owner, p.id, { expectedVersion: p.version, document: editable(p) });
}
const codes = (p: studio.StudioProjectView) => p.validation.diagnostics.map((d) => `${d.severity}:${d.code}`);

describe("hibiki references in the studio", () => {
  it("short form resolves hibiki:<id> by field role, pins files and copies nothing", async () => {
    // The active-window cache is keyed by bytes; drop it so the analysis really runs.
    await prisma.studioAnalysis.deleteMany({ where: { key: { startsWith: fake.hash("fA1") } } });
    const created = await topProject();
    const project = await studio.setStudioContent(owner, created.id, {
      expectedVersion: created.version,
      content: {
        kind: "top",
        mode: "merge",
        participants: [
          { id: "p1", label: "Первый", rank: 1, audioAssetId: "hibiki:song", visualAssetId: "hibiki:song" },
          { id: "p2", rank: 2, audioAssetId: "hibiki:clip:sound", visualAssetId: "hibiki:clip" },
        ],
      },
    });
    expect(project.validation.ready).toBe(true);
    const doc = editable(project);
    const p1 = doc.source.participants.find((p) => p.id === "p1")!;
    expect(doc.bindings[p1.media!.audio!]).toEqual({ kind: "hibiki", itemId: "song", fileId: "fA1", hash: fake.hash("fA1"), role: "sound" });
    expect(doc.bindings[p1.media!.visual!]).toEqual({ kind: "hibiki", itemId: "song", fileId: "fV2", stream: 0, trackId: "t1", hash: fake.hash("fV2"), role: "video" });
    const p2 = doc.source.participants.find((p) => p.id === "p2")!;
    // P06: the record title becomes the label of a new participant.
    expect(p2.label).toBe("Clip");
    expect(doc.bindings[p2.media!.visual!]).toEqual({ kind: "hibiki", itemId: "clip", fileId: "fV1", hash: fake.hash("fV1"), role: "video" });
    const sources = [...compiledMediaUsages(project.plan!)].map((u) => u.asset.src);
    expect(sources).toContain("/api/hibiki/files/fA1");
    expect(sources).toContain("/api/hibiki/files/fV2?stream=0");
    expect(existsSync(absPath(`studio/${owner}/${created.id}`))).toBe(false);
    // The active window was analysed from the signed URL, not from a copy.
    expect(fake.requests.some((r) => r.path.startsWith("/internal/consumer/v1/files/fA1?"))).toBe(true);
  });

  it("refuses a record without video as visual and an unknown record", async () => {
    const created = await topProject();
    for (const [id, code] of [["hibiki:plain", "HIBIKI_NO_VIDEO"], ["hibiki:nope", "HIBIKI_SOURCE_MISSING"]]) {
      const error = await studio.setStudioContent(owner, created.id, {
        expectedVersion: created.version,
        content: { kind: "top", mode: "merge", participants: [{ id: "p1", label: "x", rank: 1, visualAssetId: id }] },
      }).catch((e) => e);
      expect(error).toBeInstanceOf(studio.StudioError);
      expect(JSON.stringify(error.diagnostics)).toContain(code);
    }
  });

  it("reports replaced, missing, unavailable and disabled sources; updates replaced links", async () => {
    const created = await topProject();
    let project: studio.StudioProjectView = await studio.setStudioContent(owner, created.id, {
      expectedVersion: created.version,
      content: {
        kind: "top",
        mode: "merge",
        participants: [
          { id: "p1", label: "Первый", rank: 1, audioAssetId: "hibiki:song" },
          { id: "p2", label: "Второй", rank: 2, audioAssetId: "hibiki:plain" },
        ],
      },
    });
    const song = fake.library("local-login").items.get("song")!;
    song.fileIds.push("fA2");
    song.preferredFileId = "fA2";
    try {
      project = await resave(project);
      expect(project.validation.ready).toBe(true);
      expect(codes(project)).toContain("warning:HIBIKI_SOURCE_REPLACED");
      expect(project.validation.diagnostics.find((d) => d.code === "HIBIKI_SOURCE_REPLACED")!.message).toContain("0:06 вместо 0:04");
      const checked = await checkStudioHibikiRefs(owner, project.id);
      expect(checked.summary).toMatchObject({ ok: 1, replaced: 1 });
      const replaced = checked.refs.find((r) => r.status === "replaced")!;
      expect(replaced).toMatchObject({ itemId: "song", fileId: "fA1", pinnedDurationSec: 4, currentDurationSec: 6, next: { fileId: "fA2" } });
      const update = await updateStudioHibikiRefs(owner, project.id, { expectedVersion: checked.version });
      expect(update.updated).toEqual([{ key: replaced.key, from: "fA1", to: "fA2" }]);
      project = await studio.getStudioProject(owner, project.id);
      expect(editable(project).bindings[replaced.key]).toMatchObject({ fileId: "fA2", hash: fake.hash("fA2") });
      expect(codes(project)).not.toContain("warning:HIBIKI_SOURCE_REPLACED");
    } finally {
      song.preferredFileId = "fA1";
    }
    const plain = fake.library("local-login").items.get("plain")!;
    fake.library("local-login").items.delete("plain");
    try {
      project = await resave(await studio.getStudioProject(owner, project.id));
      expect(project.validation.ready).toBe(false);
      expect(codes(project)).toContain("error:HIBIKI_SOURCE_MISSING");
      expect((await checkStudioHibikiRefs(owner, project.id)).summary.missing).toBe(1);
    } finally {
      fake.addItem("local-login", plain);
    }
    fake.mode = "down";
    project = await resave(project);
    expect(codes(project)).toContain("error:HIBIKI_UNAVAILABLE");
    expect((await checkStudioHibikiRefs(owner, project.id)).refs.every((r) => r.status === "unavailable")).toBe(true);
    fake.mode = "ok";
    vi.stubEnv("HIBIKI_URL", "");
    project = await resave(project);
    expect(codes(project)).toContain("error:HIBIKI_DISABLED");
  });

  it("accepts raw hibiki bindings in a draft and refuses another hash", async () => {
    const created = await topProject();
    const doc = editable(created);
    doc.source.participants[0].media = { audio: "raw" };
    doc.bindings.raw = { kind: "hibiki", itemId: "plain", fileId: "fA3", hash: fake.hash("fA3") };
    let project = await studio.saveStudioDraft(owner, created.id, { expectedVersion: created.version, document: doc });
    expect(project.validation.ready).toBe(true);
    doc.bindings.raw = { kind: "hibiki", itemId: "plain", fileId: "fA3", hash: "0".repeat(64) };
    project = await studio.saveStudioDraft(owner, created.id, { expectedVersion: project.version, document: doc });
    expect(codes(project)).toContain("error:ASSET_HASH_MISMATCH");
    const mismatch = project.validation.diagnostics.find((d) => d.code === "ASSET_HASH_MISMATCH")!;
    expect(mismatch.message).toMatch(/Hibiki/);
    expect(mismatch.message).toMatch(/[а-яё]/i);
  });
});

describe("updating replaced links keeps the role the document uses", () => {
  async function withVideoRecord(id: string, preferred: string, files: string[]) {
    fake.addItem("local-login", { id, title: id, kind: "video", duration: 3, preferredFileId: preferred, fileIds: files, visual: null });
    return () => fake.library("local-login").items.delete(id);
  }

  it("a video record used as sound moves to the new audio main file", async () => {
    const drop = await withVideoRecord("mv", "fV1", ["fV1", "fA2"]);
    try {
      const created = await topProject();
      const project = await studio.setStudioContent(owner, created.id, {
        expectedVersion: created.version,
        content: { kind: "top", mode: "merge", participants: [{ id: "p1", label: "x", rank: 1, audioAssetId: "hibiki:mv" }] },
      });
      const key = editable(project).source.participants[0].media!.audio!;
      expect(editable(project).bindings[key]).toMatchObject({ fileId: "fV1", role: "sound" });
      fake.library("local-login").items.get("mv")!.preferredFileId = "fA2";
      const update = await updateStudioHibikiRefs(owner, project.id);
      expect(update.skipped).toEqual([]);
      expect(update.updated).toEqual([{ key, from: "fV1", to: "fA2" }]);
    } finally {
      drop();
    }
  });

  it("a video link pinned to a main file moves to a soundless new main file", async () => {
    const drop = await withVideoRecord("silent", "fV1", ["fV1", "fV2"]);
    try {
      const created = await topProject();
      const project = await studio.setStudioContent(owner, created.id, {
        expectedVersion: created.version,
        content: { kind: "top", mode: "merge", participants: [{ id: "p1", label: "x", rank: 1, visualAssetId: "hibiki:silent" }] },
      });
      const key = editable(project).source.participants[0].media!.visual!;
      expect(editable(project).bindings[key]).toMatchObject({ fileId: "fV1", role: "video" });
      fake.library("local-login").items.get("silent")!.preferredFileId = "fV2";
      const update = await updateStudioHibikiRefs(owner, project.id);
      expect(update.updated).toEqual([{ key, from: "fV1", to: "fV2" }]);
    } finally {
      drop();
    }
  });

  it("a legacy binding without role takes the role from its use in the document", async () => {
    const drop = await withVideoRecord("legacy", "fV1", ["fV1", "fA2"]);
    try {
      const created = await topProject();
      const doc = editable(created);
      doc.source.participants[0].media = { audio: "old" };
      doc.bindings.old = { kind: "hibiki", itemId: "legacy", fileId: "fV1", hash: fake.hash("fV1") };
      const saved = await studio.saveStudioDraft(owner, created.id, { expectedVersion: created.version, document: doc });
      fake.library("local-login").items.get("legacy")!.preferredFileId = "fA2";
      const update = await updateStudioHibikiRefs(owner, saved.id);
      expect(update.updated).toEqual([{ key: "old", from: "fV1", to: "fA2" }]);
    } finally {
      drop();
    }
  });
});

describe("validation after a Hibiki outage", () => {
  it("a successful links check clears stale HIBIKI_UNAVAILABLE from the saved validation", async () => {
    const created = await topProject();
    let project: studio.StudioProjectView = await studio.setStudioContent(owner, created.id, {
      expectedVersion: created.version,
      content: { kind: "top", mode: "merge", participants: [{ id: "p1", label: "x", rank: 1, audioAssetId: "hibiki:plain" }] },
    });
    fake.mode = "down";
    project = await resave(project);
    expect(codes(project)).toContain("error:HIBIKI_UNAVAILABLE");
    fake.mode = "ok";
    const checked = await checkStudioHibikiRefs(owner, project.id);
    expect(checked.summary.ok).toBe(1);
    project = await studio.getStudioProject(owner, project.id);
    expect(codes(project)).not.toContain("error:HIBIKI_UNAVAILABLE");
    expect(project.validation.ready).toBe(true);
  });
});
