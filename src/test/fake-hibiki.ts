/**
 * A fake Hibiki for tests: a real local http server implementing the parts of
 * `/internal/consumer/v1` (Hibiki 31 contract.md) that Douga calls, including
 * Range/If-None-Match on the signed file URL and HMAC verification.
 * It never shares code with Douga's client, so signatures are checked independently.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";

export interface FakeFile {
  fileId: string;
  sourceId: string;
  data: Buffer;
  mime: string;
  kind: "audio" | "video";
  duration: number | null;
  hasAudio: boolean | null;
  width?: number;
  height?: number;
}
export interface FakeVisual {
  trackId: string;
  fileId: string;
  streamIndex: number | null;
  revision: number;
  duration: number;
  width?: number;
  height?: number;
}
export interface FakeItem {
  id: string;
  title: string;
  kind: "audio" | "video";
  duration: number | null;
  performance?: "unknown" | "ost" | "vocal";
  voices?: ("male" | "female")[];
  tags?: { id: string; name: string; group: "source" | "artist" | "genre" | "mood" | "extra"; parentIds: string[] }[];
  sourcePath?: string[];
  artists?: string[];
  preferredFileId: string | null;
  /** Own local files; the preferred one is listed here too. */
  fileIds: string[];
  visual: FakeVisual | null;
  artwork?: Buffer;
}
export interface FakeHibikiOptions {
  token: string;
  consumer?: string;
}
export interface FakeRequest {
  method: string;
  path: string;
  subject?: string;
  headers: IncomingMessage["headers"];
  body?: unknown;
}

const PREFIX = "/internal/consumer/v1";

export class FakeHibiki {
  readonly token: string;
  readonly consumer: string;
  /** subject → its library. A subject missing here gets 403 consumer_subject. */
  readonly libraries = new Map<string, { items: Map<string, FakeItem>; playlists: { id: string; title: string; itemIds: string[]; manual: boolean }[] }>();
  /** fileId → owner subject and bytes. */
  readonly files = new Map<string, FakeFile & { owner: string }>();
  /** Visual tracks that still exist even when no item shows them (kept by a use mark). */
  readonly tracks = new Map<string, FakeVisual & { owner: string }>();
  readonly uses = new Map<string, { subject: string; body: unknown }>();
  readonly requests: FakeRequest[] = [];
  /** "down": every request 503; "slow": answer after `delayMs`. */
  mode: "ok" | "down" | "slow" = "ok";
  delayMs = 0;
  /** Files answer HEAD without content-length (as a proxy with chunked encoding might). */
  omitLength = false;
  /** Delay only requests whose path matches (independent of `mode`). */
  slowPaths: RegExp | null = null;
  /** Highest number of simultaneous requests seen per path (without query). */
  readonly maxInflight = new Map<string, number>();
  private inflight = new Map<string, number>();
  private server: Server | null = null;
  url = "";

  constructor(options: FakeHibikiOptions) {
    this.token = options.token;
    this.consumer = options.consumer ?? "douga";
  }

