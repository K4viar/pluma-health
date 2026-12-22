import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { within } from "./paths";
import { listWebAssets } from "../web-assets";

export const root = realpathSync(resolve(import.meta.dir, "../.."));
export const web = join(root, "apps/web");
export function toolchain() {
  const report = process.report?.getReport() as
    { header?: { glibcVersionRuntime?: string } } | undefined;
  return {
    os: process.platform,
    arch: process.arch,
    libc: report?.header?.glibcVersionRuntime ?? "",
    bun: Bun.version,
    revision: Bun.revision,
    cpu: cpus()[0]?.model ?? "",
    flags:
      process.platform === "linux"
        ? (readFileSync("/proc/cpuinfo", "utf8").match(/^flags\s*:\s*(.*)$/mu)?.[1] ?? "")
            .trim()
            .split(/\s+/u)
            .toSorted()
            .join(" ")
        : "",
    abi: process.versions.modules,
    root,
  };
}
export function supported(platform: ReturnType<typeof toolchain>, experimentalWindows: boolean) {
  return (
    platform.arch === "x64" &&
    ((platform.os === "linux" && !!platform.libc) ||
      (platform.os === "win32" && experimentalWindows))
  );
}
const posix = (p: string) => p.split(sep).join("/");
function physical(file: string) {
  const actual = realpathSync(resolve(root, file)),
    path = posix(relative(root, actual));
  if (!path || !within(root, actual)) throw new Error("Build input escapes the checkout: " + file);
  return path;
}
function walk(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(dir + "/" + e.name) : [physical(dir + "/" + e.name)],
  );
}
export function fingerprint(
  fields: Readonly<Record<string, unknown>>,
  files: ReadonlyMap<string, Uint8Array>,
) {
  const hash = createHash("sha256").update(JSON.stringify(fields)).update("\n");
  for (const name of [...files.keys()].toSorted())
    hash
      .update(JSON.stringify(name))
      .update(":")
      .update(createHash("sha256").update(files.get(name)!).digest())
      .update("\n");
  return hash.digest("hex");
}
// Follow static local imports so a new plugin/helper invalidates the builder too.
// A local module choosing code dynamically is outside the strict AOT contract.
export function localGraph(entries: string[]) {
  const seen = new Set<string>(),
    scanner = new Bun.Transpiler({ loader: "ts" });
  const visit = (path: string) => {
    if (seen.has(path)) return;
    seen.add(path);
    const src = readFileSync(join(root, path), "utf8");
    if (/\b(?:import|require)\s*\(/u.test(src))
      throw new Error("Dynamic code dependency in " + path);
    for (const item of scanner.scanImports(src)) {
      if (item.path.startsWith("node:") || item.path.startsWith("bun:")) continue;
      const target = Bun.resolveSync(item.path, dirname(join(root, path)));
      if (!isAbsolute(target)) continue;
      const local = physical(target);
      if (!local.split("/").includes("node_modules")) visit(local);
    }
  };
  for (const entry of entries) visit(entry);
  return seen;
}
export function inputs() {
  const viteDir = dirname(dirname(physical("apps/web/node_modules/vite/bin/vite.js")));
  const assets = new Set([
    viteDir + "/dist/client",
    viteDir + "/package.json",
    "packages/medcalc-core/lean-engine",
  ]);
  for (const { name, path } of listWebAssets()) {
    if (posix(name).startsWith("lean-engine/")) continue;
    const file = physical(path);
    assets.add(/^pdfjs\/(cmaps|standard_fonts)\//u.test(posix(name)) ? dirname(file) : file);
  }
  for (const mod of ["pdfjs-dist", "tesseract.js", "@tesseract.js-data/por"])
    assets.add(physical("apps/web/node_modules/" + mod + "/package.json"));
  const paths = new Set([
    ".bun-version",
    "bun.lock",
    "bunfig.toml",
    "package.json",
    "tsconfig.base.json",
    "apps/web/tsconfig.json",
    "apps/web/vite.config.ts",
    "apps/web/build-aot.ts",
    "tooling/web-assets.ts",
    ...walk("tooling/vite-aot").filter((p) => !p.endsWith(".test.ts")),
  ]);
  for (const dir of ["apps", "packages"])
    for (const x of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir + "/" + x.name + "/package.json";
      if (x.isDirectory() && Bun.file(join(root, path)).size > 0) paths.add(path);
    }
  for (const p of assets)
    for (const f of statSync(join(root, p)).isDirectory() ? walk(p) : [p]) paths.add(f);
  for (const p of localGraph(["apps/web/build-aot.ts"])) paths.add(p);
  const platform = toolchain();
  if (platform.bun !== readFileSync(join(root, ".bun-version"), "utf8").trim())
    throw new Error("Use the exact pinned Bun to build or reuse AOT");
  const flags = [
    "--root",
    ".",
    ...[...assets].toSorted().map((f) => "--asset=" + f),
    "apps/web/build-aot.ts",
  ];
  const key = fingerprint(
    { schema: 1, platform, flags },
    new Map([...paths].map((p) => [p, readFileSync(join(root, p))])),
  );
  return { key, platform, flags, files: [...paths].toSorted() };
}
