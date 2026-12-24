import { GoogleSignIn } from "../auth/google-sign-in";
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
import { Button, Field, Input, LoadingNotice } from "../../components/ui/primitives";
import { nativeVault, NativeVaultHttpError } from "../../lib/api/native-vault";
import { clearNativePrivateQueries, nativeKeys } from "../../lib/native-private-state";
import { useLoginProfile } from "../use-login-profile";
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
      <Gate title={signingOut ? "Encerrando sessão" : "Bloqueando cofre"}>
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
  const [name, setName] = useState("");
  const [crm, setCrm] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const client = useQueryClient();

  const mutation = useMutation({
    mutationKey: nativeKeys.session,
    gcTime: 0,
    mutationFn: () =>
      nativeVault.setup({
        name: name.trim(),
        ...(crm.trim() ? { crm: crm.trim() } : {}),
        ...(specialty.trim() ? { specialty: specialty.trim() } : {}),
        password,
        ...(pin.length > 0 ? { pin } : {}),
      }),
    onSuccess: () => {
      client.setQueryData(nativeKeys.setup, { needsSetup: false });
      client.setQueryData(nativeKeys.session, { authenticated: false, user: null });
    },
    onSettled: () => {
      setName("");
      setCrm("");
      setSpecialty("");
      setPassword("");
      setPin("");
    },
  });

  return (
    <Gate title="Criar administrador">
      <form
        autoComplete="off"
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <Field label="Nome do administrador">
          <Input
            required
            minLength={2}
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="CRM / UF (opcional)">
          <Input maxLength={120} value={crm} onChange={(event) => setCrm(event.target.value)} />
        </Field>
        <Field label="Especialidade (opcional)">
          <Input
            maxLength={120}
            value={specialty}
            onChange={(event) => setSpecialty(event.target.value)}
          />
        </Field>
        <Field label="Senha">
          <Input
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={128}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <Field label="PIN rápido opcional (4 a 6 dígitos)">
          <Input
            type="password"
            inputMode="numeric"
            maxLength={6}
            value={pin}
            onChange={(event) => setPin(event.target.value.replaceAll(/\D/gu, "").slice(0, 6))}
          />
        </Field>
        {mutation.error ? (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {authErrorMessage(
              mutation.error,
              "Não foi possível criar o administrador. Confira os dados e tente novamente.",
            )}
          </p>
        ) : null}
        <Button disabled={mutation.isPending}>Criar administrador</Button>
      </form>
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
  const { login, selectProfile } = useLoginProfile(profilesQuery.data);
  const [identifier, setIdentifier] = useState("");
  const [pin, setPin] = useState("");
  const [password, setPassword] = useState("");

  const activeProfile = login.kind === "profile" ? login.profile : null;

  const pinMutation = useMutation({
    mutationKey: nativeKeys.session,
    gcTime: 0,
    mutationFn: (userId: string) => nativeVault.signInPin({ userId, pin }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: nativeKeys.session });
      await navigate({ to: "/vault/patients" });
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: ["nativeVault", "profiles"] });
    },
    onSettled: () => setPin(""),
  });

  const passwordMutation = useMutation({
    mutationKey: nativeKeys.session,
    gcTime: 0,
    mutationFn: (identity: { userId: string } | { identifier: string }) =>
      nativeVault.signInPassword({ ...identity, password }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: nativeKeys.session });
      await navigate({ to: "/vault/patients" });
    },
    onSettled: () => setPassword(""),
  });

  const signingIn = pinMutation.isPending || passwordMutation.isPending;

  return (
    <Gate
      title={
        login.kind === "identifier"
          ? "Entrar no prontuário"
          : activeProfile
            ? activeProfile.name
            : "Selecionar perfil"
      }
    >
      <GoogleSignIn />
      <div className="grid gap-4">
        {profilesQuery.isPending ? (
          <LoadingNotice kind="load">Carregando perfis...</LoadingNotice>
        ) : login.kind === "identifier" ? (
          <form
            autoComplete="off"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              passwordMutation.mutate({ identifier: identifier.trim() });
            }}
          >
            <p className="text-sm text-clinical-muted">
              Por segurança, a lista de perfis fica oculta em acessos pela rede local.
            </p>
            <Field label="E-mail ou nome do perfil">
              <Input
                required
                autoComplete="username"
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
              />
            </Field>
            <Field label="Senha">
              <Input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>
            {passwordMutation.error ? (
              <p role="alert" className="text-sm text-clinical-danger-ink">
                {authErrorMessage(
                  passwordMutation.error,
                  "Não foi possível entrar. Confira a senha e tente novamente.",
                )}
              </p>
            ) : null}
            <Button disabled={signingIn || identifier.trim().length === 0 || password.length === 0}>
              Entrar
            </Button>
          </form>
        ) : (
          <>
            {login.profiles.length > 1 ? (
              <div className="grid gap-2">
                {login.profiles.map((profile) => (
                  <Button
                    key={profile.id}
                    type="button"
                    variant={activeProfile?.id === profile.id ? "primary" : "secondary"}
                    disabled={signingIn}
                    onClick={() => {
                      selectProfile(profile);
                      setPin("");
                      setPassword("");
                      pinMutation.reset();
                      passwordMutation.reset();
                    }}
                  >
                    {profile.name}
                  </Button>
                ))}
              </div>
            ) : null}
            {login.kind === "profile" && login.method === "pin" ? (
              <form
                autoComplete="off"
                className="grid gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  pinMutation.mutate(login.profile.id);
                }}
              >
                <Field label="PIN rápido (4 a 6 dígitos)">
                  <Input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={pin}
                    onChange={(event) =>
                      setPin(event.target.value.replaceAll(/\D/gu, "").slice(0, 6))
                    }
                  />
                </Field>
                {pinMutation.error ? (
                  <p role="alert" className="text-sm text-clinical-danger-ink">
                    {authErrorMessage(
                      pinMutation.error,
                      "PIN inválido. Confira e tente novamente.",
                    )}
                  </p>
                ) : null}
                <Button disabled={signingIn || pin.length < 4}>Desbloquear</Button>
                <button
                  type="button"
                  className="text-left text-sm font-medium text-clinical-primary hover:underline"
                  disabled={signingIn}
                  onClick={() => selectProfile(login.profile, "password")}
                >
                  Usar senha
                </button>
              </form>
            ) : login.kind === "profile" ? (
              <form
                autoComplete="off"
                className="grid gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  passwordMutation.mutate({ userId: login.profile.id });
                }}
              >
                <Field label="Senha">
                  <Input
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </Field>
                {passwordMutation.error ? (
                  <p role="alert" className="text-sm text-clinical-danger-ink">
                    {authErrorMessage(
                      passwordMutation.error,
                      "Não foi possível entrar. Confira a senha e tente novamente.",
                    )}
                  </p>
                ) : null}
                <Button disabled={signingIn}>Entrar</Button>
                {login.canUsePin ? (
                  <button
                    type="button"
                    className="text-left text-sm font-medium text-clinical-primary hover:underline"
                    disabled={signingIn}
                    onClick={() => selectProfile(login.profile, "pin")}
                  >
                    Usar PIN rápido
                  </button>
                ) : null}
              </form>
            ) : (
              <LoadingNotice kind="load">Carregando perfis...</LoadingNotice>
            )}
          </>
        )}
      </div>
    </Gate>
  );
}

export function useNativeScope() {
  const scope = useContext(NativeSessionContext);
  if (!scope) throw new Error("Sessão nativa indisponível.");
  return scope;
}
