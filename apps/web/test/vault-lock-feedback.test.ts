import { expect, test } from "bun:test";
import { runLockAction, subscribeLockErrors } from "../src/components/lock-feedback";
import {
  clearVaultLockError,
  getVaultLockError,
  recordVaultLockError,
  subscribeVaultLockError,
} from "../src/lib/vault-lock-feedback";

test("vault lock failure persists across remounts and ignores already-locked responses", () => {
  clearVaultLockError();
  let notifications = 0;
  const unsubscribe = subscribeVaultLockError(() => {
    notifications += 1;
  });
  try {
    const serverError = Object.assign(new Error("Internal error"), { status: 500 });
    recordVaultLockError(serverError, "panel");
    expect(getVaultLockError()).toEqual({ error: serverError, source: "panel" });
    expect(notifications).toBe(1);

    recordVaultLockError(Object.assign(new Error("Already locked"), { status: 423 }), "panel");
    expect(getVaultLockError()).toBeNull();
    expect(notifications).toBe(2);

    recordVaultLockError(Object.assign(new Error("Unauthorized"), { status: 401 }), "shell");
    expect(getVaultLockError()).toBeNull();
  } finally {
    unsubscribe();
    clearVaultLockError();
  }
});

function failedLock(status: number) {
  return runLockAction("session", () => Promise.reject({ status }));
}

test("a failed session lock reaches the next shell once, unless access already ended", async () => {
  const errors: string[] = [];
  await expect(failedLock(500)).rejects.toMatchObject({ status: 500 });
  subscribeLockErrors((kind) => errors.push(kind))();
  await expect(failedLock(401)).rejects.toMatchObject({ status: 401 });
  subscribeLockErrors((kind) => errors.push(kind))();
  expect(errors).toEqual(["session"]);
});
