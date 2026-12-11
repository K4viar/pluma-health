import type { Hono } from "hono";
import { existsSync, readdirSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { createHash } from "node:crypto";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".bcmap": "application/octet-stream",
  ".gz": "application/gzip",
  ".pfb": "application/octet-stream",
  ".md": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};
const licenseFiles = new Set([
  "LICENSE",
  "NOTICE",
  "lean-LICENSE",
  "lean-LICENSES",
  "LICENSE_FOXIT",
  "LICENSE_LIBERATION",
]);
function assetType(path: string) {
  return types[extname(path)] ?? (licenseFiles.has(basename(path)) ? types[".md"] : undefined);
}

export async function registerStaticSite(app: Hono, publicOrigin?: string): Promise<void> {
  const assets = new Map<string, { file: Blob; type: string }>();
  const manifest = Bun.embeddedFiles.find(
    (file) => "name" in file && file.name === "pluma-assets-manifest.json",
  );
  if (manifest) {
    const entries: unknown = JSON.parse(await manifest.text());
    if (!Array.isArray(entries)) throw new Error("Invalid embedded asset manifest");
    const blobs = new Map<string, Blob>();
    for (const file of Bun.embeddedFiles)
      blobs.set(
        createHash("sha256")
          // eslint-disable-next-line no-await-in-loop -- Hash one embedded asset at a time to bound memory.
          .update(new Uint8Array(await file.arrayBuffer()))
          .digest("hex"),
        file,
      );
    for (const entry of entries) {
      if (
        !entry ||
        typeof entry !== "object" ||
        !("url" in entry) ||
        typeof entry.url !== "string" ||
        !entry.url.startsWith("/") ||
        entry.url.split("/").includes("..") ||
        !("sha256" in entry) ||
        typeof entry.sha256 !== "string"
      )
        throw new Error("Invalid embedded asset entry");
      const type = assetType(entry.url),
        file = blobs.get(entry.sha256);
      if (!type || !file) throw new Error("Missing embedded application asset");
      assets.set(entry.url, { file, type });
    }
    if (!assets.has("/index.html")) throw new Error("Embedded application entry missing");
  } else if (!Bun.embeddedFiles.length) {
    const root = resolve(import.meta.dir, "../../web/dist");
    const visit = (directory: string, relative = "") => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const name = relative + entry.name,
          path = join(directory, entry.name);
        if (entry.isDirectory()) visit(path, name + "/");
        else {
          const type = assetType(name);
          if (type) assets.set("/" + name, { file: Bun.file(path), type });
        }
      }
    };
    if (existsSync(root)) visit(root);
  }
  app.get("*", (c) => {
    const path = new URL(c.req.url).pathname;
    if (
      path.startsWith("/api/") ||
      path === "/ws" ||
      path.split("/").some((part) => part.startsWith("."))
    )
      return c.json({ ok: false, error: "Rota não encontrada." }, 404);
    const asset = assets.get(path) ?? (!extname(path) ? assets.get("/index.html") : undefined);
    if (!asset) return c.text("Interface indisponível. Execute a compilação da aplicação.", 503);
    const url = new URL(publicOrigin ?? c.req.url),
      socket = (url.protocol === "https:" ? "wss://" : "ws://") + url.host;
    return new Response(asset.file, {
      headers: {
        "Content-Type": asset.type,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self'" +
          (path === "/ocr/worker.min.js" ? " 'wasm-unsafe-eval'" : "") +
          "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' " +
          socket +
          " wss://127.0.0.1:65156; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
      },
    });
  });
}
