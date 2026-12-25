export type LockKind = "session" | "vault";

/** Mensagem de falha ao bloquear sessão/trancar cofre (A-06). */
export function lockErrorMessage(kind: LockKind): string {
  return kind === "vault"
    ? "Não foi possível trancar o cofre. Ele continua aberto — tente novamente."
    : "Não foi possível bloquear a sessão. Ela continua ativa — tente novamente.";
}

type LockErrorListener = (kind: LockKind) => void;
const listeners = new Set<LockErrorListener>();
let pendingLockError: LockKind | null = null;

function isAlreadyLockedError(error: unknown): boolean {
  const status =
    error && typeof error === "object" && "status" in error && typeof error.status === "number"
      ? error.status
      : null;
  return status === 401 || status === 423;
}

/**
 * Registra falha de bloqueio mesmo quando o Shell desmonta durante
 * pausePrivateAccess() e remonta após resumePrivateAccess().
 */
export function reportLockError(kind: LockKind, error?: unknown): void {
  if (isAlreadyLockedError(error)) return;
  if (listeners.size > 0) {
    for (const listener of listeners) listener(kind);
    return;
  }
  pendingLockError = kind;
}

export function clearPendingLockError(): void {
  pendingLockError = null;
}

export function subscribeLockErrors(listener: LockErrorListener): () => void {
  listeners.add(listener);
  if (pendingLockError) {
    const next = pendingLockError;
    pendingLockError = null;
    listener(next);
  }
  return () => {
    listeners.delete(listener);
  };
}

export async function runLockAction(kind: LockKind, action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
    clearPendingLockError();
  } catch (error) {
    reportLockError(kind, error);
    throw error;
  }
}
