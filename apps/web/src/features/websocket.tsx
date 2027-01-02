import { invalidateDraftSnapshot } from "@pluma/client-runtime/operations";
import { invalidateWorkspaceKey } from "../lib/invalidate-directory";
import { useAtomValue } from "@effect/atom-react";
import { serverConnectionAtom, type ConnectionStatus } from "@pluma/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { clientRuntime } from "../connection/runtime";
import { clearPrivateClientState } from "../lib/access-scope";
import { connectionRegistry } from "../lib/api/client";

const AuthenticatedEvents = createContext(false);

export function WebSocketProvider({
  authenticated,
  children,
}: {
  authenticated: boolean;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const profileKey = useSyncExternalStore(connectionRegistry.subscribe, getWebSocketProfileKey);

  useEffect(() => {
    const profile = connectionRegistry.getActive();
    if (!authenticated || !profileKey || !profile) return undefined;
    const stop = clientRuntime.serverEvents.listen({
      profile,
      webSocketCtor: WebSocket,
      http: clientRuntime.http,
      newNonce: () => crypto.randomUUID(),
      onConnected: () =>
        connectionRegistry.upsert({ ...profile, lastConnectedAt: new Date().toISOString() }),
      cache: {
        invalidate: (queryKey) => void invalidateWorkspaceKey(queryClient, queryKey),
        invalidateDraft: (queryKey, revision) =>
          void invalidateDraftSnapshot(queryClient, queryKey, revision),
        setSession: (key, session) => queryClient.setQueryData(key, session),
        updateJob: (key, update) => queryClient.setQueryData(key, update),
        clearPrivate: () => void clearPrivateClientState(queryClient),
      },
    });
    const probe = () => clientRuntime.serverEvents.probeNow();
    const onVisibility = () => {
      if (document.visibilityState === "visible") probe();
    };
    window.addEventListener("online", probe);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("online", probe);
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [authenticated, profileKey, queryClient]);

  return (
    <AuthenticatedEvents.Provider value={authenticated}>{children}</AuthenticatedEvents.Provider>
  );
}

export function useWebSocketStatus() {
  const authenticated = useContext(AuthenticatedEvents);
  const connection = useAtomValue(serverConnectionAtom);
  const status: "disabled" | ConnectionStatus = authenticated ? connection.status : "disabled";
  return { ...connection, status, renewSession: clientRuntime.serverEvents.renewSession };
}

function getWebSocketProfileKey(): string {
  const profile = connectionRegistry.getActive();
  return profile ? JSON.stringify([profile.id, profile.wsBaseUrl]) : "";
}
