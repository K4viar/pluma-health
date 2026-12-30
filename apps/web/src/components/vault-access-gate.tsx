import { useAtomValue } from "@effect/atom-react";
import { authorizationIdentity, serverConnectionAtom } from "@pluma/client-runtime";
import {
  cleanDisconnectOfflineMessage,
  cleanDisconnectServerMessage,
  unconfirmedWriteDisconnectMessage,
  unconfirmedWriteDisconnectTitle,
} from "@pluma/client-runtime/connection";
import { ArcRings } from "@pluma/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { getSession } from "../lib/api/session";
import { queryKeys } from "../lib/api/query-keys";
import { nativeVault } from "../lib/api/native-vault";
import { nativeKeys, vaultStatusKey } from "../lib/native-private-state";
import { getEnvironment } from "../lib/api/settings";
import { resolveEnvironmentConnection } from "../lib/api/client";
import {
  clearPrivateClientState,
  getAccessEpoch,
  setAccessIdentity,
  setAccessVault,
  useAccessScope,
} from "../lib/access-scope";
import { clearVaultLockError } from "../lib/vault-lock-feedback";
import { webPendingWrites } from "../lib/pending-writes";
import {
  Gate,
  RecoveryKeyReceiptPanel,
  VaultAccessForm,
} from "../features/native-vault/access-form";
import { resolveLoadState } from "../lib/load-state";
import { Button } from "./ui/primitives";

