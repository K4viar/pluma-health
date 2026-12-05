import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const uvRelease =
  "https://github.com/astral-sh/uv/releases/download/0.13.10/uv-x86_64-pc-windows-msvc.zip";
const archiveHash = "297b3881fe1adfb922becc2c1613202abb41dc83ea5ff43d472aa087ca1f8683";
const executableHash = "9f9f3631112f847c81b2063637ce01f4dd8d65e8ac2a8f4bb1c121f7effa5c76";

function hash(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

// App-local Microsoft redistributable files from the licensed Visual Studio build toolchain.
function exportVcRuntime(output: string) {
  const explicit = process.env.MEDSUITE_VC_REDIST_DIR;
  const vswhere = join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe",
  );
  const roots = [process.env.VCToolsRedistDir];
  if (!explicit && process.platform === "win32" && existsSync(vswhere)) {
    const found = Bun.spawnSync([
      vswhere,
      "-latest",
      "-products",
      "*",
      "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
      "-property",
      "installationPath",
    ]);
    const installation = found.stdout.toString().trim();
    if (installation) {
      const redist = join(installation, "VC", "Redist", "MSVC");
      if (existsSync(redist))
        roots.push(
          ...readdirSync(redist)
            .toSorted((a, b) => b.localeCompare(a, undefined, { numeric: true }))
            .map((version) => join(redist, version)),
        );
    }
  }
  const candidates = explicit
    ? [explicit]
    : roots.flatMap((root) =>
        root && existsSync(join(root, "x64"))
          ? readdirSync(join(root, "x64"))
              .filter((name) => /^Microsoft\.VC\d+\.CRT$/u.test(name))
              .toSorted((a, b) => b.localeCompare(a, undefined, { numeric: true }))
              .map((name) => join(root, "x64", name))
          : [],
      );
  const required = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"];
  const source = candidates.find((dir) => required.every((name) => existsSync(join(dir, name))));
  if (!source)
    throw new Error(
      "Windows packaging requires the Microsoft Visual C++ x64 redistributable DLL directory (MEDSUITE_VC_REDIST_DIR or Visual Studio C++ build tools).",
    );
  const target = join(output, "vc-runtime");
  mkdirSync(target, { recursive: true });
  for (const name of readdirSync(source))
    if (/^(?:msvcp140|vcruntime140|concrt140|vccorlib140)[a-z0-9_]*\.dll$/iu.test(name))
      copyFileSync(join(source, name), join(target, name));
}

const unixUv = {
  "linux-x64": [
    "x86_64-unknown-linux-gnu",
    "bf65ac1a0af10f92c522d91ac096c7c0a39657647b155577e7836c2cbbb4526c",
  ],
  "darwin-arm64": [
    "aarch64-apple-darwin",
    "e419bf07533bdbf48795fc793601c834dd79db57a8c49ce8e25cfe3a8639958d",
  ],
  "darwin-x64": [
    "x86_64-apple-darwin",
    "153e03197588204c04fc4c81cc4bafbfa4280222a385e4ee36a87aeec0ae63b4",
  ],
} as const;

export async function exportPortableResources(root: string, output: string, target: string) {
  const source = join(root, "apps", "local-ai");
  const localAi = join(output, "local-ai");
  const project = join(localAi, "portable");
  mkdirSync(project, { recursive: true });
  for (const sidecar of ["ocr_sidecar.py", "pii_sidecar.py"])
    copyFileSync(join(source, sidecar), join(localAi, sidecar));
  if (target === "windows-x64") exportVcRuntime(output);
  for (const profile of ["cpu", "ocr"]) {
    mkdirSync(join(project, profile), { recursive: true });
    for (const filename of ["pyproject.toml", "uv.lock"])
      copyFileSync(join(source, "portable", profile, filename), join(project, profile, filename));
  }
  for (const filename of ["pyproject.toml", "uv.lock", "speech-test.pcm", "ocr-test.png"])
    copyFileSync(join(source, "portable", filename), join(project, filename));
  if (target !== "windows-x64") {
    const entry = Object.entries(unixUv).find(([key]) => key === target)?.[1];
    if (!entry) throw new Error("Unsupported portable resource target: " + target);
    const [triple, expected] = entry;
    const name = "uv-" + triple;
    const cache = join(root, "output", "build-tools", "uv", target);
    mkdirSync(cache, { recursive: true });
    const archive = join(cache, name + ".tar.gz");
    if (!existsSync(archive) || hash(archive) !== expected) {
      const response = await fetch(
        "https://github.com/astral-sh/uv/releases/download/0.13.10/" + name + ".tar.gz",
        { signal: AbortSignal.timeout(90_000) },
      );
      if (!response.ok) throw new Error("Não foi possível baixar uv.");
      await Bun.write(archive, response);
    }
    if (hash(archive) !== expected) throw new Error("Arquivo uv com SHA-256 inesperado.");
    const child = Bun.spawn(["tar", "-xf", archive, "-C", cache], {
      stdout: "inherit",
      stderr: "inherit",
    });
    if ((await child.exited) !== 0) throw new Error("Falha ao extrair uv.");
    const uv = join(output, "uv");
    copyFileSync(join(cache, name, "uv"), uv);
    if (process.platform !== "win32") chmodSync(uv, 0o755);
    return;
  }
  const uv = join(output, "uv.exe");
  if (existsSync(uv) && hash(uv) === executableHash) return;
  const cache = join(root, "output", "build-tools", "uv");
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, "uv.zip");
  if (!existsSync(archive) || hash(archive) !== archiveHash) {
    const response = await fetch(uvRelease, { signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error("Não foi possível baixar o uv do pacote desktop.");
    await Bun.write(archive, response);
  }
  if (hash(archive) !== archiveHash) throw new Error("Arquivo uv com SHA-256 inesperado.");
  const tar = process.platform === "win32" ? "tar.exe" : "tar";
  const child = Bun.spawn([tar, "-xf", archive, "-C", cache, "uv.exe"], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await child.exited) !== 0) throw new Error("Falha ao extrair o uv do pacote desktop.");
  const extracted = join(cache, "uv.exe");
  if (hash(extracted) !== executableHash) throw new Error("Executável uv com SHA-256 inesperado.");
  copyFileSync(extracted, uv);
}
