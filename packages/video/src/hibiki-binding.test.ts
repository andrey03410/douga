import { describe, expect, it } from "vitest";
import { compileVideo, createVideoDocument, parseVideoDocument, type AssetManifest } from "./index";

const HASH = "a".repeat(64);
const top = () =>
  createVideoDocument({
    kind: "top",
    participants: [{ id: "p", label: "Opening", rank: 1 }],
  });
const manifest = (id = "item-1", hash = HASH): AssetManifest => ({
  op: { id, kind: "video", src: "/api/hibiki/files/f1?stream=0", durationSec: 30, hasAudio: false, hash },
});

describe("hibiki binding", () => {
  it("accepts a pinned Hibiki file and a video-only stream of a visual track", () => {
    const d = top();
    d.bindings.op = { kind: "hibiki", itemId: "item-1", fileId: "f1", stream: 0, trackId: "t1", hash: HASH };
    d.bindings.song = { kind: "hibiki", itemId: "item-1", fileId: "f2", hash: "b".repeat(64) };
    expect(parseVideoDocument(d).bindings.op).toMatchObject({ kind: "hibiki", stream: 0 });
    d.source.participants[0].media = { visual: "op" };
    const result = compileVideo(d, manifest());
    expect(result.diagnostics.filter((x) => x.severity === "error")).toEqual([]);
  });

  it("requires the hash, a valid stream and no unknown fields", () => {
    const d = top();
    for (const binding of [
      { kind: "hibiki", itemId: "item-1", fileId: "f1" },
      { kind: "hibiki", itemId: "item-1", fileId: "f1", hash: "nothex" },
      { kind: "hibiki", itemId: "item-1", fileId: "f1", hash: HASH, stream: -1 },
      { kind: "hibiki", itemId: "item-1", fileId: "f1", hash: HASH, src: "http://x" },
      { kind: "hibiki", itemId: "item-1", fileId: "../f1", hash: HASH },
      { kind: "hibiki", itemId: "item 1", fileId: "f1", hash: HASH },
      { kind: "hibiki", itemId: "item-1", fileId: "f1?x=1", hash: HASH },
      { kind: "hibiki", itemId: "item-1", fileId: "f1", trackId: "t/1", hash: HASH },
      { kind: "hibiki", itemId: "i".repeat(201), fileId: "f1", hash: HASH },
    ]) {
      (d.bindings as Record<string, unknown>).op = binding;
      expect(() => parseVideoDocument(d)).toThrow();
    }
  });

  it("refuses a manifest of another item or other bytes", () => {
    const d = top();
    d.bindings.op = { kind: "hibiki", itemId: "item-1", fileId: "f1", hash: HASH };
    d.source.participants[0].media = { visual: "op" };
    expect(compileVideo(d, manifest("item-2")).diagnostics[0].code).toBe("ASSET_ID_MISMATCH");
    expect(compileVideo(d, manifest("item-1", "c".repeat(64))).diagnostics[0].code).toBe("ASSET_HASH_MISMATCH");
  });
});

describe("asset uses", () => {
  it("lists only keys the document uses, with their role, and accepts a stored role", async () => {
    const { collectVideoAssetUses } = await import("./index");
    const d = top();
    d.bindings.song = { kind: "hibiki", itemId: "i", fileId: "f", hash: HASH, role: "sound" };
    d.bindings.op = { kind: "hibiki", itemId: "i", fileId: "v", hash: HASH, role: "video" };
    d.bindings.orphan = { kind: "hibiki", itemId: "i", fileId: "o", hash: HASH };
    d.source.participants[0].media = { audio: "song", visual: "op" };
    expect(parseVideoDocument(d).bindings.song).toMatchObject({ role: "sound" });
    const uses = collectVideoAssetUses(d);
    expect([...uses.get("song")!]).toEqual(["sound"]);
    expect([...uses.get("op")!]).toEqual(["video"]);
    expect(uses.has("orphan")).toBe(false);
  });
});
