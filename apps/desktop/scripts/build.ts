import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const desktopRoot = resolve(import.meta.dir, "..");
const outdir = join(desktopRoot, "dist");

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

const results = await Promise.all(
  ["src/main.ts", "src/preload.ts", "src/cleanup-preload.ts"].map(async (entrypoint) => ({
    entrypoint,
    result: await Bun.build({
      entrypoints: [join(desktopRoot, entrypoint)],
      outdir,
      target: "node",
      format: "cjs",
      external: ["electron"],
      // No sourcemaps ship, so minification only shrinks ASAR parse/size.
      minify: true,
      sourcemap: "none",
    }),
  })),
);

for (const { entrypoint, result } of results) {
  if (!result.success) {
    for (const log of result.logs) {
      console.error(log.message);
    }
    throw new Error(`Falha ao compilar ${entrypoint}`);
  }
}

const renderer = await Bun.build({
  entrypoints: [join(desktopRoot, "src/cleanup-renderer.ts")],
  outdir,
  target: "browser",
  format: "iife",
  minify: true,
  sourcemap: "none",
});
if (!renderer.success) throw new Error("Falha ao compilar a interface de limpeza.");
copyFileSync(join(desktopRoot, "src/cleanup.html"), join(outdir, "cleanup.html"));
copyFileSync(
  join(desktopRoot, "../../docs/design/pluma-health-logo.svg"),
  join(outdir, "pluma-logo.svg"),
);
copyFileSync(join(desktopRoot, "../../packaging/windows/pluma.ico"), join(outdir, "pluma.ico"));

writeFileSync(join(outdir, "package.json"), `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`);
