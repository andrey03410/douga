import { hibikiMediaHttp } from "@/server/hibiki/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(req: Request, context: { params: { itemId: string } }) {
  return hibikiMediaHttp(req, { itemId: context.params.itemId, size: new URL(req.url).searchParams.get("size") });
}

export const GET = handle;
export const HEAD = handle;
