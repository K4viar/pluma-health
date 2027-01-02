import type { ConnectionStatus } from "@pluma/client-runtime/connection";
import type { Hub } from "./hub";

const pendingMutationCheckers = new WeakMap<Hub, () => boolean>();

export function registerPendingMutationsChecker(
  hub: Hub,
  hasPendingMutations: () => boolean,
): () => void {
  pendingMutationCheckers.set(hub, hasPendingMutations);
  return () => {
    if (pendingMutationCheckers.get(hub) === hasPendingMutations) {
      pendingMutationCheckers.delete(hub);
    }
  };
}

const defaultCaptureDisconnectGraceMs = 25_000;

export function watchWorkspaceAccess(
  hub: Hub,
  onLoss: (reason: "denied" | "disconnected", unconfirmed: boolean) => void,
  hasPendingMutations?: () => boolean,
  options?: { readonly captureDisconnectGraceMs?: number },
) {
  let active = true;
  let disconnectGraceTimer: ReturnType<typeof setTimeout> | undefined;
  const graceMs = options?.captureDisconnectGraceMs ?? defaultCaptureDisconnectGraceMs;
  const clearDisconnectGrace = () => {
    if (disconnectGraceTimer !== undefined) {
      clearTimeout(disconnectGraceTimer);
      disconnectGraceTimer = undefined;
    }
  };
  const loseAccess = (reason: "denied" | "disconnected") => {
    if (!active) return;
    active = false;
    clearDisconnectGrace();
    const unconfirmed =
      hub.formDrafts.hasUnconfirmed() ||
      Boolean(hasPendingMutations?.()) ||
      Boolean(pendingMutationCheckers.get(hub)?.());
    hub.invalidate();
    onLoss(reason, unconfirmed);
  };
  const handleDisconnect = () => {
    if (!active) return;
    if (!hub.isCapturing() || graceMs <= 0) {
      loseAccess("disconnected");
      return;
    }
    if (disconnectGraceTimer !== undefined) return;
    disconnectGraceTimer = setTimeout(() => {
      disconnectGraceTimer = undefined;
      loseAccess("disconnected");
    }, graceMs);
  };
  const unsubscribe = hub.observeDenied(() => loseAccess("denied"));
  const unsubscribeTransport = hub.observeTransportError(handleDisconnect);
  const unsubscribeCapturing = hub.observeCapturing((capturing) => {
    if (!capturing && disconnectGraceTimer !== undefined) {
      loseAccess("disconnected");
    }
  });
  return {
    sessionChanged: () => loseAccess("denied"),
    connectionChanged(this: void, status: ConnectionStatus) {
      if (status === "auth-error") {
        loseAccess("denied");
        return;
      }
      if (status === "connected") {
        clearDisconnectGrace();
        return;
      }
      if (status === "reconnecting" || status === "offline" || status === "server-error") {
        handleDisconnect();
      }
    },
    dispose(this: void) {
      active = false;
      clearDisconnectGrace();
      unsubscribe();
      unsubscribeTransport();
      unsubscribeCapturing();
    },
  };
}
