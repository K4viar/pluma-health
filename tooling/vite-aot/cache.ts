import { createHash } from "node:crypto";
import {
  createReadStream,
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { within } from "./paths";
import { acquire } from "./lock";

export function cacheRoot() {
  return resolve(
    process.env.PLUMA_VITE_CACHE_DIR ||
      join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "pluma-health", "vite-aot-v1"),
  );
}
// An integrity digest only detects corruption. Never execute a cache supplied by another user.
function trusted(base: string) {
  const repo = resolve(import.meta.dir, "../.."),
    path = resolve(base);
  if (within(repo, path)) throw new Error("Builder cache must be outside the checkout");
  const uid = process.platform === "win32" ? undefined : process.getuid?.();
  for (let p = path; ; p = dirname(p)) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (st && uid !== undefined && p === path && (st.mode & 0o077) !== 0)
      throw new Error("Private cache requires mode 0700: " + p);
    if (
      st &&
      (!st.isDirectory() ||
        (uid !== undefined &&
          ((p === path ? st.uid !== uid : st.uid !== uid && st.uid !== 0) ||
            ((st.mode & 0o022) !== 0 &&
              !(p !== path && st.uid === 0 && (st.mode & 0o1000) !== 0)))))
    )
      throw new Error("Untrusted builder cache directory: " + p);
    if (p === dirname(p)) break;
  }
}
function regular(file: string, executable = false) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st?.isFile()) return false;
  if (process.platform === "win32") return true;
  return (
    st.uid === process.getuid?.() &&
    (st.mode & 0o022) === 0 &&
    (!executable || (st.mode & 0o100) !== 0)
  );
}
export async function digest(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
async function cached(dir: string, key: string) {
  try {
    if (!lstatSync(dir).isDirectory()) return undefined;
    const manifest = join(dir, "manifest.json");
    if (!regular(manifest) || lstatSync(manifest).size > 2048) return undefined;
    const m: unknown = JSON.parse(readFileSync(manifest, "utf8"));
    if (
      typeof m !== "object" ||
      m === null ||
      !("key" in m) ||
      m.key !== key ||
      !("sha256" in m) ||
      typeof m.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(m.sha256)
    )
      return undefined;
    const bin = join(dir, m.sha256 + (process.platform === "win32" ? ".exe" : ""));
    if (regular(bin, true) && (await digest(bin)) === m.sha256) return bin;
  } catch {
    /* Missing, incomplete, corrupt or concurrently replaced: rebuild, never execute. */
  }
  return undefined;
}
export async function getBuilder(
  base: string,
  key: string,
  compile: ((file: string) => Promise<void>) | undefined,
) {
  if (!/^[a-f0-9]{64}$/u.test(key)) throw new Error("Invalid builder cache key");
  trusted(base);
  const dir = join(base, key);
  if (lstatSync(dir, { throwIfNoEntry: false })) trusted(dir);
  const hit = await cached(dir, key);
  if (hit) return { file: hit, reused: true };
  if (!compile) return undefined;
  mkdirSync(base, { recursive: true, mode: 0o700 });
  if (!lstatSync(base).isDirectory()) throw new Error("Refusing symlinked cache root");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error("Refusing symlinked builder entry");
  const release = await acquire(join(dir, "compile.lock"), 120_000);
  try {
    const raced = await cached(dir, key);
    if (raced) return { file: raced, reused: true };
    const temp = mkdtempSync(join(dir, ".building-"));
    try {
      const binary = join(temp, "builder" + (process.platform === "win32" ? ".exe" : ""));
      await compile(binary);
      if (!regular(binary)) throw new Error("Compiler produced no regular binary");
      if (process.platform !== "win32") chmodSync(binary, 0o700);
      const sha256 = await digest(binary);
      const dest = join(dir, sha256 + (process.platform === "win32" ? ".exe" : ""));
      // Hash-named executables remain safe for concurrent readers. Publish the manifest last.
      if (!regular(dest, true) || (await digest(dest)) !== sha256) renameSync(binary, dest);
      const manifest = join(temp, "manifest.json");
      writeFileSync(manifest, JSON.stringify({ key, sha256 }), { mode: 0o600 });
      renameSync(manifest, join(dir, "manifest.json"));
      return { file: dest, reused: false };
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  } finally {
    release();
  }
}
