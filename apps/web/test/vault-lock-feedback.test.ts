import { expect, test } from "bun:test";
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
