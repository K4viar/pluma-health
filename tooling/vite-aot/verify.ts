// Runs real builds: no source substitution, no partial-manifest allowance.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "./cache";
import { root, web } from "./inputs";

async function manifest(dir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const visit = async (path: string) => {
    await readdirSync(join(dir, path), { withFileTypes: true }).reduce(async (previous, entry) => {
      await previous;
      const name = path ? path + "/" + entry.name : entry.name;
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) files.set(name, await digest(join(dir, name)));
      else throw new Error("Unexpected nonregular output: " + name);
    }, Promise.resolve());
  };
  await visit("");
  return files;
}
const cache = mkdtempSync(join(tmpdir(), "pluma-aot-check-"));
try {
  let baseline: Map<string, string> | undefined;
  await ["node", "cold", "warm"].reduce(async (previous, stage) => {
    await previous;
    const args = [process.execPath, join(root, "tooling/vite-aot/build.ts")];
    const r = Bun.spawnSync(args, {
      cwd: web,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        PLUMA_VITE_CACHE_DIR: cache,
        PLUMA_VITE_BUILD_MODE: stage === "node" ? "node" : "strict",
        PLUMA_VITE_EXPERIMENTAL_WINDOWS: "1",
      },
    });
    if (r.exitCode !== 0) throw new Error(stage + " failed:\n" + r.stdout + "\n" + r.stderr);
    if (
      stage !== "node" &&
      !r.stdout
        .toString()
        .includes("[vite-aot] " + (stage === "cold" ? "compiled" : "cache hit") + " ")
    )
      throw new Error("Unexpected cache path in " + stage);
    const actual = await manifest(join(web, "dist"));
    if (!actual.has("index.html")) throw new Error(stage + " missing index.html");
    if (baseline) {
      const changed = [...new Set([...baseline.keys(), ...actual.keys()])]
        .filter((p) => baseline?.get(p) !== actual.get(p))
        .toSorted();
      if (changed.length)
        throw new Error(
          stage +
            ": " +
            changed.length +
            " output differences vs original Node: " +
            changed.slice(0, 10).join(", "),
        );
    } else baseline = actual;
    console.log(stage + ": " + actual.size + " output files verified");
  }, Promise.resolve());
} finally {
  rmSync(cache, { recursive: true, force: true });
}
