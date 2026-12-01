import "server-only";
import { actor } from "@/server/studio/shared";
import { StudioError } from "@/server/studio/errors";
import { hibikiEnabled } from "./config";
import { hibikiSubject } from "./client";
import { proxyHibikiArtwork, proxyHibikiFile } from "./proxy";

export type HibikiMediaTarget =
  | { fileId: string; stream?: number }
  | { itemId: string; size?: string | null };

/** GET|HEAD of a Hibiki file or artwork for a signed-in Douga account (tech T04). */
export async function hibikiMediaResponse(req: Request, userId: string, target: HibikiMediaTarget): Promise<Response> {
  if (!hibikiEnabled()) return new Response(null, { status: 404 });
  let subject: string;
  try {
    await actor(userId);
    subject = await hibikiSubject(userId);
  } catch (error) {
    const code = error instanceof StudioError ? error.code : "INTERNAL_ERROR";
    const status = code === "FORBIDDEN" ? 403 : code === "KANAME_UNAVAILABLE" ? 503 : code === "NOT_FOUND" ? 404 : 500;
    return Response.json({ error: code }, { status, headers: { "cache-control": "no-store" } });
  }
  return "fileId" in target
    ? proxyHibikiFile(req, subject, target.fileId, target.stream)
    : proxyHibikiArtwork(req, subject, target.itemId, target.size);
}

/** `?stream=N`: a non-negative integer, otherwise the request is refused. */
export function streamParam(url: URL): number | undefined | null {
  const raw = url.searchParams.get("stream");
  if (raw === null) return undefined;
  return /^\d{1,3}$/.test(raw) ? Number(raw) : null;
}
