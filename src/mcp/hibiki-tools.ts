import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Actor } from "./actor";
import { kanameEnabled, recordActivity } from "@/server/kaname";
import { actor as freshActor } from "@/server/studio/shared";
import { StudioError } from "@/server/studio/errors";
import { hibikiClient, hibikiItems, hibikiSubject } from "@/server/hibiki/client";
import { hibikiSearchSchema, type ConsumerItem } from "@/server/hibiki/schemas";
import {
  checkStudioHibikiRefs,
  updateStudioHibikiRefs,
  updateStudioHibikiRefsSchema,
} from "@/server/hibiki/project-refs";

export const HIBIKI_TOOL_NAMES = [
  "hibiki_search",
  "hibiki_items",
  "hibiki_tags",
  "hibiki_playlists",
  "hibiki_playlist_items",
  "hibiki_refs_check",
  "hibiki_refs_update",
] as const;

/** Shown at initialize only when the integration is configured. */
export const HIBIKI_INSTRUCTIONS =
  "Hibiki: медиатека участника по ссылке, без копий. Подбор по разметке (студии, эпизоды, голос, плейлисты) — через MCP Hibiki или hibiki_search/hibiki_items; в video_content_set передавай hibiki:<id> (роль по полю) или hibiki:<id>:visual|:sound. Перед рендером hibiki_refs_check; заменённые источники — hibiki_refs_update.";

/** Compact record for the agent, with the short-form refs it can paste. */
export function hibikiItemView(item: ConsumerItem) {
  const sound = item.preferred && item.preferred.hasAudio !== false ? `hibiki:${item.id}:sound` : null;
  const visual = item.visual || item.preferred?.kind === "video" ? `hibiki:${item.id}:visual` : null;
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    durationSec: item.duration,
    performance: item.performance,
    voices: item.voices,
    sourcePath: item.sourcePath,
    artists: item.artists,
    extras: item.extras,
    tags: item.tags.map((t) => ({ id: t.id, name: t.name, group: t.group })),
    favorite: item.favorite,
    playable: item.playable,
    visual: item.visual ? { durationSec: item.visual.duration, width: item.visual.width, height: item.visual.height } : null,
    refs: { sound, visual },
  };
}

const text = (data: unknown): CallToolResult => ({
  structuredContent: data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : { data },
  content: [{ type: "text", text: JSON.stringify(data) }],
});
function failure(e: unknown): CallToolResult {
  const error =
    e instanceof z.ZodError
      ? { code: "SCHEMA_INVALID", issues: e.issues.map((i) => ({ path: i.path, code: i.code, message: i.message })) }
      : e instanceof StudioError
        ? { code: e.code, diagnostics: e.diagnostics }
        : { code: "OPERATION_FAILED" };
  return { ...text({ error }), isError: true };
}

const projectId = z.string().min(1).max(200);

/** Registered only when Hibiki is configured (see createMcpServer). */
export function registerHibikiTools(server: McpServer, actor: Actor): void {
  const uid = actor.userId;
  function register<S extends z.ZodObject<z.ZodRawShape>>(name: string, description: string, schema: S, fn: (input: z.infer<S>) => Promise<unknown>) {
    server.registerTool(name, { description, inputSchema: schema.strict() }, async (args) => {
      try {
        await freshActor(uid);
        if (kanameEnabled()) await recordActivity(uid);
        return text(await fn(schema.strict().parse(args)));
      } catch (e) {
        return failure(e);
      }
    });
  }
  const client = async () => hibikiClient(await hibikiSubject(uid));

  register(
    "hibiki_search",
    "Search the actor's Hibiki library (read-only): query, kind audio|video, tagIds with tagMode and/or a tagId subtree (e.g. a studio under «Аниме»), performanceFilter ost|vocal|male|female, needsClassification, sort, cursor, limit ≤ 200. Items carry refs.sound/refs.visual to pass to video_content_set. → {items, nextCursor}",
    hibikiSearchSchema,
    async (input) => {
      const page = await (await client()).search(input);
      return { items: page.items.map(hibikiItemView), nextCursor: page.nextCursor };
    },
  );
  register(
    "hibiki_items",
    "Check Hibiki records in one batch (≤ 200 ids): duration, video, visual track, playability, tags. → {items, missing}",
    z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(200) }),
    async ({ ids }) => {
      const { items, missing } = await hibikiItems(await hibikiSubject(uid), ids);
      return { items: items.map(hibikiItemView), missing };
    },
  );
  register("hibiki_tags", "All active Hibiki tags of the actor with groups and parents (source tree: Аниме → студия → тайтл). → {tags}", z.object({}), async () =>
    (await client()).tags());
  register("hibiki_playlists", "The actor's Hibiki playlists. → {playlists:[{id,title,trackCount,manual}]}", z.object({}), async () =>
    (await client()).playlists());
  register(
    "hibiki_playlist_items",
    "Records of one Hibiki playlist, by its rules. → {playlist, items, total, nextOffset}",
    z.object({ playlistId: z.string().min(1).max(200), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(200).default(50) }),
    async ({ playlistId, offset, limit }) => {
      const page = await (await client()).playlistItems(playlistId, offset, limit);
      return { ...page, items: page.items.map(hibikiItemView) };
    },
  );
  register(
    "hibiki_refs_check",
    "State of every Hibiki link in a project draft: ok | replaced (Hibiki has a new main source; the video keeps the pinned file) | missing (deleted in Hibiki; final render is blocked) | unavailable. Also resends pending use marks. → {refs, summary, version}",
    z.object({ projectId }),
    async ({ projectId }) => checkStudioHibikiRefs(uid, projectId),
  );
  register(
    "hibiki_refs_update",
    "Repoint replaced Hibiki links of the draft to the record's current source (all, or keys). The active snippet is re-analysed for the new bytes. Optional expectedVersion (CAS). → {updated, skipped, project}",
    updateStudioHibikiRefsSchema.extend({ projectId }),
    async ({ projectId, ...input }) => updateStudioHibikiRefs(uid, projectId, input),
  );
}
