import { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { cacheRoot, getBuilder } from "./cache";
import { inputs, root, supported, toolchain, web } from "./inputs";
import { acquire } from "./lock";

type Mode = "auto" | "node" | "strict";
export async function fallback(
  mode: Mode,
  primary: () => Promise<void>,
  node: () => Promise<void>,
) {
  if (mode === "node") {
    await node();
    return;
  }
  try {
    await primary();
  } catch (error) {
    if (mode === "strict") throw error;
    console.warn(
      "[vite-aot] Node fallback:",
      error instanceof Error ? error.message : String(error),
    );
    await node();
  }
}
async function command(args: string[], cwd: string) {
  const child = Bun.spawn(args, { cwd, stdout: "inherit", stderr: "inherit", stdin: "inherit" });
  if ((await child.exited) !== 0)
    throw new Error("Command failed (" + child.exitCode + "): " + args[0]);
}
function stagingRoot(dest: string) {
  const staging = join(dirname(dest), ".pluma-vite-stage");
  mkdirSync(staging, { recursive: true });
  return staging;
}
// Node writes the original dist in place. Coordinate its entire write with the short AOT swap.
export async function withOutputLock(dest: string, write: () => Promise<void>) {
  const release = await acquire(join(stagingRoot(dest), "publish.lock"), 10 * 60_000);
  try {
    await write();
  } finally {
    release();
  }
}
// Build in an empty directory; a failed attempt never becomes the public dist or a Node input.
export async function publishBuild(
  name: string,
  build: (out: string) => Promise<void>,
  dest = join(web, "dist"),
) {
  const staging = stagingRoot(dest);
  const stage = mkdtempSync(join(staging, "attempt-")),
    out = join(stage, "dist"),
    backup = join(stage, "previous");
  let moved = false,
    preserve = false;
  try {
    await build(out);
    if (!lstatSync(join(out, "index.html"), { throwIfNoEntry: false })?.isFile())
      throw new Error(name + " produced no index.html");
    // Only the quick publication section serializes. Never steal a potentially live lock.
    await withOutputLock(dest, async () => {
      if (existsSync(dest)) {
        if (!lstatSync(dest).isDirectory()) throw new Error("Refusing non-directory dist");
        renameSync(dest, backup);
        moved = true;
      }
      try {
        renameSync(out, dest);
      } catch (error) {
        if (moved) {
          preserve = true;
          renameSync(backup, dest);
          preserve = false;
        }
        throw error;
      }
    });
  } finally {
    if (!preserve) rmSync(stage, { recursive: true, force: true });
  }
}
export async function main(args: string[]) {
  const mode = process.env.PLUMA_VITE_BUILD_MODE ?? "auto";
  if (mode !== "auto" && mode !== "node" && mode !== "strict")
    throw new Error("Unknown PLUMA_VITE_BUILD_MODE: " + mode);
  const useWindows = process.env.PLUMA_VITE_EXPERIMENTAL_WINDOWS === "1" && mode === "strict";
  if (args.length === 1 && args[0] === "--builder-key") {
    console.log(inputs().key);
    return;
  }
  const node = () => {
    const vite = join(web, "node_modules", "vite", "bin", "vite.js");
    const executable = Bun.which("node");
    if (!executable) throw new Error("Node not found for the original Vite build");
    const probe = Bun.spawnSync(
      [executable, "-p", "process.release.name==='node' && !process.versions.bun"],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (probe.exitCode !== 0 || probe.stdout.toString().trim() !== "true")
      throw new Error(
        "Node fallback requires an actual Node executable; remove --bun or correct PATH",
      );
    // Extra CLI options (including a custom outDir) retain Vite's own semantics in Node.
    return withOutputLock(join(web, "dist"), () =>
      command([executable, vite, "build", ...args], web),
    );
  };
  await fallback(
    mode,
    async () => {
      if (
        mode === "auto" &&
        process.env.CI &&
        (!process.env.PLUMA_VITE_PRIVATE_CI_CACHE ||
          !process.env.PLUMA_VITE_CACHE_DIR ||
          process.env.GITHUB_REF?.startsWith("refs/tags/"))
      )
        throw new Error("CI default/release uses the original Node CLI");
      if (args.length) throw new Error("Custom Vite CLI options require the Node build");
      if (!supported(toolchain(), useWindows))
        throw new Error("AOT is not validated on this platform");
      const { key, flags } = inputs();
      const fill = mode === "strict";
      const b = await getBuilder(
        cacheRoot(),
        key,
        fill
          ? async (file) => {
              await command([process.execPath, "compile", ...flags, "--outfile", file], root);
              if (inputs().key !== key)
                throw new Error("Builder inputs changed during compilation; retry.");
            }
          : undefined,
      );
      if (!b)
        throw new Error(
          "No verified builder; warm once with bun run --filter @pluma/web build:aot",
        );
      console.log("[vite-aot] " + (b.reused ? "cache hit" : "compiled") + " " + key);
      await publishBuild("AOT", (out) => command([b.file, out], web));
    },
    node,
  );
}
if (import.meta.main) await main(process.argv.slice(2));
