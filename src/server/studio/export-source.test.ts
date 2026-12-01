import { expect, it } from "vitest";
import { exportSourceFor } from "./export-slice";
import type { StudioFile } from "./types";

const H = "a".repeat(64);
const stream: StudioFile = { path: "hibiki/f/0", hash: H, bytes: 1, remote: { provider: "hibiki", itemId: "i", fileId: "f", stream: 0, mime: "video/mp4" } };
const whole: StudioFile = { path: "hibiki/f", hash: H, bytes: 1, remote: { provider: "hibiki", itemId: "i", fileId: "f", mime: "video/mp4" } };

it("prefers the whole file over a video-only stream of the same bytes", () => {
  expect(exportSourceFor({ v: stream, s: whole }, H)).toBe(whole);
  expect(exportSourceFor({ s: whole, v: stream }, H)).toBe(whole);
  expect(exportSourceFor({ v: stream }, H)).toBe(stream);
  expect(exportSourceFor({ v: stream }, "b".repeat(64))).toBeNull();
});
