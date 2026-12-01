import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { FakeHibiki } from "@/test/fake-hibiki";
import { enableHibiki, hibikiMedia, startHibikiLibrary } from "@/test/hibiki-fixture";
import { signedFileUrl } from "@/server/hibiki/sign";
import { remoteExportAsset } from "./export-slice";

let fake: FakeHibiki;
beforeAll(async () => {
  fake = await startHibikiLibrary();
});
afterAll(() => fake.stop());
beforeEach(() => enableHibiki(fake));
afterEach(() => {
  vi.unstubAllEnvs();
  fake.omitLength = false;
});

const file = { path: "hibiki/fA1", hash: "x", bytes: 1, remote: { provider: "hibiki" as const, itemId: "song", fileId: "fA1", mime: "audio/wav" } };

it("takes the exact size of a whole Hibiki file even without content-length on HEAD", async () => {
  const size = hibikiMedia().tone.length;
  expect((await remoteExportAsset("a", signedFileUrl("local-login", "fA1"), file)).bytes).toBe(size);
  fake.omitLength = true;
  expect((await remoteExportAsset("a", signedFileUrl("local-login", "fA1"), file)).bytes).toBe(size);
});

it("refuses a file whose size cannot be known", async () => {
  await expect(remoteExportAsset("a", signedFileUrl("local-login", "gone"), file)).rejects.toMatchObject({ code: "ASSET_FILE_MISSING" });
});

it("never logs the signed URL of a failed cut", async () => {
  const { remoteExportCut } = await import("./export-slice");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const temp = await mkdtemp(path.join(os.tmpdir(), "douga-cut-"));
  const logged: unknown[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(...args));
  const url = signedFileUrl("local-login", "gone");
  const signature = new URL(url).searchParams.get("g")!;
  try {
    await expect(
      remoteExportCut("a", url, { id: "a", sourceId: "a", startFrame: 0, endFrame: 30, role: "audio" } as never, 30, temp),
    ).rejects.toMatchObject({ code: "EXPORT_SLICE_FAILED" });
  } finally {
    spy.mockRestore();
    await rm(temp, { recursive: true, force: true });
  }
  expect(logged.length).toBeGreaterThan(0);
  const text = logged.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join("\n");
  expect(text).toContain("/internal/consumer/v1/files/gone");
  expect(signature.length).toBeGreaterThan(20);
  expect(text).not.toContain(signature);
  expect(text).not.toContain("local-login");
});
