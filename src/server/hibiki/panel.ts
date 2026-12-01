import "server-only";
import { StudioError } from "@/server/studio/errors";
import { actor } from "@/server/studio/shared";
import { requireHibikiConfig } from "./config";
import { hibikiClient, hibikiSubject } from "./client";
import { hibikiProxyUrl } from "./files";
import { bindingForItem, type HibikiBinding, type HibikiRole } from "./refs";
import type { ConsumerItem } from "./schemas";

export interface HibikiPanelItem {
  id: string;
  title: string;
  kind: "audio" | "video";
  durationSec: number | null;
  sourcePath: string[];
  artists: string[];
  voices: string[];
  performance: string;
  hasVisual: boolean;
  artworkUrl: string | null;
  previewUrl: string | null;
  visualPreviewUrl: string | null;
  bindings: { sound: HibikiBinding | null; visual: HibikiBinding | null };
}

function binding(item: ConsumerItem, role: HibikiRole) {
  try {
    return bindingForItem(item, role);
  } catch {
    return null;
  }
}

export function panelItem(item: ConsumerItem): HibikiPanelItem {
  const sound = binding(item, "sound"), visual = binding(item, "visual");
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    durationSec: item.duration,
    sourcePath: item.sourcePath,
    artists: item.artists,
    voices: item.voices,
    performance: item.performance,
    hasVisual: !!item.visual,
    artworkUrl: item.artworkPath ? `/api/hibiki/items/${encodeURIComponent(item.id)}/artwork?size=thumb` : null,
    previewUrl: item.preferred ? hibikiProxyUrl(item.preferred.fileId) : null,
    visualPreviewUrl: visual ? hibikiProxyUrl(visual.fileId, visual.stream) : null,
    bindings: { sound, visual },
  };
}

/** The «Hibiki» tab of the studio Media panel (tech T08). */
export async function searchHibikiPanel(userId: string, input: { query?: string; kind?: string; cursor?: string }) {
  await actor(userId);
  const config = requireHibikiConfig();
  const kind = input.kind === "audio" || input.kind === "video" ? input.kind : "";
  if (input.query && input.query.length > 500) throw new StudioError("INVALID_INPUT");
  const page = await hibikiClient(await hibikiSubject(userId)).search({
    query: input.query ?? "",
    kind,
    limit: 30,
    ...(input.cursor ? { cursor: input.cursor } : {}),
  });
  return {
    items: page.items.map(panelItem),
    nextCursor: page.nextCursor,
    /** Link to the Hibiki site, when HIBIKI_PUBLIC_URL is set. */
    hibikiUrl: config.publicUrl ?? null,
  };
}
