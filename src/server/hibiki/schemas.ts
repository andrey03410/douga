import { z } from "zod";

/** Copies of the Hibiki 31 contract DTOs. Unknown extra fields are tolerated. */
const finite = z.number().finite();
export const consumerFileSchema = z.object({
  sourceId: z.string(),
  fileId: z.string().min(1),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  mime: z.string(),
  kind: z.enum(["audio", "video"]),
  bytes: finite.nonnegative(),
  duration: finite.nullable(),
  hasAudio: z.boolean().nullable(),
  width: finite.optional(),
  height: finite.optional(),
  quality: z.object({ label: z.string(), class: z.string(), format: z.string() }).nullable().optional(),
});
export const consumerVisualSchema = z.object({
  trackId: z.string().min(1),
  fileId: z.string().min(1),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  streamIndex: z.number().int().nonnegative().nullable(),
  revision: finite,
  duration: finite,
  width: finite.optional(),
  height: finite.optional(),
});
export const consumerTagSchema = z.object({
  id: z.string(),
  name: z.string(),
  group: z.enum(["source", "artist", "genre", "mood", "extra"]),
  parentIds: z.array(z.string()).default([]),
});
export const consumerItemSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  kind: z.enum(["audio", "video"]),
  duration: finite.nullable(),
  performance: z.enum(["unknown", "ost", "vocal"]).catch("unknown"),
  voices: z.array(z.enum(["male", "female"])).catch([]),
  favorite: z.boolean().catch(false),
  tags: z.array(consumerTagSchema).default([]),
  sourcePath: z.array(z.string()).default([]),
  artists: z.array(z.string()).default([]),
  extras: z.array(z.string()).default([]),
  preferred: consumerFileSchema.nullable(),
  files: z.array(consumerFileSchema).default([]),
  visual: consumerVisualSchema.nullable(),
  artworkPath: z.string().nullable().optional(),
  playable: z.boolean(),
});
export type ConsumerFile = z.infer<typeof consumerFileSchema>;
export type ConsumerVisual = z.infer<typeof consumerVisualSchema>;
export type ConsumerTag = z.infer<typeof consumerTagSchema>;
export type ConsumerItem = z.infer<typeof consumerItemSchema>;

export const capabilitiesSchema = z.object({
  consumer: z.object({ id: z.string(), title: z.string() }),
  tagGroups: z.array(z.string()),
  filters: z.array(z.string()),
  limits: z.record(z.number()),
  signedUrlMaxSeconds: z.number(),
});
export const searchResultSchema = z.object({ items: z.array(consumerItemSchema), nextCursor: z.string().nullable() });
export const itemsResultSchema = z.object({ items: z.array(consumerItemSchema), missing: z.array(z.string()) });
export const tagsResultSchema = z.object({ tags: z.array(consumerTagSchema) });
export const playlistsResultSchema = z.object({
  // trackCount is null when the playlist rules cannot be evaluated (contract clarification).
  playlists: z.array(z.object({ id: z.string(), title: z.string(), trackCount: z.number().nullable(), manual: z.boolean() })),
});
export const playlistItemsResultSchema = z.object({
  playlist: z.object({ id: z.string(), title: z.string() }),
  items: z.array(consumerItemSchema),
  total: z.number(),
  nextOffset: z.number().nullable(),
});
export const usesResultSchema = z.object({ stored: z.number(), ignored: z.array(z.string()) });
export const usesRemovedSchema = z.object({ removed: z.number() });
export const refStateSchema = z.object({
  itemId: z.string(),
  fileId: z.string().optional(),
  visualTrackId: z.string().optional(),
  status: z.enum(["ok", "replaced", "missing"]),
  item: consumerItemSchema.nullable(),
});
export type RefState = z.infer<typeof refStateSchema>;
export const refsResultSchema = z.object({ refs: z.array(refStateSchema) });

/** Filters Douga forwards to `POST search` (librarySearchSchema.partial() + paging). */
export const hibikiSearchSchema = z
  .object({
    query: z.string().max(500).optional(),
    kind: z.enum(["", "audio", "video"]).optional(),
    tagId: z.string().min(1).max(256).optional(),
    tagIds: z.array(z.string().min(1).max(256)).max(1000).optional(),
    tagMode: z.enum(["and", "or"]).optional(),
    performanceFilter: z.enum(["", "ost", "male", "female", "vocal"]).optional(),
    needsClassification: z.boolean().optional(),
    favoriteOnly: z.boolean().optional(),
    minDuration: z.string().max(32).optional(),
    maxDuration: z.string().max(32).optional(),
    sort: z
      .enum(["title-asc", "title-desc", "duration-asc", "duration-desc", "added-asc", "added-desc", "quality-desc", "quality-asc"])
      .optional(),
    cursor: z.string().max(2000).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .strict();
export type HibikiSearchInput = z.input<typeof hibikiSearchSchema>;

export interface HibikiUse {
  itemId: string;
  fileId?: string;
  visualTrackId?: string;
}
