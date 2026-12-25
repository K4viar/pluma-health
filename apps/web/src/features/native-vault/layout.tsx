import { authErrorMessage } from "../auth/auth-error";
import { withAsyncCleanup } from "../../lib/async-cleanup";
import type { NativeUserSession } from "@pluma/contracts/native-auth";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { AppShell } from "../../components/app-shell";
import { Button, LoadingNotice } from "../../components/ui/primitives";
import { nativeVault, NativeVaultHttpError } from "../../lib/api/native-vault";
import { clearNativePrivateQueries, nativeKeys } from "../../lib/native-private-state";
import { LoginForm } from "../auth/login-form";
import { loginTitle } from "../use-login-profile";
import { SetupForm } from "../auth/setup-form";
import { Gate, RecoveryKeyReceiptPanel, VaultAccessForm } from "./access-form";

const NativeSessionContext = createContext<{ user: NativeUserSession; vaultId: string } | null>(
  null,
);

function subscribeNetwork(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

export function NativeVaultLayout() {
  const client = useQueryClient();
  const [transportFailed, setTransportFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [pendingRecoveryKey, setPendingRecoveryKey] = useState<string | null>(null);
  const online = useSyncExternalStore(
    subscribeNetwork,
    () => navigator.onLine,
    () => false,
  );
  const opening = useIsMutating({ mutationKey: nativeKeys.unlock }) > 0;
  const status = useQuery({
    enabled: !opening,
    queryKey: nativeKeys.status,
    queryFn: ({ signal }) => nativeVault.status(signal),
    retry: false,
    staleTime: 0,
    refetchInterval: 1500,
  });
  const open =
    online &&
    !opening &&
    !status.isError &&
    pendingRecoveryKey === null &&
    status.data?.state === "unlocked";
  const setup = useQuery({
    queryKey: nativeKeys.setup,
    queryFn: ({ signal }) => nativeVault.setupStatus(signal),
    enabled: open,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const session = useQuery({
    queryKey: nativeKeys.session,
    queryFn: ({ signal }) => nativeVault.session(signal),
    enabled: open && setup.data?.needsSetup === false,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const authorized =
    open &&
    !session.isError &&
    setup.data?.needsSetup === false &&
    session.data?.authenticated === true;

  useEffect(() => {
    if (!authorized) void clearNativePrivateQueries(client);
    if (!open) {
      void client.cancelQueries({ queryKey: nativeKeys.session });
      void clearNativePrivateQueries(client);
      client.setQueryData(nativeKeys.session, { authenticated: false, user: null });
    }
  }, [open, authorized, client]);

  useEffect(() => {
    const handleFailure = (error: unknown) => {
      if (!(error instanceof NativeVaultHttpError)) return;
      if (error.status === 0 || error.status >= 500) {
        setTransportFailed(true);
        void clearNativePrivateQueries(client);
        return;
      }
      if (error.status !== 401 && error.status !== 423) return;
      void clearNativePrivateQueries(client);
      client.setQueryData(nativeKeys.session, { authenticated: false, user: null });
      if (error.status === 423) void client.invalidateQueries({ queryKey: nativeKeys.status });
    };
    const unsubscribeQueries = client.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        event.query.queryKey[0] === "nativeVault"
      )
        handleFailure(event.query.state.error);
    });
    const unsubscribeMutations = client.getMutationCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        event.mutation.options.mutationKey?.[0] === "nativeVault" &&
        event.mutation.options.mutationKey?.[1] !== "session"
      )
        handleFailure(event.mutation.state.error);
    });
    return () => {
      unsubscribeQueries();
      unsubscribeMutations();
    };
  }, [client]);

  const lock = useMutation({
    mutationKey: nativeKeys.session,
    gcTime: 0,
    mutationFn: async () => {
      await clearNativePrivateQueries(client);
      await client.cancelQueries({ queryKey: nativeKeys.session });
      client.setQueryData(nativeKeys.session, { authenticated: false, user: null });
      await nativeVault.lock();
      await client.invalidateQueries({ queryKey: nativeKeys.status });
    },
  });

  useEffect(() => {
    const handleOnline = () => setTransportFailed(false);
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, []);

  const signOut = async () => {
    setSigningOut(true);
    await client.cancelQueries({ queryKey: nativeKeys.session });
    client.setQueryData(nativeKeys.session, { authenticated: false, user: null });
    await clearNativePrivateQueries(client);
    await withAsyncCleanup(
      async () => {
        await nativeVault.lockSession();
      },
      async () => {
        client.setQueryData(nativeKeys.session, { authenticated: false, user: null });
        setSigningOut(false);
      },
    );
  };

  const sessionUser = session.data?.authenticated ? session.data.user : null;
  const vaultId = status.data && "vaultId" in status.data ? status.data.vaultId : null;
  const context = useMemo(
    () => (sessionUser && vaultId ? { user: sessionUser, vaultId } : null),
    [sessionUser, vaultId],
  );

  if (pendingRecoveryKey) {
    return (
      <RecoveryKeyReceiptPanel
        recoveryKey={pendingRecoveryKey}
        onConfirmed={() => {
          setPendingRecoveryKey(null);
          void client.invalidateQueries({ queryKey: nativeKeys.status });
          void client.invalidateQueries({ queryKey: nativeKeys.setup });
          void client.invalidateQueries({ queryKey: nativeKeys.session });
        }}
      />
    );
  }

  if (transportFailed || !online || status.isError || (open && (setup.isError || session.isError)))
    return (
      <Gate title={!online ? "Sem conexão de rede" : "Servidor indisponível"}>
        <p className="text-sm text-clinical-muted">
          {!online
            ? "Este computador está sem conexão de rede. Nenhum dado do paciente é mantido nesta tela; o acesso volta quando a conexão retornar."
            : "Não foi possível falar com o servidor local. Nenhum dado do paciente é mantido nesta tela sem conexão."}
        </p>
        <Button
          className="mt-4"
          disabled={!online}
          onClick={() => {
            setTransportFailed(false);
            void client.invalidateQueries({ queryKey: nativeKeys.root });
          }}
        >
          {online ? "Tentar novamente" : "Aguardando conexão…"}
        </Button>
      </Gate>
    );

  if (lock.isPending || signingOut)
    return (
      <Gate title={signingOut ? "Encerrando sessão" : "Trancando cofre"}>
        <LoadingNotice kind="assemble" size={26}>
          {signingOut
            ? "Aguarde a confirmação do servidor."
            : "O servidor está verificando e fechando o cofre."}
        </LoadingNotice>
      </Gate>
    );

  if (!status.data)
    return (
      <Gate title="Conectando ao cofre">
        <LoadingNotice kind="vault" size={26}>
          Carregando estado do cofre...
        </LoadingNotice>
      </Gate>
    );

  if (status.data.state === "restoring")
    return (
      <Gate title="Restaurando cofre">
        <LoadingNotice kind="transfer" size={28}>
          Aguarde a conclusão da restauração...
        </LoadingNotice>
      </Gate>
    );

  if (status.data.state === "uninitialized" || status.data.state === "locked") {
    return (
      <VaultAccessForm
        status={status.data}
        onRecoveryKeyIssued={(key) => setPendingRecoveryKey(key)}
      />
    );
  }

  if (!setup.data)
    return (
      <Gate title="Verificando configuração">
        <LoadingNotice kind="load" size={24}>
          Carregando configuração...
        </LoadingNotice>
      </Gate>
    );

  if (setup.data.needsSetup) return <InitialAdminForm />;

  if (!session.data)
    return (
      <Gate title="Verificando sessão">
        <LoadingNotice kind="load" size={24}>
          Carregando sessão...
        </LoadingNotice>
      </Gate>
    );

  if (!authorized || !session.data.authenticated) return <NativeLoginForm />;

  const user = session.data.user;
  return (
    <NativeSessionContext.Provider value={context}>
      <AppShell
        userName={user.name}
        role={user.role}
        variant={{
          kind: "native",
          signOut,
          actions:
            roleHasPermission(user.role, "settings:manage") && status.data?.managed !== true ? (
              <Button variant="secondary" disabled={lock.isPending} onClick={() => lock.mutate()}>
                Trancar cofre
              </Button>
            ) : null,
        }}
      />
      {lock.error ? (
        <p
          className="fixed bottom-4 left-4 right-4 rounded-md bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink"
          role="alert"
        >
          {authErrorMessage(lock.error, "Não foi possível trancar o cofre. Tente novamente.")}
        </p>
      ) : null}
    </NativeSessionContext.Provider>
  );
}

function InitialAdminForm() {
  const client = useQueryClient();
  return (
    <Gate title="Criar administrador">
      <SetupForm
        nameLabel="Nome do administrador"
        onSetup={async (values) => {
          await nativeVault.setup(values);
          client.setQueryData(nativeKeys.setup, { needsSetup: false });
          client.setQueryData(nativeKeys.session, { authenticated: false, user: null });
        }}
      />
    </Gate>
  );
}

function NativeLoginForm() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const profilesQuery = useQuery({
    queryKey: ["nativeVault", "profiles"],
    queryFn: ({ signal }) => nativeVault.profiles(signal),
    retry: false,
  });
  return (
    <Gate title={loginTitle(profilesQuery.data)}>
      <LoginForm
        profiles={profilesQuery.data}
        profilesError={profilesQuery.isError}
        profilesPending={profilesQuery.isPending}
        onRetryProfiles={() => void profilesQuery.refetch()}
        signInWithPin={(input) => nativeVault.signInPin(input)}
        signInWithPassword={(input) => nativeVault.signInPassword(input)}
        onSignedIn={async () => {
          await client.invalidateQueries({ queryKey: nativeKeys.session });
          await navigate({ to: "/vault/patients" });
        }}
        onPinError={() => {
          void client.invalidateQueries({ queryKey: ["nativeVault", "profiles"] });
        }}
      />
    </Gate>
  );
}

export function useNativeScope() {
  const scope = useContext(NativeSessionContext);
  if (!scope) throw new Error("Sessão nativa indisponível.");
  return scope;
}
