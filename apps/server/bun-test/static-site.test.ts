import { expect, test } from "bun:test";
import { staticAssetCacheControl } from "../src/static-site";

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
