import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { fallback, publishBuild, withOutputLock } from "./build";
import { getBuilder } from "./cache";
import { fingerprint, inputs, localGraph, root, supported, toolchain } from "./inputs";

import { within } from "./paths";

let dir: string;
const key = "a".repeat(64);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pluma-aot-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
describe("private exact-key builder cache", () => {
  test("missing entries never execute; hits avoid compilation; stale and corrupt entries recover", async () => {
    let calls = 0;
    const compile = async (file: string) => {
      writeFileSync(file, "synthetic: " + ++calls);
    };
    expect(await getBuilder(dir, key, undefined)).toBeUndefined();
    const a = await getBuilder(dir, key, compile);
    expect(a?.reused).toBe(false);
    expect((await getBuilder(dir, key, compile))?.file).toBe(a!.file);
    expect(calls).toBe(1);
    writeFileSync(a!.file, "truncated");
    expect(await getBuilder(dir, key, undefined)).toBeUndefined();
    const b = await getBuilder(dir, key, compile);
    expect(b?.reused).toBe(false);
    const manifest = join(dir, key, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ key: "b".repeat(64), sha256: "0".repeat(64) }));
    expect(await getBuilder(dir, key, undefined)).toBeUndefined();
    writeFileSync(manifest, "{");
    expect(await getBuilder(dir, key, undefined)).toBeUndefined();
    expect(calls).toBe(2);
  });
  test("private simultaneous compilers never expose partial or mixed entries", async () => {
    let next = 0;
    const compile = async (file: string) => {
      const n = ++next;
      writeFileSync(file, "partial");
      await Bun.sleep(8);
      writeFileSync(file, "done" + n);
    };
    const [a, b] = await Promise.all([
      getBuilder(dir, key, compile),
      getBuilder(dir, key, compile),
    ]);
    expect(next).toBe(1);
    for (const record of [a, b, await getBuilder(dir, key, undefined)])
      expect(readFileSync(record!.file, "utf8")).toMatch(/^done[12]$/u);
    expect(readdirSync(join(dir, key)).some((n) => n.startsWith(".building-"))).toBe(false);
    const other = "c".repeat(64);
    await expect(
      getBuilder(dir, other, async (file) => {
        writeFileSync(file, "incomplete");
        throw new Error("compiler failed");
      }),
    ).rejects.toThrow("compiler failed");
    expect(await getBuilder(dir, other, undefined)).toBeUndefined();
  });
  test.skipIf(process.platform === "win32")(
    "never trust redirected, shared, or in-checkout executable paths",
    async () => {
      const real = mkdtempSync(join(dir, "real-"));
      const link = join(dir, "link");
      symlinkSync(real, link);
      await expect(getBuilder(link, key, undefined)).rejects.toThrow();
      chmodSync(real, 0o755);
      await expect(getBuilder(real, key, undefined)).rejects.toThrow();
      chmodSync(real, 0o777);
      await expect(getBuilder(real, key, undefined)).rejects.toThrow();
      await expect(
        getBuilder(join(root, "output", "untrusted-cache"), key, undefined),
      ).rejects.toThrow();
    },
  );
});
test("key tracks paths, exact bytes, runtime, config and local imports but not app sources", () => {
  const files = new Map([["asset", Buffer.from("1")]]),
    flags = { revision: "abc" };
  const base = fingerprint(flags, files);
  expect(fingerprint(flags, new Map([["asset", Buffer.from("2")]]))).not.toBe(base);
  expect(fingerprint(flags, new Map([["renamed", Buffer.from("1")]]))).not.toBe(base);
  expect(fingerprint({ revision: "other" }, files)).not.toBe(base);
  const real = inputs();
  expect(real.files).toContain("apps/web/vite.config.ts");
  expect(real.files).toContain("tooling/web-assets.ts");
  expect(real.files).toContain("apps/web/build-aot.ts");
  expect(real.files).toContain("docs/security-compliance.md");
  expect(real.files.some((n) => n.startsWith("apps/web/src/"))).toBe(false);
  expect(real.files.some((n) => n.startsWith("packages/medcalc-core/lean-engine/"))).toBe(true);
  expect(real.flags.includes("--aot-allow-code-from-disk")).toBe(false);
  expect([...localGraph(["apps/web/build-aot.ts"])]).toContain("tooling/web-assets.ts");
  expect(supported({ ...toolchain(), os: "win32", arch: "x64" }, false)).toBe(false);
});
const fail = async () => {
  throw new Error("AOT failed");
};
test("fallback is explicit and strict cannot silently succeed through Node", async () => {
  let called = 0;
  const backup = async () => {
    called++;
  };
  await expect(fallback("strict", fail, backup)).rejects.toThrow("AOT failed");
  expect(called).toBe(0);
  await fallback("auto", fail, backup);
  expect(called).toBe(1);
  await fallback("node", fail, backup);
  expect(called).toBe(2);
});
const emit = (variant: string) => async (out: string) => {
  mkdirSync(out);
  writeFileSync(join(out, "index.html"), variant);
  await Bun.sleep(3);
  writeFileSync(join(out, variant), variant);
};
test("failed output is isolated; concurrent publications have one complete final tree", async () => {
  const dest = join(dir, "dist");
  await publishBuild("first", emit("a"), dest);
  await expect(
    publishBuild(
      "bad",
      async (out) => {
        mkdirSync(out);
        writeFileSync(join(out, "partial"), "x");
        throw new Error("failed");
      },
      dest,
    ),
  ).rejects.toThrow();
  expect(readFileSync(join(dest, "index.html"), "utf8")).toBe("a");
  expect(existsSync(join(dest, "partial"))).toBe(false);
  await Promise.all([
    publishBuild("other", emit("b"), dest),
    publishBuild("next", emit("c"), dest),
  ]);
  const final = readFileSync(join(dest, "index.html"), "utf8");
  expect(readdirSync(dest).toSorted()).toEqual([final, "index.html"].toSorted());
});

