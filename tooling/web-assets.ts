import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const leanRoot = fileURLToPath(new URL("../packages/medcalc-core/lean-engine/", import.meta.url));
const requireWeb = createRequire(new URL("../apps/web/package.json", import.meta.url));
const pdfRoot = dirname(requireWeb.resolve("pdfjs-dist/package.json"));
const tesseractRoot = dirname(requireWeb.resolve("tesseract.js/package.json"));
const tesseractCoreRoot = dirname(
  createRequire(join(tesseractRoot, "package.json")).resolve("tesseract.js-core/package.json"),
);
const porRoot = dirname(requireWeb.resolve("@tesseract.js-data/por/package.json"));

export function listWebAssets() {
  const leanAssets = readdirSync(leanRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(({ name, parentPath }) => {
      const path = join(parentPath, name);
      return {
        name: join("lean-engine", relative(leanRoot, path)),
        path,
        read: () => readFileSync(path),
      };
    });
  const operatorDocs = ["docs/access-local.md", "docs/security-compliance.md"].map((name) => {
    const path = fileURLToPath(new URL("../" + name, import.meta.url));
    return { name, path, read: () => readFileSync(path) };
  });
  const pdfAssets = ["cmaps", "standard_fonts"].flatMap((folder) =>
    readdirSync(join(pdfRoot, folder), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map(({ name }) => {
        const path = join(pdfRoot, folder, name);
        return { name: join("pdfjs", folder, name), path, read: () => readFileSync(path) };
      }),
  );
  const workerPath = join(pdfRoot, "build", "pdf.worker.min.mjs");
  pdfAssets.push({
    name: "pdfjs/pdf.worker.min.mjs",
    path: workerPath,
    read: () => readFileSync(workerPath),
  });
  const ocrFiles = [
    ["ocr/worker.min.js", join(tesseractRoot, "dist", "worker.min.js")],
    ["ocr/worker/LICENSE.md", join(tesseractRoot, "LICENSE.md")],
    ["ocr/worker/NOTICE.md", join(tesseractRoot, "dist", "worker.min.js.LICENSE.txt")],
    ["ocr/core/LICENSE", join(tesseractCoreRoot, "LICENSE")],
    ["ocr/lang/por.traineddata.gz", join(porRoot, "4.0.0_best_int", "por.traineddata.gz")],
    ["ocr/lang/README.md", join(porRoot, "README.md")],
    ...["lstm", "simd-lstm", "relaxedsimd-lstm"].flatMap((variant) => {
      const stem = "tesseract-core-" + variant;
      // Keep the URL chosen by tesseract.js feature detection but use the split loader.
      // Emscripten resolves the WASM relative to self.location (/ocr/worker.min.js).
      return [
        ["ocr/core/" + stem + ".wasm.js", join(tesseractCoreRoot, stem + ".js")],
        ["ocr/" + stem + ".wasm", join(tesseractCoreRoot, stem + ".wasm")],
      ];
    }),
  ] as const;
  const ocrAssets = ocrFiles.map(([name, path]) => ({
    name,
    path,
    read: () => readFileSync(path),
  }));
  return [...leanAssets, ...operatorDocs, ...pdfAssets, ...ocrAssets];
}
