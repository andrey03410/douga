import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { removePath } from "@/lib/storage";
import { createVideoDocument } from "@douga/video";
import * as studio from "@/server/studio";
import { studioHttp } from "@/server/studio/http";
import { settleHibikiUses } from "@/server/hibiki/uses";
import type { FakeHibiki } from "@/test/fake-hibiki";
import { enableHibiki, startHibikiLibrary } from "@/test/hibiki-fixture";

const session = vi.hoisted(() => ({ id: "" }));
vi.mock("@/auth", () => ({
  requireUser: async () => {
    if (!session.id) throw Error("UNAUTHENTICATED");
    return { id: session.id, email: "test@example.com", role: "admin" };
  },
}));
const request = (path: string, method = "GET", body?: unknown) =>
  studioHttp(new Request(`http://localhost/api/studio/${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));

let fake: FakeHibiki;
let owner: string;
beforeAll(async () => {
  fake = await startHibikiLibrary();
  owner = (await prisma.user.create({ data: { email: `hibiki-http-${randomUUID()}@test.local`, passwordHash: "x" } })).id;
  session.id = owner;
});
afterAll(async () => {
  for (const row of await studio.listStudioProjects(owner).catch(() => [])) await studio.deleteStudioProject(owner, row.id).catch(() => {});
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
});

it("searches Hibiki for the Media panel with artwork and preview URLs", async () => {
  const response = await request("hibiki/search?q=open&kind=audio");
  expect(response.status).toBe(200);
  const page = await response.json();
  expect(page.items).toEqual([
    expect.objectContaining({
      id: "song",
      title: "Opening TV",
      artworkUrl: "/api/hibiki/items/song/artwork?size=thumb",
      previewUrl: "/api/hibiki/files/fA1",
      visualPreviewUrl: "/api/hibiki/files/fV2?stream=0",
      bindings: {
        sound: { kind: "hibiki", itemId: "song", fileId: "fA1", hash: fake.hash("fA1"), role: "sound" },
        visual: { kind: "hibiki", itemId: "song", fileId: "fV2", stream: 0, trackId: "t1", hash: fake.hash("fV2"), role: "video" },
      },
    }),
  ]);
  expect(fake.requests.at(-1)!.body).toMatchObject({ query: "open", kind: "audio" });
  fake.mode = "down";
  expect((await request("hibiki/search?q=x")).status).toBe(503);
  vi.stubEnv("HIBIKI_URL", "");
  expect((await request("hibiki/search?q=x")).status).toBe(404);
});

it("checks and updates the project's links over HTTP", async () => {
  const created = await studio.createStudioProject(owner, {
    document: createVideoDocument({ kind: "top", participants: [{ id: "p1", label: "x", rank: 1 }] }),
  });
  const draft = await studio.setStudioContent(owner, created.id, {
    expectedVersion: created.version,
    content: { kind: "top", mode: "merge", participants: [{ id: "p1", label: "x", rank: 1, audioAssetId: "hibiki:song" }] },
  });
  const song = fake.library("local-login").items.get("song")!;
  song.fileIds.push("fA2");
  song.preferredFileId = "fA2";
  try {
    const checked = await (await request(`projects/${created.id}/hibiki/refs`, "POST", {})).json();
    expect(checked.refs).toEqual([expect.objectContaining({ status: "replaced", title: "Opening TV" })]);
    const conflict = await request(`projects/${created.id}/hibiki/refs/update`, "POST", { expectedVersion: draft.version - 1 });
    expect(conflict.status).toBe(409);
    const updated = await request(`projects/${created.id}/hibiki/refs/update`, "POST", { expectedVersion: draft.version });
    expect(updated.status).toBe(200);
    expect((await updated.json()).updated).toHaveLength(1);
  } finally {
    song.preferredFileId = "fA1";
    song.fileIds = ["fA1"];
  }
});
