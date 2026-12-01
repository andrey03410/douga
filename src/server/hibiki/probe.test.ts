import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import type { FakeHibiki } from "@/test/fake-hibiki";
import { enableHibiki, startHibikiLibrary } from "@/test/hibiki-fixture";
import { hibikiProbeOptions, resolveHibikiAssets, type HibikiBinding } from "./refs";

let fake: FakeHibiki;
let userId: string;
beforeAll(async () => {
  fake = await startHibikiLibrary();
  // A visual track the record no longer shows (replaced), still kept by Hibiki for its use mark.
  fake.tracks.set("tOld", { trackId: "tOld", fileId: "fV1", streamIndex: 0, revision: 0, duration: 3, owner: "local-login" });
  userId = (await prisma.user.create({ data: { email: `hibiki-probe-${randomUUID()}@test.local`, passwordHash: "x" } })).id;
});
afterAll(async () => {
  await fake.stop();
  await prisma.user.delete({ where: { id: userId } }).catch(() => {});
});
beforeEach(() => enableHibiki(fake));
afterEach(() => {
  vi.unstubAllEnvs();
  fake.slowPaths = null;
  hibikiProbeOptions.timeoutMs = 15_000;
});

const binding = (): HibikiBinding => ({ kind: "hibiki", itemId: "song", fileId: "fV1", stream: 0, trackId: "tOld", hash: fake.hash("fV1"), role: "video" });
const fileHits = () => fake.requests.filter((r) => r.path.startsWith("/internal/consumer/v1/files/fV1/")).length;

describe("probing a file Hibiki no longer describes", () => {
  it("probes once by signed URL and caches the result per file and hash", async () => {
    const before = fileHits();
    const first = await resolveHibikiAssets(userId, [["op", binding()]], "url");
    expect(first.diagnostics.map((d) => d.code)).toEqual(["HIBIKI_SOURCE_REPLACED"]);
    expect(first.manifest.op).toMatchObject({ kind: "video", hasAudio: false, width: 320, height: 240 });
    expect(first.manifest.op.durationSec).toBeGreaterThan(2);
    const probed = fileHits() - before;
    expect(probed).toBeGreaterThan(0);
    // HEAD + exactly one ffmpeg read (it may issue a couple of ranged GETs, never a second probe).
    expect(probed).toBeLessThanOrEqual(4);
    await resolveHibikiAssets(userId, [["op", binding()]], "url");
    expect(fileHits() - before).toBe(probed);
  });

  it("gives up after the timeout instead of hanging an evaluation", async () => {
    hibikiProbeOptions.timeoutMs = 200;
    fake.slowPaths = /\/files\/fV1\//;
    fake.delayMs = 3000;
    const b = { ...binding(), stream: 1 }; // not cached
    const started = Date.now();
    const result = await resolveHibikiAssets(userId, [["op", b]], "url");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result.diagnostics.map((d) => d.code)).toEqual(["HIBIKI_UNAVAILABLE"]);
  });
});
