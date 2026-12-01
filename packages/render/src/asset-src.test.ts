import { expect, it } from "vitest";
import { resolveAsset } from "./StudioVideo";

it("static mode keeps signed http(s) sources and maps the rest to publicDir", () => {
  const signed = "http://hibiki:8790/internal/consumer/v1/files/f1?c=douga&s=x&e=1&g=y";
  expect(resolveAsset(signed, "static")).toBe(signed);
  expect(resolveAsset("HTTPS://h.test/a.mp4", "static")).toBe("HTTPS://h.test/a.mp4");
  expect(resolveAsset("abc.wav", "static")).not.toBe("abc.wav");
  expect(resolveAsset("abc.wav", "static")).toContain("abc.wav");
  expect(resolveAsset("/api/hibiki/files/f1", "url")).toBe("/api/hibiki/files/f1");
});
