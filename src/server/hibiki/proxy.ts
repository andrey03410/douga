import "server-only";
import { HIBIKI_PREFIX, requireHibikiConfig } from "./config";
import { signedFileUrl } from "./sign";

const PASS_REQUEST = ["range", "if-none-match", "if-range"];
const PASS_RESPONSE = ["content-type", "content-length", "content-range", "etag", "accept-ranges", "last-modified"];
/** Statuses a media element understands as such; anything else is our or Hibiki's failure. */
const PASS_STATUS = new Set([200, 206, 304, 403, 404, 416]);
export const HIBIKI_ID = /^[A-Za-z0-9_-]{1,200}$/;

/** Only playable media and raster images reach the browser under their own type. */
export function safeMediaType(value: string | null): string {
  const type = (value ?? "").split(";")[0].trim().toLowerCase();
  if (/^(audio|video)\/[a-z0-9.+-]+$/.test(type)) return value!.trim();
  if (/^image\/[a-z0-9.+-]+$/.test(type) && !type.includes("svg")) return value!.trim();
  return "application/octet-stream";
}

async function forward(req: Request, url: string, headers: Headers): Promise<Response> {
  // Byte ranges must address the stored bytes, never a compressed transfer.
  headers.set("accept-encoding", "identity");
  for (const name of PASS_REQUEST) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: req.method === "HEAD" ? "HEAD" : "GET",
      headers,
      cache: "no-store",
      redirect: "error",
      signal: req.signal,
    });
  } catch {
    return new Response(null, { status: 502, headers: { "cache-control": "no-store" } });
  }
  const out = new Headers({ "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
  for (const name of PASS_RESPONSE) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, name === "content-type" ? safeMediaType(value) : value);
  }
  const status = PASS_STATUS.has(upstream.status) ? upstream.status : 502;
  const body = req.method === "HEAD" || status === 304 || status >= 400 ? null : upstream.body;
  if (!body) await upstream.body?.cancel().catch(() => {});
  if (status >= 400) {
    out.delete("content-length");
    out.delete("content-type");
  }
  return new Response(body, { status, headers: out });
}

/**
 * Streams a Hibiki file for `subject` (session user, or the publication owner on public
 * pages). Hibiki itself checks that the file belongs to that participant.
 */
export async function proxyHibikiFile(req: Request, subject: string, fileId: string, stream?: number): Promise<Response> {
  if (!HIBIKI_ID.test(fileId) || (stream !== undefined && (!Number.isInteger(stream) || stream < 0 || stream > 255)))
    return new Response(null, { status: 404 });
  return forward(req, signedFileUrl(subject, fileId, stream), new Headers());
}

export async function proxyHibikiArtwork(req: Request, subject: string, itemId: string, size?: string | null): Promise<Response> {
  if (!HIBIKI_ID.test(itemId)) return new Response(null, { status: 404 });
  const { url, token } = requireHibikiConfig();
  const query = size === "thumb" || size === "cover" ? `?size=${size}` : "";
  return forward(
    req,
    `${url}${HIBIKI_PREFIX}/items/${encodeURIComponent(itemId)}/artwork${query}`,
    new Headers({ authorization: `Bearer ${token}`, "x-kaname-subject": subject }),
  );
}