  async start() {
    this.server = createServer((req, res) => {
      void this.handle(req, res).catch((error) => {
        res.statusCode = 500;
        res.end(String(error));
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop() {
    if (!this.server) return;
    this.server.closeAllConnections?.();
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }

  library(subject: string) {
    let lib = this.libraries.get(subject);
    if (!lib) {
      lib = { items: new Map(), playlists: [] };
      this.libraries.set(subject, lib);
    }
    return lib;
  }

  addFile(subject: string, file: FakeFile) {
    this.files.set(file.fileId, { ...file, owner: subject });
    return file;
  }

  addItem(subject: string, item: FakeItem) {
    this.library(subject).items.set(item.id, item);
    if (item.visual) this.tracks.set(item.visual.trackId, { ...item.visual, owner: subject });
    return item;
  }

  hash(fileId: string) {
    const file = this.files.get(fileId);
    if (!file) throw new Error(`unknown fake file ${fileId}`);
    return createHash("sha256").update(file.data).digest("hex");
  }

  private consumerFile(fileId: string) {
    const file = this.files.get(fileId)!;
    return {
      sourceId: file.sourceId,
      fileId,
      hash: this.hash(fileId),
      mime: file.mime,
      kind: file.kind,
      bytes: file.data.length,
      duration: file.duration,
      hasAudio: file.hasAudio,
      ...(file.width ? { width: file.width, height: file.height } : {}),
      quality: null,
    };
  }

  dto(item: FakeItem) {
    const fileIds = item.fileIds.filter((id) => this.files.has(id));
    return {
      id: item.id,
      title: item.title,
      kind: item.kind,
      duration: item.duration,
      performance: item.performance ?? "unknown",
      voices: item.voices ?? [],
      favorite: false,
      tags: item.tags ?? [],
      sourcePath: item.sourcePath ?? [],
      artists: item.artists ?? [],
      extras: [],
      preferred: item.preferredFileId && this.files.has(item.preferredFileId) ? this.consumerFile(item.preferredFileId) : null,
      files: fileIds.map((id) => this.consumerFile(id)),
      visual: item.visual
        ? { ...item.visual, hash: this.hash(item.visual.fileId) }
        : null,
      artworkPath: item.artwork ? `${PREFIX}/items/${item.id}/artwork` : null,
      playable: fileIds.length > 0,
    };
  }

  private send(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  }

  private error(res: ServerResponse, status: number, code: string) {
    this.send(res, status, { error: { code, message: code } });
  }

  private async body(req: IncomingMessage) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    return text ? JSON.parse(text) : undefined;
  }

  private bearerOk(header: string | undefined) {
    const expected = Buffer.from(`Bearer ${this.token}`);
    const given = Buffer.from(header ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://fake");
    const record: FakeRequest = { method: req.method ?? "GET", path: url.pathname + url.search, headers: req.headers };
    this.requests.push(record);
    const now = (this.inflight.get(url.pathname) ?? 0) + 1;
    this.inflight.set(url.pathname, now);
    this.maxInflight.set(url.pathname, Math.max(now, this.maxInflight.get(url.pathname) ?? 0));
    res.once("close", () => this.inflight.set(url.pathname, (this.inflight.get(url.pathname) ?? 1) - 1));
    if (this.mode === "down") return this.error(res, 503, "kaname_unavailable");
    if (this.mode === "slow" || this.slowPaths?.test(url.pathname)) await new Promise((r) => setTimeout(r, this.delayMs));
    if (!url.pathname.startsWith(PREFIX + "/")) return this.error(res, 404, "not_found");
    const rest = url.pathname.slice(PREFIX.length + 1).split("/");
    if (rest[0] === "files") return this.file(req, res, url, rest);
    if (!this.bearerOk(req.headers.authorization)) return this.error(res, 401, "consumer_token");
    const subject = req.headers["x-kaname-subject"];
    if (typeof subject !== "string" || !this.libraries.has(subject)) return this.error(res, 403, "consumer_subject");
    record.subject = subject;
    const lib = this.library(subject);
    const method = req.method ?? "GET";
    const body = method === "POST" || method === "PUT" ? await this.body(req) : undefined;
    record.body = body;
    if (method === "GET" && rest[0] === "capabilities" && rest.length === 1)
      return this.send(res, 200, {
        consumer: { id: this.consumer, title: "Douga" },
        tagGroups: ["source", "artist", "genre", "mood", "extra"],
        filters: ["query", "kind", "tagIds"],
        limits: { search: 200, items: 200, uses: 5000, refs: 5000 },
        signedUrlMaxSeconds: 86400,
      });
    if (method === "POST" && rest[0] === "search") {
      const query = String(body?.query ?? "").toLowerCase();
      const kind = String(body?.kind ?? "");
      const tagIds: string[] = body?.tagIds ?? (body?.tagId ? [body.tagId] : []);
      const items = [...lib.items.values()].filter((item) =>
        (!query || item.title.toLowerCase().includes(query)) &&
        (!kind || item.kind === kind) &&
        (!tagIds.length || tagIds.every((id) => item.tags?.some((t) => t.id === id || t.parentIds.includes(id)))),
      );
      const limit = Math.min(200, Number(body?.limit ?? 50));
      const offset = Number(body?.cursor ?? 0);
      const page = items.slice(offset, offset + limit);
      return this.send(res, 200, {
        items: page.map((item) => this.dto(item)),
        nextCursor: offset + limit < items.length ? String(offset + limit) : null,
      });
    }
    if (method === "POST" && rest[0] === "items" && rest.length === 1) {
      const ids: string[] = body?.ids ?? [];
      if (!ids.length || ids.length > 200) return this.error(res, 400, "validation");
      return this.send(res, 200, {
        items: ids.flatMap((id) => (lib.items.has(id) ? [this.dto(lib.items.get(id)!)] : [])),
        missing: ids.filter((id) => !lib.items.has(id)),
      });
    }
    if (method === "GET" && rest[0] === "tags") {
      const tags = new Map<string, unknown>();
      for (const item of lib.items.values()) for (const tag of item.tags ?? []) tags.set(tag.id, tag);
      return this.send(res, 200, { tags: [...tags.values()] });
    }
    if (method === "GET" && rest[0] === "playlists" && rest.length === 1)
      return this.send(res, 200, {
        playlists: lib.playlists.map((p) => ({ id: p.id, title: p.title, trackCount: p.itemIds.length, manual: p.manual })),
      });
    if (method === "GET" && rest[0] === "playlists" && rest[2] === "items") {
      const playlist = lib.playlists.find((p) => p.id === rest[1]);
      if (!playlist) return this.error(res, 404, "playlist_not_found");
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Math.min(200, Number(url.searchParams.get("limit") ?? 50));
      const ids = playlist.itemIds.filter((id) => lib.items.has(id));
      return this.send(res, 200, {
        playlist: { id: playlist.id, title: playlist.title },
        items: ids.slice(offset, offset + limit).map((id) => this.dto(lib.items.get(id)!)),
        total: ids.length,
        nextOffset: offset + limit < ids.length ? offset + limit : null,
      });
    }
    if (method === "GET" && rest[0] === "items" && rest[2] === "artwork") {
      const item = lib.items.get(rest[1]);
      if (!item?.artwork) return this.error(res, 404, "item_not_found");
      res.writeHead(200, { "content-type": "image/png", "content-length": String(item.artwork.length), etag: '"art"' });
      return res.end(item.artwork);
    }
    if (rest[0] === "projects" && rest[2] === "uses") {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(rest[1] ?? "")) return this.error(res, 400, "validation");
      const key = `${subject}:${rest[1]}`;
      if (method === "DELETE") {
        const removed = this.uses.has(key) ? 1 : 0;
        this.uses.delete(key);
        return this.send(res, 200, { removed });
      }
      if (method === "PUT") {
        const uses: { itemId: string }[] = body?.uses ?? [];
        if (!body?.title || !/^https?:\/\//.test(body?.url ?? "") || !["draft", "published"].includes(body?.state))
          return this.error(res, 400, "validation");
        if (!uses.length) this.uses.delete(key);
        else this.uses.set(key, { subject, body });
        const ignored = uses.filter((u) => !lib.items.has(u.itemId)).map((u) => u.itemId);
        return this.send(res, 200, { stored: uses.length - ignored.length, ignored });
      }
    }
    if (method === "POST" && rest[0] === "refs" && rest[1] === "check") {
      const refs: { itemId: string; fileId?: string; visualTrackId?: string }[] = body?.refs ?? [];
      return this.send(res, 200, {
        refs: refs.map((ref) => {
          const item = lib.items.get(ref.itemId);
          const base = { ...ref, item: item ? this.dto(item) : null };
          if (!item) return { ...base, status: "missing" };
          const file = ref.fileId ? this.files.get(ref.fileId) : undefined;
          if (ref.fileId && (!file || file.owner !== subject)) return { ...base, status: "missing" };
          if (ref.visualTrackId) {
            const track = this.tracks.get(ref.visualTrackId);
            if (!track || track.owner !== subject) return { ...base, status: "missing" };
            return { ...base, status: item.visual?.trackId === ref.visualTrackId ? "ok" : "replaced" };
          }
          if (ref.fileId && !item.fileIds.includes(ref.fileId)) return { ...base, status: "missing" };
          return { ...base, status: ref.fileId && ref.fileId !== item.preferredFileId ? "replaced" : "ok" };
        }),
      });
    }
    return this.error(res, 404, "not_found");
  }

  /** Independent check of the contract signature. */
  private signatureOk(url: URL) {
    const c = url.searchParams.get("c") ?? "";
    const s = url.searchParams.get("s") ?? "";
    const e = url.searchParams.get("e") ?? "";
    const g = url.searchParams.get("g") ?? "";
    if (c !== this.consumer) return "consumer_token";
    const expected = createHmac("sha256", Buffer.from(this.token, "utf8"))
      .update([c, s, url.pathname, e].join("\n"))
      .digest("base64url");
    const a = Buffer.from(g), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return "consumer_token";
    const now = Math.floor(Date.now() / 1000);
    if (!/^\d+$/.test(e) || Number(e) < now) return "consumer_link_expired";
    if (Number(e) > now + 86400) return "consumer_token";
    return null;
  }

  private file(req: IncomingMessage, res: ServerResponse, url: URL, rest: string[]) {
    const problem = this.signatureOk(url);
    if (problem) return this.error(res, problem === "consumer_link_expired" ? 410 : 401, problem);
    const subject = url.searchParams.get("s")!;
    const file = this.files.get(rest[1] ?? "");
    if (!file || file.owner !== subject) return this.error(res, 404, "file_not_found");
    if (rest.length > 2 && (rest[2] !== "stream" || !/^\d+$/.test(rest[3] ?? ""))) return this.error(res, 404, "file_not_found");
    const etag = `"${this.hash(file.fileId)}"`;
    const headers: Record<string, string> = {
      "accept-ranges": "bytes",
      etag,
      "content-type": rest[2] === "stream" ? "video/mp4" : file.mime,
      "cache-control": "private, no-store",
    };
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    const total = file.data.length;
    let start = 0, end = total - 1, status = 200;
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m || (!m[1] && !m[2])) {
        res.writeHead(416, { ...headers, "content-range": `bytes */${total}` });
        return res.end();
      }
      if (!m[1]) start = Math.max(0, total - Number(m[2]));
      else {
        start = Number(m[1]);
        end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      }
      if (start >= total || start > end) {
        res.writeHead(416, { ...headers, "content-range": `bytes */${total}` });
        return res.end();
      }
      status = 206;
      headers["content-range"] = `bytes ${start}-${end}/${total}`;
    }
    if (!this.omitLength) headers["content-length"] = String(end - start + 1);
    res.writeHead(status, headers);
    if (req.method === "HEAD") return res.end();
    res.end(file.data.subarray(start, end + 1));
  }
}

export async function startFakeHibiki(options: FakeHibikiOptions) {
  return new FakeHibiki(options).start();
}
