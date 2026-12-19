import { parseArgs } from "node:util";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { brotliCompressSync, constants } from "node:zlib";
import { exportPortableResources } from "./portable-resources";
import { Schema } from "effect";
const root = resolve(import.meta.dir, ".."),
  dist = join(root, "apps/web/dist");
const expectedBunVersion = readFileSync(join(root, ".bun-version"), "utf8").trim();
if (Bun.version !== expectedBunVersion)
  throw new Error(`Use Bun ${expectedBunVersion} for reproducible release artifacts`);
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    target: { type: "string" },
    outfile: { type: "string" },
    "lean-bin": { type: "string" },
    "skip-web": { type: "boolean" },
    "telemetry-relay-url": { type: "string" },
  },
  strict: true,
});
const telemetryRelayUrl =
  values["telemetry-relay-url"] ?? process.env.PLUMA_RELEASE_RELAY_URL ?? "";
if (telemetryRelayUrl) {
  const url = new URL(telemetryRelayUrl);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Telemetry relay must be a public HTTPS origin");
}
const hostTarget =
  "bun-" + (process.platform === "win32" ? "windows" : process.platform) + "-" + process.arch;
const target = values.target ?? hostTarget;
// Bun AOT only supports the host target. Keep cross-builds and explicit baseline CPUs portable.
const aot = target === hostTarget;
const targetParts = /^bun-(windows|linux|darwin)-(x64|arm64)(?:-baseline)?$/u.exec(target);
if (!targetParts) throw new Error("Unsupported release target");
const [, platform, arch] = targetParts;
const leanTarget = `bun-${platform}-${arch}`;
const leanName = platform === "windows" ? "medcalc_native.exe" : "medcalc_native";
if (!values["lean-bin"] && leanTarget !== hostTarget)
  throw new Error(
    `Cross-platform build for ${target} requires --lean-bin <path to ${leanName}> from the target platform`,
  );
const leanSource = resolve(
  values["lean-bin"] ?? join(root, "formal/medcalc-lean/.lake/build/bin", leanName),
);
if (!statSync(leanSource, { throwIfNoEntry: false })?.isFile())
  throw new Error(
    `Native Lean engine missing at "${leanSource}". Run bun run lean:verify -- --check-only on the target platform.`,
  );
if ((await executableTarget(Bun.file(leanSource))) !== leanTarget)
  throw new Error(`Native Lean engine at "${leanSource}" does not match ${leanTarget}`);

const outfile = resolve(
  values.outfile ??
    join(root, "output/release", platform === "windows" ? "pluma-health.exe" : "pluma-health"),
);
const leanOutput = join(dirname(outfile), leanName);
if (outfile === leanOutput || outfile === leanSource)
  throw new Error("The server and native Lean engine require different output filenames");

async function executableTarget(file: Bun.BunFile): Promise<string | undefined> {
  const header = Buffer.from(await file.slice(0, 64).arrayBuffer());
  if (header.length < 64) return undefined;
  if (header.readUInt32LE(0) === 0x464c457f && header[4] === 2 && header[5] === 1) {
    const type = header.readUInt16LE(16);
    if (type !== 2 && type !== 3) return undefined;
    const machine = header.readUInt16LE(18);
    return machine === 62 ? "bun-linux-x64" : machine === 183 ? "bun-linux-arm64" : undefined;
  }
  if (header.readUInt32LE(0) === 0xfeedfacf && header.readUInt32LE(12) === 2) {
    const cpu = header.readUInt32LE(4);
    return cpu === 0x01000007
      ? "bun-darwin-x64"
      : cpu === 0x0100000c
        ? "bun-darwin-arm64"
        : undefined;
  }
  if (header.readUInt16LE(0) === 0x5a4d) {
    const offset = header.readUInt32LE(0x3c);
    const pe = Buffer.from(await file.slice(offset, offset + 26).arrayBuffer());
    if (pe.length < 26 || pe.readUInt32LE(0) !== 0x4550 || pe.readUInt16LE(24) !== 0x20b)
      return undefined;
    const flags = pe.readUInt16LE(22);
    if (!(flags & 0x2) || flags & 0x2000) return undefined;
    const machine = pe.readUInt16LE(4);
    return machine === 0x8664
      ? "bun-windows-x64"
      : machine === 0xaa64
        ? "bun-windows-arm64"
        : undefined;
  }
  return undefined;
}

