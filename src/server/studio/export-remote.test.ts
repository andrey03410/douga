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
