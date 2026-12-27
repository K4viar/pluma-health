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

export function watchWorkspaceAccess(
  hub: Hub,
  onLoss: (reason: "denied" | "disconnected", unconfirmed: boolean) => void,
  hasPendingMutations?: () => boolean,
) {
  let active = true;
  const loseAccess = (reason: "denied" | "disconnected") => {
    if (!active) return;
    active = false;
    const unconfirmed =
      hub.formDrafts.hasUnconfirmed() ||
      Boolean(hasPendingMutations?.()) ||
      Boolean(pendingMutationCheckers.get(hub)?.());
    hub.invalidate();
    onLoss(reason, unconfirmed);
  };
  const unsubscribe = hub.observeDenied(() => loseAccess("denied"));
  const unsubscribeTransport = hub.observeTransportError(() => loseAccess("disconnected"));
  return {
    sessionChanged: () => loseAccess("denied"),
    connectionChanged(this: void, status: ConnectionStatus) {
      if (status === "reconnecting" || status === "offline" || status === "server-error")
        loseAccess("disconnected");
    },
    dispose(this: void) {
      active = false;
      unsubscribe();
      unsubscribeTransport();
    },
  };
}
