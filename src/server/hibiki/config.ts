import "server-only";
import { kanameEnabled } from "@/server/kaname";
import { StudioError } from "@/server/studio/errors";

/** Douga's service id at Hibiki (`CONSUMER_DOUGA_TOKEN` there). */
export const HIBIKI_CONSUMER = "douga";
export const HIBIKI_PREFIX = "/internal/consumer/v1";

export interface HibikiConfig {
  /** Internal address, e.g. http://hibiki:8790. */
  url: string;
  token: string;
  /** Hibiki site for links shown to people; optional. */
  publicUrl?: string;
  /** Without Kaname: the Hibiki login every Douga account acts as. */
  localLogin?: string;
}

const trimmed = (key: string) => process.env[key]?.trim() || undefined;

/** Read on every call so tests and restarts see the current environment. */
export function hibikiConfig(): HibikiConfig | null {
  const url = trimmed("HIBIKI_URL"), token = trimmed("HIBIKI_SERVICE_TOKEN");
  if (!url || !token) return null;
  const localLogin = trimmed("HIBIKI_LOCAL_LOGIN");
  // Without Kaname there is no shared identity: a local login is required.
  if (!kanameEnabled() && !localLogin) return null;
  return {
    url: url.replace(/\/+$/, ""),
    token,
    ...(trimmed("HIBIKI_PUBLIC_URL") ? { publicUrl: trimmed("HIBIKI_PUBLIC_URL")!.replace(/\/+$/, "") } : {}),
    ...(localLogin && !kanameEnabled() ? { localLogin } : {}),
  };
}

export const hibikiEnabled = () => hibikiConfig() !== null;

export function requireHibikiConfig(): HibikiConfig {
  const config = hibikiConfig();
  if (!config) throw new StudioError("HIBIKI_DISABLED");
  return config;
}
