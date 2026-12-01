import "server-only";
import type { z } from "zod";
import { prisma } from "@/lib/db";
import { kanameEnabled } from "@/server/kaname";
import { StudioError } from "@/server/studio/errors";
import type { Db } from "@/server/studio/shared";
import { HIBIKI_PREFIX, requireHibikiConfig } from "./config";
import {
  capabilitiesSchema,
  hibikiSearchSchema,
  itemsResultSchema,
  playlistItemsResultSchema,
  playlistsResultSchema,
  refsResultSchema,
  searchResultSchema,
  tagsResultSchema,
  usesRemovedSchema,
  usesResultSchema,
  type HibikiSearchInput,
  type HibikiUse,
  type RefState,
} from "./schemas";

/** Test seam for the per-call timeout. */
export const hibikiClientOptions = { timeoutMs: 5000 };
const REFS_CHUNK = 5000;

/** The Hibiki identity of a Douga account: its Kaname subject, or the local login. */
export async function hibikiSubject(userId: string, db: Db = prisma): Promise<string> {
  const config = requireHibikiConfig();
  if (!kanameEnabled()) return config.localLogin!;
  const identity = await db.kanameIdentity.findUnique({ where: { userId } });
  if (!identity || identity.suspended || identity.issuer !== process.env.KANAME_OIDC_ISSUER)
    throw new StudioError("FORBIDDEN");
  return identity.subject;
}

function unavailable(reason: string): never {
  throw new StudioError("HIBIKI_UNAVAILABLE", [
    { severity: "error", code: "HIBIKI_UNAVAILABLE", message: `Hibiki недоступна: ${reason}.`, path: "hibiki" },
  ]);
}

async function call<S extends z.ZodTypeAny>(
  subject: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  schema: S,
  body?: unknown,
): Promise<z.infer<S>> {
  const { url, token } = requireHibikiConfig();
  let response: Response;
  try {
    response = await fetch(`${url}${HIBIKI_PREFIX}/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "x-kaname-subject": subject,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(hibikiClientOptions.timeoutMs),
    });
  } catch {
    unavailable("нет ответа");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const code = typeof data?.error?.code === "string" ? data.error.code : `HTTP ${response.status}`;
    if (response.status === 404 && /_not_found$/.test(code)) throw new StudioError("NOT_FOUND");
    if (response.status === 400) throw new StudioError("INVALID_INPUT", [
      { severity: "error", code: "INVALID_INPUT", message: `Hibiki отклонила запрос: ${code}.`, path: "hibiki" },
    ]);
    unavailable(code);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) unavailable("неожиданный ответ");
  return parsed.data;
}

/** JSON routes of `/internal/consumer/v1` on behalf of one Hibiki subject. */
export function hibikiClient(subject: string) {
  return {
    capabilities: () => call(subject, "GET", "capabilities", capabilitiesSchema),
    search: (input: HibikiSearchInput) =>
      call(subject, "POST", "search", searchResultSchema, hibikiSearchSchema.parse(input)),
    items: (ids: string[]) => call(subject, "POST", "items", itemsResultSchema, { ids }),
    tags: () => call(subject, "GET", "tags", tagsResultSchema),
    playlists: () => call(subject, "GET", "playlists", playlistsResultSchema),
    playlistItems: (id: string, offset = 0, limit = 50) =>
      call(subject, "GET", `playlists/${encodeURIComponent(id)}/items?offset=${offset}&limit=${limit}`, playlistItemsResultSchema),
    putUses: (projectId: string, body: { title: string; url: string; state: "draft" | "published"; uses: HibikiUse[] }) =>
      call(subject, "PUT", `projects/${encodeURIComponent(projectId)}/uses`, usesResultSchema, body),
    deleteUses: (projectId: string) =>
      call(subject, "DELETE", `projects/${encodeURIComponent(projectId)}/uses`, usesRemovedSchema),
    async checkRefs(refs: HibikiUse[]): Promise<RefState[]> {
      const result: RefState[] = [];
      for (let i = 0; i < refs.length; i += REFS_CHUNK) {
        const chunk = refs.slice(i, i + REFS_CHUNK);
        const answer = await call(subject, "POST", "refs/check", refsResultSchema, { refs: chunk });
        if (answer.refs.length !== chunk.length) unavailable("неполный ответ refs/check");
        result.push(...answer.refs);
      }
      return result;
    },
  };
}

/** Item ids at most 200 per call (contract limit). */
export async function hibikiItems(subject: string, ids: string[]) {
  const client = hibikiClient(subject);
  const unique = [...new Set(ids)];
  const items = [], missing: string[] = [];
  for (let i = 0; i < unique.length; i += 200) {
    const page = await client.items(unique.slice(i, i + 200));
    items.push(...page.items);
    missing.push(...page.missing);
  }
  return { items, missing };
}
