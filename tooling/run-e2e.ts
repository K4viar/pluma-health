import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function hasInstalledOcr(directory: string): boolean {
  const python = join(
    directory,
    "ocr-venv",
    process.platform === "win32" ? "Scripts" : "bin",
    process.platform === "win32" ? "python.exe" : "python",
  );
  return (
    existsSync(python) &&
    existsSync(join(directory, "ocr_sidecar.py")) &&
    existsSync(join(directory, "models", "ocr-por", "por.traineddata"))
  );
}

const useStatic = process.env.PEP_LOCAL_E2E_STATIC === "1";
if (useStatic && !existsSync(resolve("apps/web/dist/index.html"))) {
  throw new Error(
    "Static E2E mode requires built web assets at apps/web/dist/index.html. Run bun run --filter @medsuite/web build first.",
  );
}

const directory = mkdtempSync(join(tmpdir(), "pluma-native-e2e-"));
const api = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("reserved") });
const web = useStatic
  ? undefined
  : Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("reserved") });
const apiPort = api.port;
const webPort = useStatic ? apiPort : web?.port;
await api.stop(true);
await web?.stop(true);
if (!apiPort || !webPort) {
  rmSync(directory, { recursive: true, force: true });
  throw new Error("Unable to reserve test ports");
}

const skipOcr = process.env.PEP_LOCAL_E2E_SKIP_OCR === "1";
const existingLocalAi = process.env.PEP_LOCAL_LOCAL_AI_DIR?.trim();
let ocrDirectory: string | undefined;
if (!skipOcr) {
  if (existingLocalAi && hasInstalledOcr(resolve(existingLocalAi))) {
    ocrDirectory = resolve(existingLocalAi);
  } else {
    ocrDirectory = join(directory, "local-ai");
    const installer = Bun.spawnSync(
      [
        "uv",
        "run",
        "--no-project",
        "--python",
        "3.13.16",
        "apps/local-ai/install.py",
        "--ocr-only",
      ],
      {
        env: { ...process.env, PEP_LOCAL_LOCAL_AI_DIR: ocrDirectory },
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    if (installer.exitCode !== 0) {
      rmSync(directory, { recursive: true, force: true });
      throw new Error("Unable to install the pinned OCR engine for browser tests");
    }
  }
}

const child = spawn(
  process.execPath,
  [fileURLToPath(import.meta.resolve("@playwright/test/cli")), "test", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...process.env,
      PEP_LOCAL_E2E_ROOT: directory,
      ...(ocrDirectory ? { PEP_LOCAL_LOCAL_AI_DIR: ocrDirectory } : {}),
      PEP_LOCAL_TEST_VAULT_PATH: join(directory, "clinic.pepvault"),
      PEP_LOCAL_TEST_API_PORT: String(apiPort),
      PEP_LOCAL_TEST_WEB_PORT: String(webPort),
      PEP_LOCAL_TEST_API_URL: "http://127.0.0.1:" + apiPort,
    },
  },
);
const stop = () => {
  child.kill("SIGTERM");
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
try {
  process.exitCode = await new Promise<number>((resolveExit, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolveExit(code ?? 1));
  });
} finally {
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
  rmSync(directory, { recursive: true, force: true });
}
