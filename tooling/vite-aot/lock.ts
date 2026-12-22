import { lstatSync, mkdirSync, rmdirSync } from "node:fs";
// Private OS directory creation arbitrates between separate processes. A lock is never stolen.
export async function acquire(
  lock: string,
  timeout: number,
  deadline = Date.now() + timeout,
): Promise<() => void> {
  try {
    mkdirSync(lock, { mode: 0o700 });
    return () => rmdirSync(lock);
  } catch (error) {
    const existing = lstatSync(lock, { throwIfNoEntry: false });
    if (
      !(error instanceof Error && "code" in error && error.code === "EEXIST") ||
      Date.now() >= deadline ||
      (existing && (!existing.isDirectory() || Date.now() - existing.mtimeMs > timeout * 2))
    )
      throw new Error("Could not acquire " + lock + "; check for a stopped or active publisher", {
        cause: error,
      });
    await Bun.sleep(40);
    return acquire(lock, timeout, deadline);
  }
}