function subscribeOnline(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

function isTrackedClinicalMutation(mutationKey: readonly unknown[] | undefined): boolean {
  return !(mutationKey?.[0] === "nativeVault" && mutationKey[1] !== "private");
}

function errorStatus(error: unknown): number | null {
  return error && typeof error === "object" && "status" in error && typeof error.status === "number"
    ? error.status
    : null;
}

export function VaultAccessGate({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const access = useAccessScope();
  const online = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => false,
  );
  const unconfirmedWrite = useSyncExternalStore(
    webPendingWrites.subscribe,
    webPendingWrites.current,
    () => null,
  );
  const [frozen, setFrozen] = useState(false);
  const [pendingRecoveryKey, setPendingRecoveryKey] = useState<string | null>(null);
  const connection = useAtomValue(serverConnectionAtom);
  const wasConnectedRef = useRef(false);
  const recordedMutationsRef = useRef(new WeakSet<object>());
  const lastIdentityRef = useRef<string | null>(null);

  const environment = useQuery({
    queryKey: queryKeys.environment,
    queryFn: ({ signal }) => getEnvironment(signal),
    enabled: online && !frozen && !access.blocked,
    retry: false,
    staleTime: 60_000,
  });
  const descriptor = environment.data;
  const environmentReady =
    environment.isSuccess && access.environmentId === descriptor?.environment.environmentId;
  useEffect(() => {
    if (online && !frozen && !access.blocked && environment.isSuccess && descriptor)
      resolveEnvironmentConnection(descriptor);
  }, [online, frozen, access.blocked, environment.isSuccess, descriptor]);

  const opening = useIsMutating({ mutationKey: nativeKeys.unlock }) > 0;
  const wsConnected = connection.status === "connected";
  const status = useQuery({
    queryKey: vaultStatusKey(access),
    queryFn: ({ signal }) => nativeVault.status(signal),
    enabled: environmentReady && online && !frozen && !opening,
    retry: false,
    staleTime: 0,
    // When the live WebSocket is connected, lock/revocation/disconnect events
    // push immediately and disconnect triggers refetchStatus below; keep a
    // low-frequency safety poll instead of hitting /api/vault/status every 1.5 s.
    refetchInterval: wsConnected ? 30_000 : 1500,
  });

  const open =
    online &&
    environmentReady &&
    !frozen &&
    !access.blocked &&
    !opening &&
    pendingRecoveryKey === null &&
    status.isSuccess &&
    status.isFetchedAfterMount &&
    status.data.state === "unlocked";

  const { refetch: refetchStatus } = status;
  useEffect(() => {
    if (!open) {
      wasConnectedRef.current = false;
      return;
    }
    if (connection.status === "connected") {
      wasConnectedRef.current = true;
      return;
    }
    if (
      wasConnectedRef.current &&
      (connection.status === "offline" ||
        connection.status === "reconnecting" ||
        connection.status === "server-error")
    ) {
      wasConnectedRef.current = false;
      void refetchStatus();
    }
  }, [open, connection.status, refetchStatus]);

  const session = useQuery({
    queryKey: queryKeys.session,
    queryFn: getSession,
    enabled: open && status.data?.state === "unlocked" && access.vaultId === status.data.vaultId,
    retry: false,
    staleTime: 0,
    refetchInterval: open ? (wsConnected ? 60_000 : 5000) : false,
  });

  const identity =
    open &&
    status.data?.state === "unlocked" &&
    access.vaultId === status.data.vaultId &&
    session.isSuccess &&
    session.isFetchedAfterMount
      ? authorizationIdentity(access, session.data)
      : null;

  const signedOut = session.isSuccess && session.isFetchedAfterMount && !session.data.authenticated;

  useEffect(() => {
    const unavailable =
      !online ||
      frozen ||
      environment.isError ||
      status.isError ||
      status.data?.state === "uninitialized" ||
      status.data?.state === "locked" ||
      status.data?.state === "restoring";
    if (status.data?.state === "locked" || status.data?.state === "uninitialized") {
      clearVaultLockError();
      webPendingWrites.clear();
      lastIdentityRef.current = null;
    }
    if (identity !== null) {
      lastIdentityRef.current = identity;
      const pendingNotice = webPendingWrites.current();
      if (pendingNotice?.identity && pendingNotice.identity !== identity) {
        webPendingWrites.clear();
      }
    } else if (signedOut && !frozen && online) {
      webPendingWrites.clear();
      lastIdentityRef.current = null;
    }
    if (unavailable) client.removeQueries({ queryKey: ["session"] });
    const vaultId = open && status.data?.state === "unlocked" ? status.data.vaultId : null;
    const changed = access.vaultId !== vaultId || access.identity !== identity;
    if (access.vaultId !== vaultId) setAccessVault(vaultId);
    if (access.identity !== identity) setAccessIdentity(identity);
    const epoch = getAccessEpoch();
    if (changed && epoch !== null) void clearPrivateClientState(client, epoch);
  }, [
    open,
    identity,
    signedOut,
    access.identity,
    access.vaultId,
    online,
    frozen,
    environment.isError,
    status.isError,
    status.data,
    client,
  ]);

  useEffect(() => {
    let revoking = false;
    const recordPendingMutations = (extra?: object) => {
      const pending = client
        .getMutationCache()
        .getAll()
        .filter(
          (mutation) =>
            isTrackedClinicalMutation(mutation.options.mutationKey) &&
            (mutation.state.status === "pending" || mutation === extra) &&
            !recordedMutationsRef.current.has(mutation),
        );
      for (const mutation of pending) recordedMutationsRef.current.add(mutation);
      const total = pending.length + webPendingWrites.inFlightCount();
      if (total > 0) {
        webPendingWrites.markInterrupted(total, lastIdentityRef.current);
      }
    };
    const onOffline = () => {
      recordPendingMutations();
    };
    const failure = (cause: unknown, interruptedMutation?: object) => {
      const code = errorStatus(cause);
      if (code === 0) recordPendingMutations(interruptedMutation);
      if (revoking || (code !== 0 && code !== 401 && code !== 423)) return;
      revoking = true;
      if (code === 0) setFrozen(true);
      if (code === 401 || code === 423) {
        webPendingWrites.clear();
        lastIdentityRef.current = null;
      }
      if (code === 401) {
        client.setQueryData(queryKeys.session, { authenticated: false, user: null });
      } else {
        client.removeQueries({ queryKey: ["session"] });
      }
      setAccessIdentity(null);
      if (code === 423) {
        void client
          .cancelQueries({ queryKey: nativeKeys.status })
          .then(() => client.invalidateQueries({ queryKey: nativeKeys.status }));
      }
      void clearPrivateClientState(client).finally(() => {
        revoking = false;
      });
    };
    window.addEventListener("offline", onOffline);
    const queries = client.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        event.query.queryKey[0] !== "setup" &&
        event.query.queryKey[0] !== "authProfiles"
      )
        failure(event.query.state.error);
    });
    const mutations = client.getMutationCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        isTrackedClinicalMutation(event.mutation.options.mutationKey)
      )
        failure(event.mutation.state.error, event.mutation);
    });
    return () => {
      window.removeEventListener("offline", onOffline);
      queries();
      mutations();
    };
  }, [client]);

  const ready =
    open &&
    session.isSuccess &&
    session.isFetchedAfterMount &&
    status.data?.state === "unlocked" &&
    access.vaultId === status.data.vaultId &&
    access.identity === identity;

  if (pendingRecoveryKey) {
    return (
      <RecoveryKeyReceiptPanel
        recoveryKey={pendingRecoveryKey}
        onConfirmed={() => {
          setPendingRecoveryKey(null);
          void client.invalidateQueries({ queryKey: nativeKeys.status });
          client.removeQueries({ queryKey: ["session"] });
          void client.invalidateQueries({ queryKey: ["authProfiles"] });
        }}
      />
    );
  }

  if (access.blocked)
    return (
      <Gate title="Encerrando acesso">
        <output className="flex items-center gap-3">
          <ArcRings animation="assemble" size={28} decorative className="text-clinical-primary" />
          <span>Removendo dados privados desta sessão...</span>
        </output>
      </Gate>
    );

  if (!online || frozen || environment.isError || status.isError) {
    // Copy per cause: offline cannot be fixed by the button, a dropped
    // server connection can. The button stays disabled until the network
    // is back (the online listener above re-renders this gate).
    const cleanCause = !online
      ? cleanDisconnectOfflineMessage
      : frozen
        ? cleanDisconnectServerMessage
        : "Não foi possível falar com o servidor local. Nenhum envio estava pendente; os dados privados foram removidos desta tela. Tente reconectar.";
    return (
      <Gate
        title={
          unconfirmedWrite ? unconfirmedWriteDisconnectTitle : "Conexão protegida interrompida"
        }
      >
        {unconfirmedWrite ? (
          <div
            role="alert"
            className="mb-4 grid gap-2 rounded-lg border border-clinical-warning/40 bg-clinical-warning-surface p-3 text-sm text-clinical-warning-ink"
          >
            <span className="inline-flex w-fit items-center rounded border border-clinical-warning/40 px-2 py-0.5 text-xs font-semibold">
              Envio pendente — não confirmado
            </span>
            <p>{unconfirmedWriteDisconnectMessage}</p>
          </div>
        ) : (
          <p role="alert" className="mb-4 text-sm text-clinical-muted">
            {cleanCause}
          </p>
        )}
        <Button
          disabled={!online}
          onClick={() => {
            setFrozen(false);
            if (!environmentReady) void environment.refetch();
            else void status.refetch();
            client.removeQueries({ queryKey: ["session"] });
          }}
        >
          {online ? "Reconectar" : "Aguardando conexão…"}
        </Button>
      </Gate>
    );
  }

  // One opening state from gate to session: same title, indicator and
  // reserved height, only the step text changes (vault, then session).
  if (!environmentReady || status.isPending || !status.isFetchedAfterMount)
    return (
      <Gate title="Abrindo o Pluma Health">
        <output className="flex min-h-10 items-center gap-3">
          <ArcRings animation="work" size={28} decorative className="text-clinical-primary" />
          <span>Conferindo o cofre local...</span>
        </output>
      </Gate>
    );

  if (status.data?.state === "restoring")
    return (
      <Gate title="Restaurando o cofre">
        <output className="flex items-center gap-3">
          <ArcRings animation="transfer" size={32} decorative className="text-clinical-primary" />
          <span>
            Acesso clínico pausado. O arquivo anterior permanece preservado enquanto a restauração é
            conferida.
          </span>
        </output>
      </Gate>
    );

  if (status.data?.state === "uninitialized" || status.data?.state === "locked") {
    return (
      <VaultAccessForm
        status={status.data}
        onRecoveryKeyIssued={(key) => setPendingRecoveryKey(key)}
      />
    );
  }

  if (
    resolveLoadState({
      // 0/401/423 já são tratados pelo listener de falhas acima.
      isError: session.isError && ![0, 401, 423].includes(errorStatus(session.error) ?? -1),
      isPending: !ready,
    }) === "error"
  )
    return (
      <Gate title="Não foi possível verificar o acesso">
        <p role="alert" className="mb-4 text-sm text-clinical-muted">
          O servidor não respondeu à verificação da sessão. Você não foi desconectado — tente
          reconectar.
        </p>
        <Button onClick={() => void session.refetch()}>Reconectar</Button>
      </Gate>
    );

  if (!ready)
    return (
      <Gate title="Abrindo o Pluma Health">
        <output className="flex min-h-10 items-center gap-3">
          <ArcRings animation="work" size={28} decorative className="text-clinical-primary" />
          <span>Conferindo sessão e permissões...</span>
        </output>
      </Gate>
    );

  return children;
}
