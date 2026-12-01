import "server-only";
import { userOr401 } from "@/lib/api";
import { hibikiMediaResponse, type HibikiMediaTarget } from "./http";

/** Route adapter: session first, then the same proxy. */
export async function hibikiMediaHttp(req: Request, target: HibikiMediaTarget): Promise<Response> {
  const auth = await userOr401();
  if ("response" in auth) return auth.response;
  return hibikiMediaResponse(req, auth.userId, target);
}
