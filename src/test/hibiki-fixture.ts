/** Real media bytes and a populated fake Hibiki library for integration tests. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ffmpeg from "ffmpeg-static";
import { vi } from "vitest";
import { startFakeHibiki, type FakeHibiki } from "./fake-hibiki";

export const HIBIKI_TEST_TOKEN = "hibiki-test-token-0123456789abcdef";
export const HIBIKI_TEST_LOGIN = "local-login";

let media: Record<string, Buffer> | null = null;
/** Generated once per process: two tones, a clip with sound and a silent visual. */
export function hibikiMedia() {
  if (media) return media;
  const dir = mkdtempSync(path.join(tmpdir(), "douga-hibiki-"));
  const run = (name: string, args: string[]) => {
    execFileSync(ffmpeg as unknown as string, ["-y", "-v", "error", ...args, path.join(dir, name)]);
    return readFileSync(path.join(dir, name));
  };
  try {
    media = {
      tone: run("tone.wav", ["-f", "lavfi", "-i", "sine=frequency=440:duration=4"]),
      full: run("full.wav", ["-f", "lavfi", "-i", "sine=frequency=660:duration=6"]),
      plain: run("plain.wav", ["-f", "lavfi", "-i", "sine=frequency=550:duration=3"]),
      clip: run("clip.mp4", [
        "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=3",
        "-f", "lavfi", "-i", "sine=frequency=330:duration=3",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      ]),
      visual: run("visual.mp4", [
        "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25:duration=3",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an",
      ]),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return media;
}

/**
 * song: audio with a visual track (stream 0 of `visual`); clip: video record with sound;
 * plain: audio without video. fA2 is a second file of song, unused until a replacement.
 */
export async function startHibikiLibrary(): Promise<FakeHibiki> {
  const m = hibikiMedia();
  const fake = await startFakeHibiki({ token: HIBIKI_TEST_TOKEN });
  const s = HIBIKI_TEST_LOGIN;
  fake.library(s);
  fake.addFile(s, { fileId: "fA1", sourceId: "sA1", data: m.tone, mime: "audio/wav", kind: "audio", duration: 4, hasAudio: true });
  fake.addFile(s, { fileId: "fA2", sourceId: "sA2", data: m.full, mime: "audio/wav", kind: "audio", duration: 6, hasAudio: true });
  fake.addFile(s, { fileId: "fA3", sourceId: "sA3", data: m.plain, mime: "audio/wav", kind: "audio", duration: 3, hasAudio: true });
  fake.addFile(s, { fileId: "fV1", sourceId: "sV1", data: m.clip, mime: "video/mp4", kind: "video", duration: 3, hasAudio: true, width: 320, height: 240 });
  fake.addFile(s, { fileId: "fV2", sourceId: "sV2", data: m.visual, mime: "video/mp4", kind: "video", duration: 3, hasAudio: false, width: 320, height: 240 });
  const tags = [
    { id: "anime", name: "Аниме", group: "source" as const, parentIds: [] },
    { id: "a1", name: "A-1 Pictures", group: "source" as const, parentIds: ["anime"] },
  ];
  fake.addItem(s, {
    id: "song", title: "Opening TV", kind: "audio", duration: 4, voices: ["female"], performance: "vocal",
    tags, sourcePath: ["Аниме", "A-1 Pictures", "ALDNOAH.ZERO"], artists: ["Singer"],
    preferredFileId: "fA1", fileIds: ["fA1"],
    visual: { trackId: "t1", fileId: "fV2", streamIndex: 0, revision: 1, duration: 3, width: 320, height: 240 },
    artwork: Buffer.from("89504e470d0a1a0a", "hex"),
  });
  fake.addItem(s, { id: "clip", title: "Clip", kind: "video", duration: 3, preferredFileId: "fV1", fileIds: ["fV1"], visual: null });
  fake.addItem(s, { id: "plain", title: "Plain OST", kind: "audio", duration: 3, performance: "ost", preferredFileId: "fA3", fileIds: ["fA3"], visual: null });
  fake.library(s).playlists.push({ id: "pl1", title: "Tsundere", itemIds: ["song", "plain"], manual: true });
  return fake;
}

export function enableHibiki(fake: FakeHibiki) {
  vi.stubEnv("KANAME_ENABLED", "");
  vi.stubEnv("HIBIKI_URL", fake.url);
  vi.stubEnv("HIBIKI_SERVICE_TOKEN", HIBIKI_TEST_TOKEN);
  vi.stubEnv("HIBIKI_LOCAL_LOGIN", HIBIKI_TEST_LOGIN);
  vi.stubEnv("DOUGA_PUBLIC_URL", "http://douga.test");
}