test("a different Windows volume is outside the checkout", () => {
  expect(within("D:/repo", "C:/cache", win32)).toBe(false);
  expect(within("D:/repo", "D:/repo/cache", win32)).toBe(true);
  expect(within("D:/repo", "D:/repository", win32)).toBe(false);
});

test("two independent OS processes coalesce the same cold compilation", async () => {
  const marker = join(dir, "compiler-calls");
  // Each child imports the real cache but writes a tiny synthetic executable-shaped fixture.
  const source = `
    import { getBuilder } from ${JSON.stringify(join(root, "tooling/vite-aot/cache.ts"))};
    import { appendFileSync, writeFileSync } from "node:fs";
    await getBuilder(${JSON.stringify(dir)}, ${JSON.stringify(key)}, async p=>{
      appendFileSync(${JSON.stringify(marker)},"x");
      await Bun.sleep(80);
      writeFileSync(p,"synthetic builder");
    });
  `;
  const launch = () =>
    Bun.spawn([process.execPath, "-e", source], { stdout: "ignore", stderr: "inherit" });
  const results = await Promise.all([launch().exited, launch().exited]);
  expect(results).toEqual([0, 0]);
  expect(readFileSync(marker, "utf8")).toBe("x");
});
test.skipIf(process.platform === "win32")("explicit Node never silently uses a Bun shim", () => {
  symlinkSync(process.execPath, join(dir, "node"));
  const result = Bun.spawnSync([process.execPath, join(root, "tooling/vite-aot/build.ts")], {
    env: { ...process.env, PATH: dir, PLUMA_VITE_BUILD_MODE: "node" },
  });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("actual Node executable");
});

test("an in-place Node writer and a staged AOT publisher cannot interleave on dist", async () => {
  const dest = join(dir, "dist");
  mkdirSync(dest);
  const opened = Promise.withResolvers<void>(),
    releaseNode = Promise.withResolvers<void>(),
    aotReady = Promise.withResolvers<void>();
  const node = withOutputLock(dest, async () => {
    writeFileSync(join(dest, "index.html"), "node-start");
    opened.resolve();
    await releaseNode.promise;
    writeFileSync(join(dest, "node-only"), "old");
  });
  await opened.promise;
  const aot = publishBuild(
    "strict",
    async (out) => {
      mkdirSync(out);
      writeFileSync(join(out, "index.html"), "aot-final");
      aotReady.resolve();
    },
    dest,
  );
  await aotReady.promise;
  await Bun.sleep(60);
  expect(readFileSync(join(dest, "index.html"), "utf8")).toBe("node-start");
  releaseNode.resolve();
  await Promise.all([node, aot]);
  expect(readFileSync(join(dest, "index.html"), "utf8")).toBe("aot-final");
  expect(existsSync(join(dest, "node-only"))).toBe(false);
});
