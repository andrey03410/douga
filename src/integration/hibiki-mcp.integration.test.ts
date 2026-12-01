import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { prisma } from "@/lib/db";
import { removePath } from "@/lib/storage";
import { createMcpServer } from "@/mcp/create-server";
import * as studio from "@/server/studio";
import { settleHibikiUses } from "@/server/hibiki/uses";
import type { FakeHibiki } from "@/test/fake-hibiki";
import { enableHibiki, startHibikiLibrary } from "@/test/hibiki-fixture";

let fake: FakeHibiki;
let owner: string;

async function connect() {
  const server = createMcpServer({ userId: owner, email: "owner@test.local", role: "user" }, { local: false });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
  return client;
}
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text?: string }[]).find((c) => c.type === "text")!.text!;
  if (result.isError) throw new Error(text);
  return JSON.parse(text);
}

beforeAll(async () => {
  fake = await startHibikiLibrary();
  owner = (await prisma.user.create({ data: { email: `hibiki-mcp-${randomUUID()}@test.local`, passwordHash: "x" } })).id;
});
afterAll(async () => {
  for (const row of await studio.listStudioProjects(owner).catch(() => [])) await studio.deleteStudioProject(owner, row.id).catch(() => {});
  await settleHibikiUses();
  await fake.stop();
  await prisma.hibikiUseSync.deleteMany({ where: { userId: owner } });
  await prisma.user.delete({ where: { id: owner } }).catch(() => {});
  await removePath(`studio/${owner}`);
});
afterEach(() => vi.unstubAllEnvs());

describe("Hibiki over a real MCP client", () => {
  it("registers hibiki_* tools and the instruction only when the integration is configured", async () => {
    vi.stubEnv("HIBIKI_URL", "");
    const off = await connect();
    expect((await off.listTools()).tools.some((t) => t.name.startsWith("hibiki_"))).toBe(false);
    expect(off.getInstructions()).not.toContain("hibiki:");
    await off.close();
    enableHibiki(fake);
    const on = await connect();
    const names = (await on.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([
      "hibiki_search", "hibiki_items", "hibiki_tags", "hibiki_playlists",
      "hibiki_playlist_items", "hibiki_refs_check", "hibiki_refs_update",
    ]));
    expect(on.getInstructions()).toContain("hibiki:");
    await on.close();
  });

  it("finds records, builds a top with hibiki: refs, checks and updates the links", async () => {
    enableHibiki(fake);
    const client = await connect();
    const found = await call(client, "hibiki_search", { tagIds: ["a1"], performanceFilter: "female", limit: 10 });
    expect(found.items).toEqual([
      expect.objectContaining({
        id: "song", title: "Opening TV", sourcePath: ["Аниме", "A-1 Pictures", "ALDNOAH.ZERO"], voices: ["female"],
        refs: { sound: "hibiki:song:sound", visual: "hibiki:song:visual" },
      }),
    ]);
    expect(fake.requests.at(-1)!.body).toMatchObject({ tagIds: ["a1"], performanceFilter: "female", limit: 10 });
    const batch = await call(client, "hibiki_items", { ids: ["plain", "gone"] });
    expect(batch.items[0]).toMatchObject({ id: "plain", refs: { sound: "hibiki:plain:sound", visual: null } });
    expect(batch.missing).toEqual(["gone"]);
    expect((await call(client, "hibiki_tags")).tags.map((t: { id: string }) => t.id)).toContain("a1");
    expect((await call(client, "hibiki_playlists")).playlists).toEqual([{ id: "pl1", title: "Tsundere", trackCount: 2, manual: true }]);
    const playlist = await call(client, "hibiki_playlist_items", { playlistId: "pl1", limit: 1 });
    expect(playlist).toMatchObject({ total: 2, nextOffset: 1, items: [{ id: "song" }] });

    const project = await call(client, "video_project_create", {
      document: (await import("@douga/video")).createVideoDocument({ kind: "top", participants: [{ id: "p1", label: "x", rank: 1 }] }),
    });
    const set = await call(client, "video_content_set", {
      projectId: project.id,
      expectedVersion: project.version,
      content: { kind: "top", mode: "replace", participants: [
        { id: "op", rank: 1, audioAssetId: "hibiki:song", visualAssetId: "hibiki:song" },
        { id: "ost", rank: 2, audioAssetId: "hibiki:plain" },
      ] },
    });
    expect(set.validation.ready).toBe(true);
    let refs = await call(client, "hibiki_refs_check", { projectId: project.id });
    expect(refs.summary).toMatchObject({ ok: 3, replaced: 0, missing: 0 });

    const song = fake.library("local-login").items.get("song")!;
    song.fileIds.push("fA2");
    song.preferredFileId = "fA2";
    try {
      refs = await call(client, "hibiki_refs_check", { projectId: project.id });
      expect(refs.summary.replaced).toBe(1);
      const updated = await call(client, "hibiki_refs_update", { projectId: project.id });
      expect(updated.updated).toEqual([expect.objectContaining({ from: "fA1", to: "fA2" })]);
      expect((await call(client, "hibiki_refs_check", { projectId: project.id })).summary).toMatchObject({ ok: 3, replaced: 0 });
    } finally {
      song.preferredFileId = "fA1";
      song.fileIds = ["fA1"];
    }
    await client.close();
  });
});
