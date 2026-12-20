import type { App } from "electron";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export function acquireDesktopInstance(
  app: Pick<App, "setPath" | "requestSingleInstanceLock">,
  appData: string,
  profile: string,
) {
  const key = createHash("sha256").update(resolve(profile).toLowerCase()).digest("hex");
  const lockDirectory = join(appData, ".pluma-health-instances", key);
  mkdirSync(lockDirectory, { recursive: true });
  app.setPath("userData", lockDirectory);
  return app.requestSingleInstanceLock();
}
