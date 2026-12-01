import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { prisma } from "@/lib/db";
import { absPath, removePath } from "@/lib/storage";
import { compiledMediaUsages, createVideoDocument } from "@douga/video";
import * as studio from "@/server/studio";
import { settleHibikiUses } from "@/server/hibiki/uses";
import type { FakeHibiki } from "@/test/fake-hibiki";
import { enableHibiki, hibikiMedia, startHibikiLibrary } from "@/test/hibiki-fixture";

let fake: FakeHibiki;
let owner: string;

beforeAll(async () => {
  fake = await startHibikiLibrary();
  owner = (await prisma.user.create({ data: { email: `hibiki-snap-${randomUUID()}@test.local`, passwordHash: "x" } })).id;
});
afterAll(async () => {
  await settleHibikiUses();
  await fake.stop();
  for (const row of await studio.listStudioProjects(owner).catch(() => [])) {
    await studio.unpublishStudioProject(owner, row.id).catch(() => {});
    await studio.deleteStudioProject(owner, row.id).catch(() => {});
  }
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

/** A committed top: participant sound from Hibiki (cut to 2 s) and the visual track as card video. */
async function committed() {
  const document = createVideoDocument({ kind: "top", participants: [{ id: "p1", label: "Первый", rank: 1 }] });
  document.settings.top = { ...document.settings.top, durationSec: 2, snippet: { mode: "active", durationSec: 2 } };
  const created = await studio.createStudioProject(owner, { document, idempotencyKey: randomUUID() });
  const draft = await studio.setStudioContent(owner, created.id, {
    expectedVersion: created.version,
    content: { kind: "top", mode: "merge", participants: [{ id: "p1", label: "Первый", rank: 1, audioAssetId: "hibiki:song", visualAssetId: "hibiki:song" }] },
  });
  return studio.commitStudioDraft(owner, created.id, { expectedVersion: draft.version });
}
const versionFiles = (projectId: string) => {
  const dir = absPath(`studio/${owner}/${projectId}/versions`);
  return existsSync(dir) ? readdirSync(dir).flatMap((d) => readdirSync(`${dir}/${d}`)) : [];
};

describe("remote files in frozen snapshots", () => {
  it("commit and freeze keep Hibiki files as references: no copies, zero snapshot bytes", async () => {
    const project = await committed();
    expect(project.validation.ready).toBe(true);
    expect(versionFiles(project.id)).toEqual([]);
    const frozen = await studio.freezeStudioProject(owner, project.id, { idempotencyKey: randomUUID() });
    const files = Object.values(frozen.files);
    expect(files.length).toBe(2);
    expect(files.every((f) => f.remote?.provider === "hibiki" && f.path.startsWith("hibiki/"))).toBe(true);
    expect(versionFiles(project.id)).toEqual([]);
    const row = await prisma.studioSnapshot.findUniqueOrThrow({ where: { id: frozen.snapshotId } });
    expect(row.bytes).toBe(0);
  });

  it("the public page streams Hibiki bytes through the proxy with Range", async () => {
    const project = await committed();
    const publication = await studio.publishStudioProject(owner, project.id, { idempotencyKey: randomUUID() });
    const watch = await studio.loadPublicWatch(publication.token);
    expect(watch.ok).toBe(true);
    if (!watch.ok) return;
    const sources = [...compiledMediaUsages(watch.plan)].map((u) => u.asset.src);
    const sound = sources.find((s) => s.includes(fake.hash("fA1")))!;
    expect(sound).toBe(`/api/watch/${publication.token}/media/${fake.hash("fA1")}.wav`);
    const name = decodeURIComponent(sound.split("/").at(-1)!);
    const before = fake.requests.length;
    const response = await studio.publicWatchMedia(publication.token, name, new Request("http://douga.test/x", { headers: { range: "bytes=0-9" } }));
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes 0-9/${hibikiMedia().tone.length}`);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(hibikiMedia().tone.subarray(0, 10));
    expect(fake.requests.slice(before).some((r) => r.path.startsWith("/internal/consumer/v1/files/fA1?"))).toBe(true);
    const head = await studio.publicWatchMedia(publication.token, name, new Request("http://douga.test/x", { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(hibikiMedia().tone.length));
    // A source deleted in Hibiki: the page stays, that file answers 404.
    fake.files.delete("fA1");
    try {
      expect((await studio.publicWatchMedia(publication.token, name, new Request("http://douga.test/x"))).status).toBe(404);
    } finally {
      fake.addFile("local-login", { fileId: "fA1", sourceId: "sA1", data: hibikiMedia().tone, mime: "audio/wav", kind: "audio", duration: 4, hasAudio: true });
    }
  });

  it("the .html export cuts Hibiki sources into a temporary directory without the export cache", async () => {
    const project = await committed();
    const response = await studio.streamStudioExport(owner, project.id);
    const html = await response.text();
    expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(html)));
    expect(html).toContain('<script type="text/plain"');
    expect(await prisma.studioExportCache.count({ where: { projectId: project.id } })).toBe(0);
    expect(existsSync(absPath(`studio-exports/${owner}/${project.id}`))).toBe(false);
    const estimate = await studio.estimateStudioExport(owner, project.id);
    expect(estimate.bytes).toBe(Buffer.byteLength(html));
  });
});
