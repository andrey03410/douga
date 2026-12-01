import type { Settings, VideoDocument, VideoNode } from "./types";
/** Includes unused declared bindings: drafts/history must protect those assets too. */
export function collectVideoAssetKeys(document: VideoDocument): string[] {
  const keys = new Set(Object.keys(document.bindings));
  const add = (key: string | null | undefined) => {
    if (key && !key.startsWith("$")) keys.add(key);
  };
  const settings = (value: Settings | undefined) => {
    add(value?.picker?.tick);
    add(value?.backdrop?.asset);
  };
  const nodes = (items: VideoNode[]) =>
    items.forEach((node) => {
      if (node.type === "container") nodes(node.children);
      if (
        node.type === "image" ||
        node.type === "video" ||
        node.type === "audio"
      )
        add(node.asset);
    });
  settings(document.settings);
  Object.values(document.formatSettings ?? {}).forEach(settings);
  document.source.participants.forEach((p) => {
    add(p.media?.visual);
    add(p.media?.audio);
    settings(p.settings);
  });
  document.source.rounds.forEach((r) => {
    add(r.background);
    add(r.music);
    settings(r.settings);
    r.cards.forEach((c) => settings(c.settings));
    r.groups?.forEach((g) => settings(g.settings));
  });
  document.source.segments?.forEach((s) => add(s.poster));
  document.segments?.forEach((s) => {
    add(s.poster);
    settings(s.settings);
    s.audio?.playlist?.tracks.forEach(add);
    s.audio?.cues?.forEach((c) => add(c.asset));
  });
  [
    ...document.scenes,
    ...(document.segments ?? []).flatMap((s) => s.scenes),
  ].forEach((s) => {
    s.board?.slots.forEach((slot) => {
      add(slot.image);
      add(slot.backgroundAsset);
      add(slot.sound);
    });
    s.board?.rounds.forEach((r) => r.actions.forEach((a) => add(a.sound)));
    add(s.background);
    settings(s.settings);
    nodes(s.nodes);
  });
  document.audio?.playlist?.tracks.forEach(add);
  document.audio?.cues?.forEach((c) => add(c.asset));
  return [...keys].sort();
}

export type VideoAssetUse = "sound" | "video";
/**
 * Task 39: only the keys the document actually uses, with how it uses them.
 * `$participant.*` / `$segment.poster` tokens resolve to participant and segment media,
 * which are counted directly. Unused declared bindings are left out.
 */
export function collectVideoAssetUses(document: VideoDocument): Map<string, Set<VideoAssetUse>> {
  const uses = new Map<string, Set<VideoAssetUse>>();
  const add = (key: string | null | undefined, use: VideoAssetUse) => {
    if (!key || key.startsWith("$")) return;
    if (!uses.has(key)) uses.set(key, new Set());
    uses.get(key)!.add(use);
  };
  const settings = (value: Settings | undefined) => {
    add(value?.picker?.tick, "sound");
    add(value?.backdrop?.asset, "video");
  };
  const nodes = (items: VideoNode[]) =>
    items.forEach((node) => {
      if (node.type === "container") nodes(node.children);
      if (node.type === "image" || node.type === "video") add(node.asset, "video");
      if (node.type === "audio") add(node.asset, "sound");
    });
  settings(document.settings);
  Object.values(document.formatSettings ?? {}).forEach(settings);
  document.source.participants.forEach((p) => {
    add(p.media?.visual, "video");
    add(p.media?.audio, "sound");
    settings(p.settings);
  });
  document.source.rounds.forEach((r) => {
    add(r.background, "video");
    add(r.music, "sound");
    settings(r.settings);
    r.cards.forEach((c) => settings(c.settings));
    r.groups?.forEach((g) => settings(g.settings));
  });
  document.source.segments?.forEach((s) => add(s.poster, "video"));
  document.segments?.forEach((s) => {
    add(s.poster, "video");
    settings(s.settings);
    s.audio?.playlist?.tracks.forEach((t) => add(t, "sound"));
    s.audio?.cues?.forEach((c) => add(c.asset, "sound"));
  });
  [...document.scenes, ...(document.segments ?? []).flatMap((s) => s.scenes)].forEach((s) => {
    s.board?.slots.forEach((slot) => {
      add(slot.image, "video");
      add(slot.backgroundAsset, "video");
      add(slot.sound, "sound");
    });
    s.board?.rounds.forEach((r) => r.actions.forEach((a) => add(a.sound, "sound")));
    add(s.background, "video");
    settings(s.settings);
    nodes(s.nodes);
  });
  document.audio?.playlist?.tracks.forEach((t) => add(t, "sound"));
  document.audio?.cues?.forEach((c) => add(c.asset, "sound"));
  return uses;
}