if (!values["skip-web"]) {
  const child = Bun.spawn([process.execPath, "run", "--filter", "@pluma/web", "build"], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, NODE_ENV: "production" },
  });
  if ((await child.exited) !== 0) throw new Error("Web build failed");
}
if (!existsSync(join(dist, "index.html"))) throw new Error("Build the web assets first");
mkdirSync(dirname(outfile), { recursive: true });
const allowed = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".bcmap",
  ".gz",
  ".pfb",
  ".md",
  ".json",
]);
const licenseFiles = new Set([
  "LICENSE",
  "NOTICE",
  "lean-LICENSE",
  "lean-LICENSES",
  "LICENSE_FOXIT",
  "LICENSE_LIBERATION",
]);
const files: string[] = [];
function visit(directory: string, prefix: string) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error("Release assets may not be symlinks");
    const path = join(directory, entry.name),
      name = prefix + entry.name;
    if (entry.isDirectory()) visit(path, name + "/");
    else if (allowed.has(extname(entry.name)) || licenseFiles.has(entry.name)) files.push(name);
  }
}
visit(dist, "");
const metadata = outfile + ".meta.json";
const assetManifest = resolve(outfile, "..", "pluma-assets-manifest.json");
const stage = mkdtempSync(join(tmpdir(), "pluma-release-assets-"));
try {
  const assets = join(stage, "web");
  mkdirSync(assets);
  function embed(bytes: Uint8Array) {
    const hash = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(join(assets, hash), bytes);
    return hash;
  }
  const entries = files.map((file) => {
    const url = "/" + file;
    const bytes = readFileSync(join(dist, file));
    if (/\.(?:html|m?js|css|svg|json|md)$/u.test(file)) {
      const gzip = Bun.gzipSync(bytes);
      const br = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
      // Keep both wire encodings only when together they cost less than the original.
      if (br.length + gzip.length < bytes.length) return { url, br: embed(br), gzip: embed(gzip) };
    }
    return { url, identity: embed(bytes) };
  });
  const stagedManifest = join(stage, "pluma-assets-manifest.json");
  writeFileSync(stagedManifest, JSON.stringify(entries));
  async function compile(path: string, ...flags: string[]) {
    const child = Bun.spawn(
      [
        process.execPath,
        "build",
        "--compile",
        ...(aot ? ["--aot", "--trim", "--no-compile-function-source"] : []),
        ...flags,
        "--target=" + target,
        "--outfile=" + path,
        ...(path === outfile ? ["--metafile=" + metadata] : []),
        "--define=PLUMA_RELEASE_RELAY_URL=" + JSON.stringify(telemetryRelayUrl),
        "--no-compile-autoload-dotenv",
        "--no-compile-autoload-bunfig",
        "--no-compile-autoload-tsconfig",
        "--no-compile-autoload-package-json",
        "--asset=" + assets,
        "--asset=" + stagedManifest,
        "apps/server/src/server.ts",
        "packages/server-runtime/src/services/clinical-archive-worker.ts",
      ],
      { cwd: root, stdout: "inherit", stderr: "inherit" },
    );
    if ((await child.exited) !== 0) throw new Error("Standalone compilation failed");
  }

  if (aot && platform === "linux") {
    // Bun can record startup order only on Linux. Never use the operator's home or vault.
    const recorder = join(stage, "recorder");
    const order = join(stage, "startup.order");
    await compile(recorder, "--aot-record-order");
    const run = Bun.spawnSync(
      [
        recorder,
        "--desktop-shell",
        "--no-open",
        "--host",
        "127.0.0.1",
        "--port",
        "0",
        "--vault",
        join(stage, "profile.plumavault"),
        "--shutdown-on-stdin-close",
      ],
      {
        cwd: stage,
        env: {
          HOME: stage,
          TMPDIR: stage,
          PLUMA_DISABLE_OS_KEYRING: "1",
          BUN_AOT_ORDER_OUT: order,
        },
        stdin: "ignore",
        stderr: "inherit",
        timeout: 30_000,
      },
    );
    if (!run.success || !run.stdout.includes("native-server.ready") || !statSync(order).size)
      throw new Error("Failed to record standalone startup");
    await compile(outfile, "--aot-order=" + order);
  } else await compile(outfile);
  copyFileSync(stagedManifest, assetManifest);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
const manifest = Schema.decodeUnknownSync(
  Schema.Struct({ inputs: Schema.Record(Schema.String, Schema.Unknown) }),
)(JSON.parse(readFileSync(metadata, "utf8")));
if (
  Object.keys(manifest.inputs).some((path) =>
    /better-sqlite3|sqlcipher|@hono[+/]node-server|@hono[+/]node-ws/u.test(path),
  )
)
  throw new Error("Legacy runtime dependency reached the release artifact");
if (leanSource !== leanOutput) copyFileSync(leanSource, leanOutput);
const nemotronOutput = join(dirname(outfile), "nemotron");
mkdirSync(nemotronOutput, { recursive: true });
for (const name of ["sidecar.py", "streaming_state.py", "refinement.py", "refinement_worker.py"])
  copyFileSync(join(root, "apps/nemotron", name), join(nemotronOutput, name));
copyFileSync(
  join(root, "packages/contracts/src/realtime/funnel1-defaults.json"),
  join(nemotronOutput, "funnel1-defaults.json"),
);
if (process.platform !== "win32" && platform !== "windows") chmodSync(leanOutput, 0o755);
if (((platform === "windows" || platform === "linux") && arch === "x64") || platform === "darwin")
  await exportPortableResources(root, dirname(outfile), platform + "-" + arch);
const receipt = {
  version: 1,
  target,
  runtime: Bun.version,
  aot,
  executable: outfile,
  bytes: statSync(outfile).size,
  sha256: createHash("sha256").update(readFileSync(outfile)).digest("hex"),
  nativeEngine: {
    filename: leanName,
    bytes: statSync(leanOutput).size,
    sha256: createHash("sha256").update(readFileSync(leanOutput)).digest("hex"),
  },
  embeddedAssets: files.length,
  dotenvAutoload: false,
  bunfigAutoload: false,
};
writeFileSync(outfile + ".receipt.json", JSON.stringify(receipt, null, 2) + "\n");
console.log(JSON.stringify(receipt));
