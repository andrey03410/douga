import "server-only";
import { createHmac } from "node:crypto";
import { HIBIKI_CONSUMER, HIBIKI_PREFIX, requireHibikiConfig } from "./config";

/** Long enough for a render; Hibiki accepts at most 24 h. */
export const SIGNED_URL_TTL_SEC = 6 * 3600;

/** Contract: base64url(HMAC-SHA256(key, c\ns\npath\ne)), path without query. */
export function hibikiSignature(token: string, consumer: string, subject: string, path: string, expires: number) {
  return createHmac("sha256", Buffer.from(token, "utf8"))
    .update(`${consumer}\n${subject}\n${path}\n${expires}`)
    .digest("base64url");
}

export function hibikiFilePath(fileId: string, stream?: number) {
  return `${HIBIKI_PREFIX}/files/${encodeURIComponent(fileId)}${stream === undefined ? "" : `/stream/${stream}`}`;
}

/** Absolute URL ffmpeg, Chrome and the proxy read without any header. */
export function signedFileUrl(
  subject: string,
  fileId: string,
  stream?: number,
  options: { now?: number; ttlSec?: number } = {},
) {
  const { url, token } = requireHibikiConfig();
  const path = hibikiFilePath(fileId, stream);
  const expires = Math.floor((options.now ?? Date.now()) / 1000) + (options.ttlSec ?? SIGNED_URL_TTL_SEC);
  const signature = hibikiSignature(token, HIBIKI_CONSUMER, subject, path, expires);
  return `${url}${path}?c=${HIBIKI_CONSUMER}&s=${encodeURIComponent(subject)}&e=${expires}&g=${signature}`;
}

/** Logs keep the path of a signed URL but never its query (subject, expiry, signature). */
export const redactSignedUrls = (text: string) =>
  text.replace(/(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]*/g, "$1?<redacted>");

/** An error safe to log: message and stack with signed URL queries removed. */
export function redactError(error: unknown) {
  if (!(error instanceof Error)) return typeof error === "string" ? redactSignedUrls(error) : error;
  const safe = new Error(redactSignedUrls(error.message));
  safe.name = error.name;
  safe.stack = error.stack ? redactSignedUrls(error.stack) : undefined;
  return safe;
}
