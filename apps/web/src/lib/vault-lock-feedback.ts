type Listener = () => void;

export type VaultLockErrorSource = "panel" | "shell";

export interface VaultLockFailure {
  readonly error: unknown;
  readonly source: VaultLockErrorSource;
}

let pendingVaultLockFailure: VaultLockFailure | null = null;
const listeners = new Set<Listener>();

function notify() {
  for (const listener of listeners) listener();
}

function isAlreadyLockedError(error: unknown): boolean {
  const status =
    error && typeof error === "object" && "status" in error && typeof error.status === "number"
      ? error.status
      : null;
  return status === 401 || status === 423;
}

/**
 * Persists a vault lock failure across the access-gate unmount/remount cycle
 * triggered by pausePrivateAccess() / resumePrivateAccess().
 */
export function recordVaultLockError(error: unknown, source: VaultLockErrorSource): void {
  if (isAlreadyLockedError(error)) {
    clearVaultLockError();
    return;
  }
  pendingVaultLockFailure = { error, source };
  notify();
}

export function clearVaultLockError(): void {
  if (pendingVaultLockFailure === null) return;
  pendingVaultLockFailure = null;
  notify();
}

export function getVaultLockError(): VaultLockFailure | null {
  return pendingVaultLockFailure;
}

export function subscribeVaultLockError(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
