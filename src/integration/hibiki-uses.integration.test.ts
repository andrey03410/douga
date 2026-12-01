import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { removePath } from "@/lib/storage";
import { createVideoDocument } from "@douga/video";
import * as studio from "@/server/studio";
import { checkStudioHibikiRefs } from "@/server/hibiki/project-refs";
import { queueHibikiUses, settleHibikiUses } from "@/server/hibiki/uses";
import type { FakeHibiki } from "@/test/fake-hibiki";
import { enableHibiki, startHibikiLibrary } from "@/test/hibiki-fixture";

let fake: FakeHibiki;
let owner: string;

beforeAll(async () => {
  fake = await startHibikiLibrary();
  owner = (await prisma.user.create({ data: { email: `hibiki-uses-${randomUUID()}@test.local`, passwordHash: "x" } })).id;
});
afterAll(async () => {
  for (const row of await studio.listStudioProjects(owner).catch(() => [])) {
    await studio.unpublishStudioProject(owner, row.id).catch(() => {});
    await studio.deleteStudioProject(owner, row.id).catch(() => {});
  }
  await settleHibikiUses();
  await fake.stop();
  await prisma.hibikiUseSync.deleteMany({ where: { userId: owner } });
  await prisma.user.delete({ where: { id: owner } }).catch(() => {});
  await removePath(`studio/${owner}`);
});
beforeEach(() => enableHibiki(fake));
afterEach(() => {
  vi.unstubAllEnvs();
  fake.mode = "ok";
  fake.slowPaths = null;
});

async function created(title = "Цундере") {
  return studio.createStudioProject(owner, {
    document: createVideoDocument({ kind: "top", title, participants: [{ id: "p1", label: "Первый", rank: 1 }] }),
    idempotencyKey: randomUUID(),
  });
}
async function withSong(project: studio.StudioProjectView) {
  return studio.setStudioContent(owner, project.id, {
    expectedVersion: project.version,
    content: { kind: "top", mode: "merge", participants: [{ id: "p1", label: "Первый", rank: 1, audioAssetId: "hibiki:song", visualAssetId: "hibiki:song" }] },
  });
}
/** A participant sound bound directly to a Hibiki file. */
function withRaw(document: studio.StudioProjectView["document"]) {
  const doc = structuredClone(document);
  doc.source.participants[0].media = { audio: "raw" };
  doc.bindings.raw = { kind: "hibiki", itemId: "plain", fileId: "fA3", hash: fake.hash("fA3") };
  return doc;
}
const marks = (projectId: string) => fake.uses.get(`local-login:${projectId}`)?.body as
  | { title: string; url: string; state: string; uses: { itemId: string; fileId?: string; visualTrackId?: string }[] }
  | undefined;

