import { streamParam } from "@/server/hibiki/http";
import { hibikiMediaHttp } from "@/server/hibiki/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(req: Request, context: { params: { fileId: string } }) {
  const stream = streamParam(new URL(req.url));
  if (stream === null) return new Response(null, { status: 404 });
  return hibikiMediaHttp(req, { fileId: context.params.fileId, ...(stream !== undefined ? { stream } : {}) });
}

export const GET = handle;
export const HEAD = handle;
