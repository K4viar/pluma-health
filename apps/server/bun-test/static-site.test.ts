import { expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { createHash } from "node:crypto";
import { brotliCompressSync, constants, gunzipSync } from "node:zlib";
import { registerStaticSite, staticAssetCacheControl } from "../src/static-site";

test("only content-hashed Vite and Lean assets are immutable", () => {
  expect(staticAssetCacheControl("/assets/index-Ab3dEf12.js")).toBe(
    "public, max-age=31536000, immutable",
  );
  expect(staticAssetCacheControl("/assets/inter-latin-400-normal-XyZ_9abc.woff2")).toBe(
    "public, max-age=31536000, immutable",
  );
  expect(staticAssetCacheControl("/lean-engine/evidence-f630e22a71692070cbea.html")).toBe(
    "public, max-age=31536000, immutable",
  );
  expect(staticAssetCacheControl("/lean-engine/docs/cardiology-a1b2c3d4e5f60718293a.json")).toBe(
    "public, max-age=31536000, immutable",
  );
  for (const path of [
    "/index.html",
    "/assets/index.js",
    "/assets/chunk-Ab3.js",
    "/ocr/worker.min.js",
    "/ocr/core/tesseract-core-simd-lstm.wasm.js",
    "/pdfjs/pdf.worker.min.mjs",
    "/lean-engine/evidence.html",
    "/lean-engine/app.json",
    "/favicon.ico",
  ])
    expect(staticAssetCacheControl(path)).toBe("no-store");
});

function compressedAsset(content: string) {
  const br = brotliCompressSync(content, { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } });
  const name = createHash("sha256").update(br).digest("hex");
  return new File([br], name);
}

async function serveAssets(entries: Record<string, File>) {
  const manifest = new File(
    [JSON.stringify(Object.entries(entries).map(([url, file]) => ({ url, br: file.name })))],
    "pluma-assets-manifest.json",
  );
  const app = new Hono();
  app.onError(() => new Response(null, { status: 500 }));
  await registerStaticSite(app, [], [...Object.values(entries), manifest]);
  return (path: string, encoding: string) =>
    app.request(path, { headers: { "Accept-Encoding": encoding } });
}

test("static fallbacks share simultaneous transcodes and SPA aliases without mixing encodings", async () => {
  const body = "<html>interface</html>";
  const index = compressedAsset(body);
  const read = spyOn(index, "bytes");
  const request = await serveAssets({ "/index.html": index });
  const direct = await request("/route", "br");
  expect(direct.headers.get("Content-Encoding")).toBe("br");
  expect(read).not.toHaveBeenCalled();
  const [one, two] = await Promise.all([
    request("/route", "identity"),
    request("/other", "identity"),
  ]);
  expect(await one.text()).toBe(body);
  expect(await two.text()).toBe(body);
  expect(one.headers.get("Content-Encoding")).toBeNull();
  expect(one.headers.get("Cache-Control")).toBe("no-store");
  expect(read).toHaveBeenCalledTimes(1);
  const compressed = await request("/index.html", "gzip");
  expect(compressed.headers.get("Content-Encoding")).toBe("gzip");
  expect(gunzipSync(await compressed.bytes()).toString()).toBe(body);
  expect((await request("/route", "gzip")).headers.get("Vary")).toBe("Accept-Encoding");
  expect(read).toHaveBeenCalledTimes(2);
  expect((await request("/api/nonexistent", "identity")).status).toBe(404);
  expect((await request("/.private", "identity")).status).toBe(404);
  expect((await request("/route", "identity;q=0,*;q=0")).status).toBe(406);
});

test("the static fallback byte budget evicts the least recently used representation and bypasses oversized bodies", async () => {
  // Each cacheable body is half the 4 MiB budget. A hit on A makes B the next eviction.
  const half = 2 * 1024 * 1024;
  const a = compressedAsset("a".repeat(half));
  const b = compressedAsset("b".repeat(half));
  const c = compressedAsset("c".repeat(half));
  const jumbo = compressedAsset("j".repeat(2 * half + 1));
  const readA = spyOn(a, "bytes"),
    readB = spyOn(b, "bytes"),
    readJumbo = spyOn(jumbo, "bytes");
  const request = await serveAssets({ "/index.html": a, "/b.js": b, "/c.js": c, "/big.js": jumbo });
  async function get(path: string, expectedSize = half) {
    const response = await request(path, "identity");
    expect((await response.blob()).size).toBe(expectedSize);
  }
  await get("/index.html");
  await get("/b.js");
  await get("/index.html");
  await get("/c.js");
  await get("/big.js", 2 * half + 1);
  await get("/big.js", 2 * half + 1);
  await get("/index.html");
  await get("/b.js");
  expect(readA).toHaveBeenCalledTimes(1);
  expect(readB).toHaveBeenCalledTimes(2);
  expect(readJumbo).toHaveBeenCalledTimes(2);
});

test("a failed fallback does not poison later requests for the same asset", async () => {
  const index = compressedAsset("retry");
  const read = spyOn(index, "bytes").mockRejectedValueOnce(new Error("fixture read failed"));
  const request = await serveAssets({ "/index.html": index });
  expect((await request("/", "identity")).status).toBe(500);
  expect(await (await request("/", "identity")).text()).toBe("retry");
  expect(read).toHaveBeenCalledTimes(2);
});

test("only one cold fallback is processed at a time while embedded Brotli stays available", async () => {
  const first = compressedAsset("first");
  const second = compressedAsset("second");
  const wait = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const bytes = first.bytes.bind(first);
  spyOn(first, "bytes").mockImplementationOnce(async () => {
    started.resolve();
    await wait.promise;
    return bytes();
  });
  const readSecond = spyOn(second, "bytes");
  const request = await serveAssets({ "/index.html": first, "/second.js": second });
  const one = request("/", "identity");
  await started.promise;
  const two = request("/second.js", "identity");
  try {
    expect((await request("/second.js", "br")).headers.get("Content-Encoding")).toBe("br");
    expect(readSecond).not.toHaveBeenCalled();
  } finally {
    wait.resolve();
  }
  expect(await (await one).text()).toBe("first");
  expect(await (await two).text()).toBe("second");
});
