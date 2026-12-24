import { GoogleSignIn } from "./google-sign-in";
import type { Role } from "@pluma/contracts/permissions";
import { Avatar } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { LockKeyhole, UserPlus } from "lucide-react";
import { useState } from "react";
import { Button, Field, Input, LoadingNotice } from "../../components/ui/primitives";
import {
  getSetupStatus,
  listAuthProfiles,
  queryKeys,
  signInWithPassword,
  signInWithPin,
} from "../../lib/api";
import { resolveLoadState } from "../../lib/load-state";
import { useLoginProfile } from "../use-login-profile";
import { AuthFrame } from "./auth-frame";
import { authErrorMessage } from "./auth-error";
import { PasswordRecoveryHelp } from "./password-recovery-help";

function roleLabel(role: Role): string {
  return {
    admin: "Administrador",
    clinician: "Médico/Clínico",
    viewer: "Somente leitura",
  }[role];
}

const allowedNextPaths = new Set(["/", "/microphone", "/encounters", "/agenda", "/patients"]);

export function LoginPage() {
  const navigate = useNavigate();
  const searchStr = useLocation({ select: (location) => location.searchStr });
  const requestedNext = new URLSearchParams(searchStr).get("next")?.trim() ?? "";
  const postLoginPath = allowedNextPaths.has(requestedNext) ? requestedNext : "/";
  const queryClient = useQueryClient();
  const setupQuery = useQuery({ queryKey: queryKeys.setup, queryFn: getSetupStatus });
  const profilesQuery = useQuery({
    queryKey: queryKeys.authProfiles,
    queryFn: listAuthProfiles,
    enabled: setupQuery.data?.needsSetup === false,
  });

  const { login, selectProfile } = useLoginProfile(profilesQuery.data);
  const [identifier, setIdentifier] = useState("");
  const [pin, setPin] = useState("");
  const [password, setPassword] = useState("");

  const activeProfile = login.kind === "profile" ? login.profile : null;

  const pinMutation = useMutation({
    mutationKey: ["nativeVault", "auth"],
    gcTime: 0,
    mutationFn: (userId: string) => signInWithPin({ userId, pin }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.session });
      await queryClient.invalidateQueries({ queryKey: queryKeys.authProfiles });
      await navigate({ to: postLoginPath });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.authProfiles });
    },
    onSettled: () => setPin(""),
  });

  const passwordMutation = useMutation({
    mutationKey: ["nativeVault", "auth"],
    gcTime: 0,
    mutationFn: (identity: { userId: string } | { identifier: string }) =>
      signInWithPassword({ ...identity, password }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.session });
      await queryClient.invalidateQueries({ queryKey: queryKeys.authProfiles });
      await navigate({ to: postLoginPath });
    },
    onSettled: () => setPassword(""),
  });

  if (setupQuery.data?.needsSetup) {
    return (
      <AuthFrame icon={<UserPlus size={24} />} title="Primeiro acesso">
        <p className="mb-4 text-sm text-clinical-muted">
          O cofre está aberto, mas ainda não há um perfil profissional cadastrado.
        </p>
        <Link
          className="inline-flex min-h-11 w-full items-center justify-center rounded-md btn-primary px-4 text-sm font-medium"
          to="/setup"
        >
          Cadastrar perfil clínico administrador
        </Link>
      </AuthFrame>
    );
  }

  const signingIn = pinMutation.isPending || passwordMutation.isPending;
  const profilesState = resolveLoadState({
    isError: setupQuery.isError || profilesQuery.isError,
    isPending: profilesQuery.isPending,
    isEmpty: login.kind === "select" && login.profiles.length === 0,
  });

  return (
    <AuthFrame
      icon={<LockKeyhole size={24} />}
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
        {profilesState === "error" ? (
          <div className="grid gap-3">
            <p role="alert" className="text-sm text-clinical-danger-ink">
              Não foi possível carregar os perfis.
            </p>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                void setupQuery.refetch();
                void profilesQuery.refetch();
              }}
            >
              Tentar novamente
            </Button>
          </div>
        ) : profilesState === "loading" ? (
          <LoadingNotice kind="load">Carregando acesso local...</LoadingNotice>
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
              Por segurança, a lista de perfis fica oculta em acessos pela rede local. Informe seu
              e-mail ou nome cadastrado e sua senha.
            </p>
            <Field label="E-mail ou nome do perfil">
              <Input
                required
                autoComplete="username"
                placeholder="ex.: maria@clinica.local ou Dra. Maria Silva"
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
              />
            </Field>
            <Field label="Senha do perfil">
              <Input
                value={password}
                type="password"
                autoComplete="current-password"
                required
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>
            {passwordMutation.error ? (
              <p className="text-sm text-clinical-danger-ink" role="alert">
                {authErrorMessage(passwordMutation.error, "Não foi possível entrar.")}
              </p>
            ) : null}
            <Button
              type="submit"
              disabled={signingIn || identifier.trim().length === 0 || password.length === 0}
            >
              Entrar
            </Button>
          </form>
        ) : login.profiles.length > 1 ? (
          <div className="grid gap-2" role="radiogroup" aria-label="Perfis locais">
            {login.profiles.map((profile) => {
              const selected = activeProfile?.id === profile.id;
              return (
                <label
                  key={profile.id}
                  className={
                    selected
                      ? "relative flex cursor-pointer items-center gap-3 rounded-lg border border-clinical-primary bg-clinical-primary/10 p-3 text-left has-focus-visible:outline-2 has-focus-visible:outline-clinical-primary"
                      : "relative flex cursor-pointer items-center gap-3 rounded-lg border border-clinical-border p-3 text-left hover:bg-clinical-surface-subtle has-focus-visible:outline-2 has-focus-visible:outline-clinical-primary"
                  }
                >
                  <input
                    type="radio"
                    name="local-profile"
                    value={profile.id}
                    checked={selected}
                    disabled={signingIn}
                    className="absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none opacity-0 disabled:cursor-wait"
                    onChange={() => {
                      selectProfile(profile);
                      setPin("");
                      setPassword("");
                      pinMutation.reset();
                      passwordMutation.reset();
                    }}
                  />
                  <Avatar name={profile.name} className="size-10" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-clinical-text">
                      {profile.name}
                    </span>
                    <span className="block truncate text-xs text-clinical-muted">
                      {[profile.crm, profile.specialty, roleLabel(profile.role)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        ) : activeProfile ? (
          <div className="flex items-center gap-3 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3">
            <Avatar name={activeProfile.name} className="size-10" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-clinical-text">
                {activeProfile.name}
              </div>
              <div className="truncate text-xs text-clinical-muted">
                {[activeProfile.crm, activeProfile.specialty, roleLabel(activeProfile.role)]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-sm text-clinical-muted">Nenhum perfil local cadastrado.</p>
        )}

        {activeProfile?.pinLocked ? (
          <p
            role="alert"
            className="rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-sm text-clinical-text"
          >
            O PIN rápido foi removido após 5 tentativas incorretas. Entre com sua senha para
            continuar e defina um novo PIN em Configurações → Segurança.
          </p>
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
                pattern="\d{4,6}"
                maxLength={6}
                required
                value={pin}
                onChange={(event) => setPin(event.target.value.replaceAll(/\D/gu, "").slice(0, 6))}
              />
            </Field>
            {login.profile.pinAttemptsRemaining < 5 ? (
              <p className="text-xs text-clinical-warning-ink">
                Tentativas restantes de PIN: {login.profile.pinAttemptsRemaining}
              </p>
            ) : null}
            {pinMutation.error ? (
              <p className="text-sm text-clinical-danger-ink" role="alert">
                {authErrorMessage(pinMutation.error, "PIN inválido.")}
              </p>
            ) : null}
            <Button type="submit" disabled={signingIn || pin.length < 4}>
              Entrar
            </Button>
          </form>
        ) : activeProfile ? (
          <form
            autoComplete="off"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              passwordMutation.mutate({ userId: activeProfile.id });
            }}
          >
            <Field label="Senha do perfil">
              <Input
                value={password}
                type="password"
                autoComplete="current-password"
                required
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>
            {passwordMutation.error ? (
              <p className="text-sm text-clinical-danger-ink" role="alert">
                {authErrorMessage(passwordMutation.error, "Não foi possível entrar.")}
              </p>
            ) : null}
            <Button type="submit" disabled={signingIn || password.length === 0}>
              Entrar
            </Button>
          </form>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-clinical-border pt-3 text-sm">
          {login.kind === "profile" && login.canUsePin && login.method === "pin" ? (
            <button
              type="button"
              className="font-medium text-clinical-primary underline-offset-2 hover:underline"
              disabled={signingIn}
              onClick={() => selectProfile(login.profile, "password")}
            >
              Usar senha
            </button>
          ) : null}
          {login.kind === "profile" && login.canUsePin && login.method === "password" ? (
            <button
              type="button"
              className="font-medium text-clinical-primary underline-offset-2 hover:underline"
              disabled={signingIn}
              onClick={() => selectProfile(login.profile, "pin")}
            >
              Usar PIN rápido
            </button>
          ) : null}
          <Link className="font-medium text-clinical-muted hover:underline" to="/pairing">
            Pareamento LAN/Tailscale
          </Link>
        </div>

        <PasswordRecoveryHelp />
      </div>
    </AuthFrame>
  );
}
