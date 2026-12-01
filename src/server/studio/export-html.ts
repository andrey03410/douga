import { freshUser, kanameEnabled } from "@/server/kaname";
import { isRemoteFile, remoteFetchInit } from "@/server/hibiki/files";
import { hibikiSubject } from "@/server/hibiki/client";
import "server-only";
import path from "node:path";
import { open, readFile } from "node:fs/promises";
import { prisma } from "@/lib/db";
import { absPath } from "@/lib/storage";
import type { CompiledVideo } from "@douga/video";
import {
  base64Length,
  htmlContentDisposition,
  htmlExportLimit,
} from "@/watch/offline";
import { StudioError } from "./errors";
import { materializeSlices, type ExportAsset } from "./export-slice";
import { getStudioProject } from "./projects";
import { hash } from "./shared";
import { verifyTypographyFonts } from "./typography-fonts";
import type { StudioFile, StudioValidation } from "./types";

/** Multiple of 4, so every chunk of the base64 text decodes on its own. */
const DECODE_CHUNK = 4 * 1024 * 1024;

const BOOT = `(function(){
var NativeURL=URL;
function SafeURL(url,base){
  try{
    if(base===undefined||base===null||base==="null") return new NativeURL(url);
    return new NativeURL(url,base);
  }catch(error){
    if(typeof url==="string"&&url.indexOf("blob:")===0) return new NativeURL(url);
    throw error;
  }
}
SafeURL.prototype=NativeURL.prototype;
SafeURL.createObjectURL=NativeURL.createObjectURL.bind(NativeURL);
SafeURL.revokeObjectURL=NativeURL.revokeObjectURL.bind(NativeURL);
window.URL=SafeURL;
})();
(function(){
var plan=JSON.parse(document.getElementById("douga-plan").textContent);
var nodes=document.querySelectorAll("script[type='text/plain'][data-mime]");
var urls={};
for(var i=0;i<nodes.length;i++){
  var node=nodes[i];
  var text=node.textContent;
  var parts=[];
  for(var at=0;at<text.length;at+=${DECODE_CHUNK}){
    var binary=atob(text.slice(at,at+${DECODE_CHUNK}));
    var bytes=new Uint8Array(binary.length);
    for(var j=0;j<binary.length;j++) bytes[j]=binary.charCodeAt(j);
    parts.push(bytes);
  }
  urls[node.id]=URL.createObjectURL(new Blob(parts,{type:node.getAttribute("data-mime")}));
  node.remove();
}
var resolve=function(src){
  return typeof src==="string"&&src.indexOf("slice:")===0&&urls[src.slice(6)]?urls[src.slice(6)]:src;
};
var walk=function(value){
  if(!value||typeof value!=="object") return;
  if("src" in value) value.src=resolve(value.src);
  if("posterSrc" in value) value.posterSrc=resolve(value.posterSrc);
  if("license" in value) value.license=resolve(value.license);
  var keys=Object.keys(value);
  for(var k=0;k<keys.length;k++) walk(value[keys[k]]);
};
walk(plan);
window.__DOUGA__={title:__TITLE__,plan:plan};
})();`;

/** Arimo from @fontsource/arimo 5.3.0 (OFL 1.1, see fonts/LICENSE), metric-compatible with Arial. */
const FONT_SUBSETS = {
  latin:
    "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
  cyrillic: "U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116",
};

let bundleCache: { key: string; inputs: string[]; js: string } | undefined;
let bundling: Promise<string> | undefined;
let fontCssCache: string | undefined;

/** Content hash of the lockfile and every local file the bundle was built from. */
async function inputsKey(inputs: readonly string[]) {
  const digests = await Promise.all(
    ["package-lock.json", ...inputs].map(async (file) =>
      hash(await readFile(path.resolve(file))),
    ),
  );
  return hash(digests.join(":"));
}

