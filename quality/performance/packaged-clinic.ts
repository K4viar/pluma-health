import { _electron as electron, type ElectronApplication } from "@playwright/test";
import { join } from "node:path";

export function launchPackagedClinic(executablePath: string, directory: string, vaultPath: string) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(?:PLUMA_|MEDCALC_LEAN_|ELECTRON_|NODE_OPTIONS$)/u.test(key))
      env[key] = value;
  }
  env["PLUMA_DISABLE_OS_KEYRING"] = "1";
  return electron.launch({
    executablePath,
    cwd: directory,
    env,
    args: [
      "--user-data-dir=" + join(directory, "profile"),
      "--vault=" + vaultPath,
      "--snapshot-directory=" + join(directory, "snapshots"),
      "--local-ai-directory=" + join(directory, "local-ai"),
      "--nemotron-directory=" + join(directory, "nemotron"),
      "--host=127.0.0.1",
      "--port=0",
    ],
    chromiumSandbox: true,
    timeout: 120_000,
  });
}

export async function inspectPackagedClinic(app: ElectronApplication) {
  const metadata = await app.evaluate(({ app: host }) => ({
    packaged: host.isPackaged,
    build: host.getVersion(),
    electron: process.versions.electron,
    resources: process.resourcesPath,
  }));
  if (!metadata.packaged) throw new Error("É necessário um aplicativo Electron empacotado.");

  const serverPath = join(
    metadata.resources,
    "server",
    process.platform === "win32" ? "pluma-health.exe" : "pluma-health",
  );
  const page = await app.firstWindow({ timeout: 120_000 });
  page.setDefaultTimeout(120_000);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//u);
  const origin = new URL(page.url()).origin;
  await page.bringToFront();
  return {
    page,
    origin,
    buildVersion: metadata.build,
    electronVersion: metadata.electron,
    serverPath,
  };
}
