import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const directory = mkdtempSync(join(tmpdir(), "pluma-bridge-ai-"));
try {
  const install = Bun.spawnSync(
    ["uv", "run", "--no-project", "--python", "3.13.16", "apps/local-ai/install.py", "--ocr-only"],
    {
      env: { ...process.env, PEP_LOCAL_LOCAL_AI_DIR: directory },
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  if (install.exitCode !== 0) throw new Error("Unable to install isolated OCR");
  const build = Bun.spawnSync([process.execPath, "run", "--filter", "@medsuite/desktop", "build"], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if (build.exitCode !== 0) throw new Error("Unable to build Desktop");
  const tests = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(import.meta.resolve("@playwright/test/cli")),
      "test",
      "--config",
      "quality/e2e-bridge/playwright.config.ts",
    ],
    {
      env: { ...process.env, PLUMA_BRIDGE_TEST_AI_DIRECTORY: directory },
      stdout: "inherit",
      stderr: "inherit",
      stdin: "inherit",
    },
  );
  process.exitCode = await tests.exited;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
