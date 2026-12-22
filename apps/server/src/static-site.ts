import type { Hono } from "hono";
import { parseAccept } from "hono/utils/accept";
import { existsSync, readdirSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { brotliDecompressSync } from "node:zlib";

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

type Asset = { type: string; cacheControl: string } & (
  | { identity: Blob }
  | {
      br: Blob;
      gzip?: Blob;
      cachedGzip?: Uint8Array<ArrayBuffer>;
      cachedIdentity?: Uint8Array<ArrayBuffer>;
    }
);

// Vite emits content-hashed files under /assets/, and Lean emits
// content-hashed evidence/documentation under /lean-engine/; those URLs
// change whenever the bytes change, so they can be cached immutably.
// Unhashed files (index.html, OCR/PDF/Lean entrypoints) stay no-store.
export function staticAssetCacheControl(path: string): string {
  return /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[^/.]+$/u.test(path) ||
    /^\/lean-engine\/(?:evidence|docs\/[a-z0-9-]+)-[a-f0-9]{16,}\.(?:html|json)$/u.test(path)
    ? "public, max-age=31536000, immutable"
    : "no-store";
}

function encodingFor(asset: Asset, header: string | undefined) {
  if (!header) return "identity";
  const weights = new Map(parseAccept(header).map(({ type, q }) => [type.toLowerCase(), q]));
  const wildcard = weights.get("*");
  const identity = weights.get("identity") ?? (wildcard === 0 ? 0 : undefined);
  if ("br" in asset) {
    const br = weights.get("br") ?? wildcard ?? 0;
    const gzip = weights.get("gzip") ?? wildcard ?? 0;
    if (br > 0 && br >= gzip && br >= (identity ?? 0)) return "br";
    if (gzip > 0 && gzip >= (identity ?? 0)) return "gzip";
  }
  return identity === 0 ? undefined : "identity";
}

export async function registerStaticSite(app: Hono, origins: readonly string[]): Promise<void> {
  const connections = origins
    .flatMap((origin) => [origin, origin.replace(/^http/u, "ws")])
    .join(" ");
  const assets = new Map<string, Asset>();
  const manifest = Bun.embeddedFiles.find(
    (file) => "name" in file && file.name === "pluma-assets-manifest.json",
  );
  if (manifest) {
    const entries: unknown = JSON.parse(await manifest.text());
    if (!Array.isArray(entries)) throw new Error("Invalid embedded asset manifest");
    const blobs = new Map<string, Blob>();
    for (const file of Bun.embeddedFiles) {
      // build-standalone names every embedded asset file by its SHA-256 hex
      // digest; index directly to avoid reading and hashing ~16 MiB on boot.
      const name = "name" in file && typeof file.name === "string" ? basename(file.name) : "";
      if (/^[a-f0-9]{64}$/u.test(name)) {
        blobs.set(name, file);
        continue;
      }
      blobs.set(
        createHash("sha256")
          // eslint-disable-next-line no-await-in-loop -- Fallback hashing for unnamed embedded blobs.
          .update(new Uint8Array(await file.arrayBuffer()))
          .digest("hex"),
        file,
      );
    }
    function blob(hash: unknown) {
      const file = typeof hash === "string" && blobs.get(hash);
      if (!file) throw new Error("Missing embedded application asset");
      return file;
    }
    for (const entry of entries) {
      if (
        !entry ||
        typeof entry !== "object" ||
        !("url" in entry) ||
        typeof entry.url !== "string" ||
        !entry.url.startsWith("/") ||
        entry.url.split("/").includes("..")
      )
        throw new Error("Invalid embedded asset entry");
      const type = assetType(entry.url);
      if (!type) throw new Error("Invalid embedded asset type");
      assets.set(
        entry.url,
        "identity" in entry
          ? {
              type,
              cacheControl: staticAssetCacheControl(entry.url),
              identity: blob(entry.identity),
            }
          : {
              type,
              cacheControl: staticAssetCacheControl(entry.url),
              br: blob(entry.br),
              ...("gzip" in entry && entry.gzip !== undefined ? { gzip: blob(entry.gzip) } : {}),
            },
      );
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
          if (type)
            assets.set("/" + name, {
              identity: Bun.file(path),
              type,
              cacheControl: staticAssetCacheControl("/" + name),
            });
        }
      }
    };
    if (existsSync(root)) visit(root);
  }
  app.get("*", async (c) => {
    const path = new URL(c.req.url).pathname;
    if (
      path.startsWith("/api/") ||
      path === "/ws" ||
      path.split("/").some((part) => part.startsWith("."))
    )
      return c.json({ ok: false, error: "Rota não encontrada." }, 404);
    const asset = assets.get(path) ?? (!extname(path) ? assets.get("/index.html") : undefined);
    if (!asset) return c.text("Interface indisponível. Execute a compilação da aplicação.", 503);
    const encoding = encodingFor(asset, c.req.header("Accept-Encoding"));
    if (!encoding) return new Response(null, { status: 406, headers: { Vary: "Accept-Encoding" } });
    let body: BodyInit;
    if ("identity" in asset) {
      body = asset.identity;
    } else if (encoding === "br") {
      body = asset.br;
    } else if (encoding === "gzip" && asset.gzip) {
      body = asset.gzip;
    } else if (encoding === "gzip" && asset.cachedGzip) {
      body = asset.cachedGzip;
    } else if (encoding === "identity" && asset.cachedIdentity) {
      body = asset.cachedIdentity;
    } else {
      const raw = new Uint8Array(brotliDecompressSync(await asset.br.bytes()));
      if (encoding === "gzip") {
        asset.cachedGzip = new Uint8Array(Bun.gzipSync(raw));
        body = asset.cachedGzip;
      } else {
        asset.cachedIdentity = raw;
        body = raw;
      }
    }
    return new Response(body, {
      headers: {
        Vary: "Accept-Encoding",
        ...(encoding !== "identity" && { "Content-Encoding": encoding }),
        "Content-Type": asset.type,
        "Cache-Control": asset.cacheControl,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self'" +
          (path === "/ocr/worker.min.js" ? " 'wasm-unsafe-eval'" : "") +
          "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' " +
          connections +
          " wss://127.0.0.1:65156; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
      },
    });
  });
}