async function buildPlayer() {
  const esbuild = await import("esbuild");
  const result = await esbuild.build({
    entryPoints: [path.resolve("src/watch/standalone.tsx")],
    bundle: true,
    format: "iife",
    platform: "browser",
    write: false,
    metafile: true,
    jsx: "automatic",
    minify: true,
    absWorkingDir: process.cwd(),
    alias: { "@": path.resolve("src") },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  const js = result.outputFiles?.[0]?.text;
  if (!js) throw new StudioError("EXPORT_BUNDLE_FAILED");
  const inputs = Object.keys(result.metafile.inputs).filter(
    (file) => !file.includes("node_modules/"),
  );
  bundleCache = { key: await inputsKey(inputs), inputs, js };
  return js;
}

async function playerBundle() {
  // A production server runs one build of the sources, so the bundle never goes stale.
  if (
    bundleCache &&
    (process.env.NODE_ENV === "production" ||
      (await inputsKey(bundleCache.inputs)) === bundleCache.key)
  )
    return bundleCache.js;
  bundling ??= buildPlayer().finally(() => {
    bundling = undefined;
  });
  return bundling;
}

async function fontCss(includeLegacy: boolean) {
  const base = `body{margin:0;background:#05070c;color:#e7ebf5}.watch-boot{margin:0;min-height:100vh;display:grid;place-items:center;opacity:.7}`;
  if (!includeLegacy) return base;
  if (fontCssCache) return fontCssCache;
  const dir = path.resolve("src/watch/fonts");
  const faces: string[] = [];
  for (const [subset, range] of Object.entries(FONT_SUBSETS))
    for (const weight of [400, 700]) {
      const data = await readFile(path.join(dir, `arimo-${subset}-${weight}.woff2`));
      faces.push(
        `@font-face{font-family:"Douga Fallback";src:url(data:font/woff2;base64,${data.toString("base64")}) format("woff2");font-weight:${weight};font-style:normal;font-display:swap;unicode-range:${range}}`,
      );
    }
  fontCssCache = `${faces.join("")}.watch-root,.watch-root *:not([data-typography]):not([data-typography] *){font-family:Arial,"Douga Fallback","Helvetica Neue",sans-serif !important}${base}`;
  return fontCssCache;
}

function escapeHtml(value: string) {
  return value.replace(
    /[&<>"]/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ?? char,
  );
}

function jsonForScript(value: unknown) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

async function* fileBytes(filePath: string) {
  const handle = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(3 * 65536);
    while (true) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      yield buf.subarray(0, bytesRead);
    }
  } finally {
    await handle.close();
  }
}

/** Task 39: a whole Hibiki file is read from its signed URL; the size must match the HEAD. */
/** Hibiki bytes for the download; a stalled stream is aborted after `REMOTE_IDLE_MS` without data. */
const REMOTE_IDLE_MS = 30_000;
async function* remoteBytes(url: string, expected: number) {
  const abort = new AbortController();
  let timer = setTimeout(() => abort.abort(), REMOTE_IDLE_MS);
  const idle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => abort.abort(), REMOTE_IDLE_MS);
  };
  try {
    const response = await fetch(url, remoteFetchInit({ signal: abort.signal })).catch(() => null);
    if (!response?.ok || !response.body) throw new StudioError("ASSET_FILE_MISSING");
    let total = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        idle();
        total += chunk.length;
        yield Buffer.from(chunk);
      }
    } catch (error) {
      if (abort.signal.aborted) throw new StudioError("ASSET_FILE_MISSING");
      throw error;
    }
    if (total !== expected) throw new StudioError("ASSET_FILE_MISSING");
  } finally {
    clearTimeout(timer);
  }
}

async function* base64Chunks(source: AsyncIterable<Buffer>) {
  let pending = Buffer.alloc(0);
  for await (const chunk of source) {
    const merged = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    const usable = merged.length - (merged.length % 3);
    if (usable > 0) yield Buffer.from(merged.subarray(0, usable).toString("base64"));
    pending = Buffer.from(merged.subarray(usable));
  }
  if (pending.length) yield Buffer.from(pending.toString("base64"));
}

async function prepare(userId: string, projectId: string) {
  const light = kanameEnabled() && !(await freshUser(userId)).grant?.permissions.heavy;
  const project = await getStudioProject(userId, projectId);
  const revision = await prisma.studioRevision.findUnique({
    where: { projectId_revision: { projectId, revision: project.revision } },
  });
  if (!revision?.planJson || !revision.assetsJson || !revision.validationJson)
    throw new StudioError("VALIDATION_FAILED");
  const validation = JSON.parse(revision.validationJson) as StudioValidation;
  if (!validation.ready)
    throw new StudioError("VALIDATION_FAILED", validation.diagnostics);
  const stored = JSON.parse(revision.assetsJson) as {
    files?: Record<string, StudioFile>;
    fontFiles?: Record<string, StudioFile>;
  };
  const files = stored.files ?? {};
  const sliced = await materializeSlices({
    userId,
    projectId,
    plan: JSON.parse(revision.planJson) as CompiledVideo,
    files,
    ...(Object.values(files).some(isRemoteFile) ? { hibikiSubject: await hibikiSubject(userId) } : {}),
  });
  try {
    return await assemble(projectId, project.document.title, sliced, stored.fontFiles, light);
  } catch (error) {
    sliced.release();
    throw error;
  }
}

