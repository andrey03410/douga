import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { FakeHibiki, startFakeHibiki } from "@/test/fake-hibiki";
import { hibikiConfig, hibikiEnabled } from "./config";
import { hibikiSignature, signedFileUrl } from "./sign";
import { hibikiClient, hibikiClientOptions, hibikiSubject } from "./client";

const TOKEN = "hibiki-test-token-0123456789abcdef";
let fake: FakeHibiki;
let userId: string;

beforeAll(async () => {
  fake = await startFakeHibiki({ token: TOKEN });
  fake.library("local-login");
  fake.addFile("local-login", { fileId: "f1", sourceId: "s1", data: Buffer.from("0123456789"), mime: "audio/mpeg", kind: "audio", duration: 90, hasAudio: true });
  fake.addItem("local-login", { id: "i1", title: "Opening", kind: "audio", duration: 90, preferredFileId: "f1", fileIds: ["f1"], visual: null });
  userId = (await prisma.user.create({ data: { email: `hibiki-client-${randomUUID()}@test.local`, passwordHash: "x" } })).id;
});
afterAll(async () => {
  await fake.stop();
  await prisma.user.delete({ where: { id: userId } }).catch(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  fake.mode = "ok";
  hibikiClientOptions.timeoutMs = 5000;
});
function enable() {
  vi.stubEnv("KANAME_ENABLED", "");
  vi.stubEnv("HIBIKI_URL", fake.url + "/");
  vi.stubEnv("HIBIKI_SERVICE_TOKEN", TOKEN);
  vi.stubEnv("HIBIKI_LOCAL_LOGIN", "local-login");
}

describe("Hibiki config", () => {
  it("is disabled without URL or token, and without an identity source", () => {
    vi.stubEnv("KANAME_ENABLED", "");
    vi.stubEnv("HIBIKI_URL", "");
    vi.stubEnv("HIBIKI_SERVICE_TOKEN", TOKEN);
    vi.stubEnv("HIBIKI_LOCAL_LOGIN", "local-login");
    expect(hibikiEnabled()).toBe(false);
    vi.stubEnv("HIBIKI_URL", fake.url);
    vi.stubEnv("HIBIKI_SERVICE_TOKEN", "");
    expect(hibikiEnabled()).toBe(false);
    vi.stubEnv("HIBIKI_SERVICE_TOKEN", TOKEN);
    vi.stubEnv("HIBIKI_LOCAL_LOGIN", "");
    expect(hibikiEnabled()).toBe(false);
    vi.stubEnv("HIBIKI_LOCAL_LOGIN", "local-login");
    expect(hibikiEnabled()).toBe(true);
    expect(hibikiConfig()!.url).toBe(fake.url);
  });

  it("refuses calls while disabled", async () => {
    vi.stubEnv("HIBIKI_URL", "");
    await expect(hibikiSubject(userId)).rejects.toMatchObject({ code: "HIBIKI_DISABLED" });
  });
});

describe("signed file URL", () => {
  it("matches the contract reference vector", () => {
    expect(
      hibikiSignature(TOKEN, "douga", "kaname-sub-1", "/internal/consumer/v1/files/file_A1/stream/0", 1767225600),
    ).toBe("DZSX6bKTG-s0H7rEeL24inS4zNTN0BYQRznJe7yLrNU");
  });

  it("is accepted by Hibiki with Range, and expires in 6 h", async () => {
    enable();
    const now = Date.now();
    const url = new URL(signedFileUrl("local-login", "f1", undefined, { now }));
    expect(url.pathname).toBe("/internal/consumer/v1/files/f1");
    expect(url.searchParams.get("c")).toBe("douga");
    expect(Number(url.searchParams.get("e"))).toBe(Math.floor(now / 1000) + 6 * 3600);
    const response = await fetch(url, { headers: { range: "bytes=2-4" } });
    expect(response.status).toBe(206);
    expect(await response.text()).toBe("234");
    const stream = new URL(signedFileUrl("local-login", "f1", 0));
    expect(stream.pathname).toBe("/internal/consumer/v1/files/f1/stream/0");
    expect((await fetch(stream, { method: "HEAD" })).status).toBe(200);
    url.searchParams.set("s", "other");
    expect((await fetch(url)).status).toBe(401);
  });
});

describe("subject", () => {
  it("uses the local login without Kaname and the Kaname subject with it", async () => {
    enable();
    expect(await hibikiSubject(userId)).toBe("local-login");
    vi.stubEnv("KANAME_ENABLED", "1");
    vi.stubEnv("KANAME_OIDC_ISSUER", "https://id.fixture/hibiki");
    await expect(hibikiSubject(userId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await prisma.kanameIdentity.create({ data: { userId, issuer: "https://id.fixture/hibiki", subject: "kaname-sub-1", login: "andrey" } });
    try {
      expect(await hibikiSubject(userId)).toBe("kaname-sub-1");
    } finally {
      await prisma.kanameIdentity.delete({ where: { userId } });
    }
  });
});

describe("JSON client", () => {
  it("sends the service token and subject and parses items", async () => {
    enable();
    const client = hibikiClient("local-login");
    const { items, missing } = await client.items(["i1", "nope"]);
    expect(items.map((i) => i.id)).toEqual(["i1"]);
    expect(items[0].preferred?.hash).toBe(fake.hash("f1"));
    expect(missing).toEqual(["nope"]);
    const last = fake.requests.at(-1)!;
    expect(last.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(last.headers["x-kaname-subject"]).toBe("local-login");
    expect((await client.search({ query: "open" })).items).toHaveLength(1);
  });

  it("maps an outage, a denied subject and a timeout to HIBIKI_UNAVAILABLE", async () => {
    enable();
    fake.mode = "down";
    await expect(hibikiClient("local-login").tags()).rejects.toMatchObject({ code: "HIBIKI_UNAVAILABLE" });
    fake.mode = "ok";
    await expect(hibikiClient("stranger").tags()).rejects.toMatchObject({ code: "HIBIKI_UNAVAILABLE" });
    fake.mode = "slow";
    fake.delayMs = 300;
    hibikiClientOptions.timeoutMs = 50;
    await expect(hibikiClient("local-login").tags()).rejects.toMatchObject({ code: "HIBIKI_UNAVAILABLE" });
  });

  it("rejects a malformed answer", async () => {
    enable();
    vi.stubEnv("HIBIKI_URL", fake.url + "/broken");
    await expect(hibikiClient("local-login").tags()).rejects.toMatchObject({ code: "HIBIKI_UNAVAILABLE" });
  });
});
