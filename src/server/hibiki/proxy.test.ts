import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import type { FakeHibiki } from "@/test/fake-hibiki";
import { enableHibiki, hibikiMedia, startHibikiLibrary } from "@/test/hibiki-fixture";
import { hibikiMediaResponse } from "./http";

let fake: FakeHibiki;
let userId: string;
const req = (headers: Record<string, string> = {}, method = "GET") =>
  new Request("http://douga.test/api/hibiki/files/fA1", { method, headers });

beforeAll(async () => {
  fake = await startHibikiLibrary();
  userId = (await prisma.user.create({ data: { email: `hibiki-proxy-${randomUUID()}@test.local`, passwordHash: "x" } })).id;
});
afterAll(async () => {
  await fake.stop();
  await prisma.user.delete({ where: { id: userId } }).catch(() => {});
});
beforeEach(() => enableHibiki(fake));
afterEach(() => vi.unstubAllEnvs());

describe("Hibiki media proxy", () => {
  it("passes Range, HEAD and If-None-Match through and streams the body", async () => {
    const tone = hibikiMedia().tone;
    const ranged = await hibikiMediaResponse(req({ range: "bytes=4-7" }), userId, { fileId: "fA1" });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe(`bytes 4-7/${tone.length}`);
    expect(ranged.headers.get("content-length")).toBe("4");
    expect(ranged.headers.get("accept-ranges")).toBe("bytes");
    expect(ranged.headers.get("content-type")).toBe("audio/wav");
    expect(ranged.headers.get("cache-control")).toContain("private");
    expect(Buffer.from(await ranged.arrayBuffer())).toEqual(tone.subarray(4, 8));
    const etag = `"${fake.hash("fA1")}"`;
    const head = await hibikiMediaResponse(req({}, "HEAD"), userId, { fileId: "fA1" });
    expect(head.status).toBe(200);
    expect(head.headers.get("etag")).toBe(etag);
    expect(head.headers.get("content-length")).toBe(String(tone.length));
    expect((await hibikiMediaResponse(req({ "if-none-match": etag }), userId, { fileId: "fA1" })).status).toBe(304);
    const stream = await hibikiMediaResponse(req(), userId, { fileId: "fV2", stream: 0 });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toBe("video/mp4");
    expect((await hibikiMediaResponse(req(), userId, { fileId: "nope" })).status).toBe(404);
    const art = await hibikiMediaResponse(req(), userId, { itemId: "song", size: "thumb" });
    expect(art.status).toBe(200);
    expect(art.headers.get("content-type")).toBe("image/png");
  });

  it("answers 403 for an account without a Hibiki identity and 404 while disabled", async () => {
    vi.stubEnv("KANAME_ENABLED", "1");
    vi.stubEnv("KANAME_OIDC_ISSUER", "https://id.fixture/proxy");
    expect((await hibikiMediaResponse(req(), userId, { fileId: "fA1" })).status).toBe(403);
    vi.stubEnv("KANAME_ENABLED", "");
    vi.stubEnv("HIBIKI_URL", "");
    expect((await hibikiMediaResponse(req(), userId, { fileId: "fA1" })).status).toBe(404);
  });

  it("passes only media content types and asks Hibiki for unencoded bytes", async () => {
    fake.addFile("local-login", { fileId: "fSvg", sourceId: "x", data: Buffer.from("<svg/>"), mime: "image/svg+xml", kind: "audio", duration: 1, hasAudio: true });
    fake.addFile("local-login", { fileId: "fHtml", sourceId: "y", data: Buffer.from("<b>"), mime: "text/html", kind: "audio", duration: 1, hasAudio: true });
    try {
      for (const fileId of ["fSvg", "fHtml"]) {
        const response = await hibikiMediaResponse(req(), userId, { fileId });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("application/octet-stream");
      }
      const audio = await hibikiMediaResponse(req(), userId, { fileId: "fA1" });
      expect(audio.headers.get("content-type")).toBe("audio/wav");
      expect(fake.requests.at(-1)!.headers["accept-encoding"]).toBe("identity");
    } finally {
      fake.files.delete("fSvg");
      fake.files.delete("fHtml");
    }
  });
});