async function assemble(
  projectId: string,
  title: string,
  sliced: Awaited<ReturnType<typeof materializeSlices>>,
  fontFiles: Record<string, StudioFile> = {},
  light = false,
) {
  await verifyTypographyFonts(sliced.plan.fonts, fontFiles);
  const fontAssets: ExportAsset[] = [];
  const recorded = new Set<string>();
  for (const face of sliced.plan.fonts ?? []) {
    for (const [kind, digest] of [["font", face.hash], ["license", face.licenseHash]] as const) {
      const id = `${kind}-${digest}`;
      if (!recorded.has(id)) {
        const file = fontFiles[digest];
        fontAssets.push({ id, relativePath: file.path, bytes: file.bytes, mime: kind === "font" ? "font/ttf" : "text/plain" });
        recorded.add(id);
      }
      if (kind === "font") face.src = `slice:${id}`;
      else face.license = `slice:${id}`;
    }
  }
  const legacy = sliced.plan.scenes.some((scene) => scene.nodes.some((node) =>
    !node.typography && (["text", "timer", "versus", "badge", "progress"].includes(node.type) || !!node.label),
  ));
  const [bundle, css] = await Promise.all([light ? readFile("node_modules/.cache/douga-html/player.js", "utf8") : playerBundle(), fontCss(legacy)]);
  const prefix = `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${css}</style></head><body><div class="watch-root"><div id="root"><p class="watch-boot" role="status">Загрузка…</p></div></div><script type="application/json" id="douga-plan">${jsonForScript(sliced.plan)}</script>`;
  // A function replacer: a title with "$&" or "$1" must stay as typed.
  const boot = BOOT.replace("__TITLE__", () => jsonForScript(title));
  const suffix = `<script>${boot}</script><script>${bundle}</script></body></html>`;
  const assets = [...sliced.assets, ...fontAssets].map((asset: ExportAsset) => ({
    ...asset,
    open: `<script type="text/plain" id="${asset.id}" data-mime="${asset.mime}">`,
    close: "</script>",
  }));
  const bytes =
    Buffer.byteLength(prefix) +
    Buffer.byteLength(suffix) +
    assets.reduce(
      (sum, asset) =>
        sum +
        Buffer.byteLength(asset.open) +
        base64Length(asset.bytes) +
        Buffer.byteLength(asset.close),
      0,
    );
  const largest = assets.reduce(
    (max, asset) => Math.max(max, base64Length(asset.bytes)),
    0,
  );
  const limit = htmlExportLimit(bytes, largest);
  if (limit === "refuse") throw new StudioError("EXPORT_TOO_LARGE");
  return {
    bytes,
    warning: limit === "warn",
    prefix,
    suffix,
    assets,
    disposition: htmlContentDisposition(projectId, title),
    release: sliced.release,
  };
}

async function* htmlParts(prepared: Awaited<ReturnType<typeof prepare>>) {
  yield Buffer.from(prepared.prefix);
  for (const asset of prepared.assets) {
    yield Buffer.from(asset.open);
    yield* base64Chunks(
      asset.remoteUrl
        ? remoteBytes(asset.remoteUrl, asset.bytes)
        : fileBytes(asset.absolutePath ?? absPath(asset.relativePath)),
    );
    yield Buffer.from(asset.close);
  }
  yield Buffer.from(prepared.suffix);
}

export async function estimateStudioExport(userId: string, projectId: string) {
  const prepared = await prepare(userId, projectId);
  prepared.release();
  return { bytes: prepared.bytes, warning: prepared.warning };
}

/** `head`: the headers of the download without its body. */
export async function streamStudioExport(
  userId: string,
  projectId: string,
  options: { head?: boolean } = {},
) {
  const prepared = await prepare(userId, projectId);
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(prepared.bytes),
    "Content-Disposition": prepared.disposition,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (options.head) {
    prepared.release();
    return new Response(null, { headers });
  }
  const parts = htmlParts(prepared);
  // pull: the next chunk is read from disk only when the client has taken the last one.
  // The cuts stay held until the last chunk, an error or a cancelled download.
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await parts.next();
        if (next.done) {
          prepared.release();
          controller.close();
        } else controller.enqueue(next.value);
      } catch (error) {
        prepared.release();
        controller.error(error);
      }
    },
    async cancel() {
      prepared.release();
      await parts.return(undefined);
    },
  });
  return new Response(body, { headers });
}