describe("Hibiki use marks", () => {
  it("sends draft, published and removed states of a project", async () => {
    let project: studio.StudioProjectView = await withSong(await created());
    await settleHibikiUses();
    expect(marks(project.id)).toEqual({
      title: "Цундере",
      url: `http://douga.test/studio/${project.id}`,
      state: "draft",
      uses: expect.arrayContaining([
        { itemId: "song", fileId: "fA1" },
        { itemId: "song", fileId: "fV2", visualTrackId: "t1" },
      ]),
    });
    expect(marks(project.id)!.uses).toHaveLength(2);
    project = await studio.commitStudioDraft(owner, project.id, { expectedVersion: project.version });
    await studio.publishStudioProject(owner, project.id, { idempotencyKey: randomUUID() });
    await settleHibikiUses();
    expect(marks(project.id)!.state).toBe("published");
    await studio.unpublishStudioProject(owner, project.id);
    await settleHibikiUses();
    expect(marks(project.id)!.state).toBe("draft");
    await studio.deleteStudioProject(owner, project.id);
    await settleHibikiUses();
    expect(marks(project.id)).toBeUndefined();
    expect(await prisma.hibikiUseSync.findUnique({ where: { projectId: project.id } })).toBeNull();
  });

  it("never calls Hibiki for a project that has never used it", async () => {
    const before = fake.requests.length;
    const project = await created("Без Hibiki");
    await studio.saveStudioDraft(owner, project.id, { expectedVersion: project.version, document: project.document });
    await settleHibikiUses();
    expect(fake.requests.slice(before).filter((r) => r.path.includes("/uses"))).toEqual([]);
  });

  it("keeps saving while Hibiki is down and resends the marks later", async () => {
    const project = await created("Повтор");
    const draft = withRaw(project.document);
    fake.mode = "down";
    const saved = await studio.saveStudioDraft(owner, project.id, { expectedVersion: project.version, document: draft });
    expect(saved.version).toBe(project.version + 1);
    await settleHibikiUses();
    const pending = await prisma.hibikiUseSync.findUniqueOrThrow({ where: { projectId: project.id } });
    expect(pending).toMatchObject({ pending: true, attempts: 1, userId: owner });
    expect(pending.lastError).toBe("HIBIKI_UNAVAILABLE");
    expect(marks(project.id)).toBeUndefined();
    fake.mode = "ok";
    // hibiki_refs_check (and every later sync) sends what is still pending, in the background.
    await checkStudioHibikiRefs(owner, project.id);
    await settleHibikiUses();
    expect(marks(project.id)!.uses).toEqual([{ itemId: "plain", fileId: "fA3" }]);
    expect(await prisma.hibikiUseSync.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ pending: false, attempts: 0, lastError: null });
  });

  it("does not make the links check wait for resending, and never syncs one project twice at once", async () => {
    const pending = await created("Медленно");
    const draft = withRaw(pending.document);
    fake.mode = "down";
    await studio.saveStudioDraft(owner, pending.id, { expectedVersion: pending.version, document: draft });
    await settleHibikiUses();
    fake.mode = "ok";
    fake.slowPaths = /\/uses$/;
    fake.delayMs = 800;
    const other = await created("Проверка");
    const started = Date.now();
    await checkStudioHibikiRefs(owner, other.id);
    expect(Date.now() - started).toBeLessThan(500);
    // A second trigger for the same project while the first resend is still running.
    queueHibikiUses(owner, pending.id);
    await settleHibikiUses();
    expect(fake.maxInflight.get(`/internal/consumer/v1/projects/${pending.id}/uses`)).toBe(1);
    expect(marks(pending.id)!.uses).toEqual([{ itemId: "plain", fileId: "fA3" }]);
  });
});

describe("only bindings the document uses count", () => {
  it("ignores declared but unused hibiki bindings in marks, the links check and diagnostics", async () => {
    const project = await created("Сироты");
    const doc = structuredClone(project.document);
    doc.source.participants[0].media = { audio: "used" };
    doc.bindings.used = { kind: "hibiki", itemId: "plain", fileId: "fA3", hash: fake.hash("fA3"), role: "sound" };
    doc.bindings.orphan = { kind: "hibiki", itemId: "deleted-long-ago", fileId: "gone", hash: "1".repeat(64) };
    const saved = await studio.saveStudioDraft(owner, project.id, { expectedVersion: project.version, document: doc });
    expect(saved.validation.diagnostics.filter((d) => d.code.startsWith("HIBIKI_"))).toEqual([]);
    await settleHibikiUses();
    expect(marks(project.id)!.uses).toEqual([{ itemId: "plain", fileId: "fA3" }]);
    const checked = await checkStudioHibikiRefs(owner, project.id);
    expect(checked.refs.map((r) => r.key)).toEqual(["used"]);

    const onlyOrphan = await created("Только сирота");
    const before = fake.requests.length;
    const orphanDoc = structuredClone(onlyOrphan.document);
    orphanDoc.bindings.orphan = { kind: "hibiki", itemId: "plain", fileId: "fA3", hash: fake.hash("fA3") };
    await studio.saveStudioDraft(owner, onlyOrphan.id, { expectedVersion: onlyOrphan.version, document: orphanDoc });
    await settleHibikiUses();
    expect(fake.requests.slice(before).filter((r) => r.path.includes(onlyOrphan.id))).toEqual([]);
  });
});
