import type { VaultInactivityTimeout } from "@pluma/contracts/vault";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, LockKeyhole, Printer, ShieldCheck } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { BlurSwap } from "@pluma/ui";
import { flushSync } from "react-dom";
import { ActivityIcon, Button, Field, Input, Panel } from "../../components/ui/primitives";
import {
  clearPrivateClientState,
  useAccessScope,
  pausePrivateAccess,
  resumePrivateAccess,
} from "../../lib/access-scope";
import {
  clearVaultLockError,
  getVaultLockError,
  recordVaultLockError,
  subscribeVaultLockError,
} from "../../lib/vault-lock-feedback";
import { nativeVault } from "../../lib/api/native-vault";
import { withAsyncCleanup } from "../../lib/async-cleanup";
import { nativeKeys, vaultStatusKey } from "../../lib/native-private-state";
import { copyText } from "./copy-text";
import { ErrorNotice } from "../ui-feedback";

const timeoutOptions: ReadonlyArray<{ label: string; value: string }> = [
  { label: "Desativado", value: "" },
  { label: "5 minutos", value: "5" },
  { label: "15 minutos", value: "15" },
  { label: "30 minutos", value: "30" },
];

function parseTimeout(value: string): VaultInactivityTimeout {
  if (value === "5") return 5;
  if (value === "15") return 15;
  if (value === "30") return 30;
  return null;
}

export function VaultSecurityPanel() {
  const client = useQueryClient();
  const access = useAccessScope();
  const statusQuery = useQuery({
    queryKey: vaultStatusKey(access),
    queryFn: ({ signal }) => nativeVault.status(signal),
    retry: false,
  });

  const unlockedStatus =
    statusQuery.data && statusQuery.data.state === "unlocked" ? statusQuery.data : null;

  const [osPassword, setOsPassword] = useState("");
  const [masterCurrent, setMasterCurrent] = useState("");
  const [masterNext, setMasterNext] = useState("");
  const [masterConfirm, setMasterConfirm] = useState("");
  const [regenPassword, setRegenPassword] = useState("");
  const [freshRecoveryKey, setFreshRecoveryKey] = useState<string | null>(null);
  const [copiedRecovery, setCopiedRecovery] = useState(false);

  const refreshStatus = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: nativeKeys.status }),
      client.invalidateQueries({ queryKey: ["authProfiles"] }),
    ]);

  const osUnlockMutation = useMutation({
    gcTime: 0,
    mutationFn: (enabled: boolean) =>
      nativeVault.setOsUnlock({ currentPassword: osPassword, enabled }),
    onSuccess: refreshStatus,
    onSettled: () => setOsPassword(""),
  });

  const inactivityMutation = useMutation({
    mutationFn: (minutes: VaultInactivityTimeout) =>
      nativeVault.setSecuritySettings({ inactivityTimeoutMinutes: minutes }),
    onSuccess: refreshStatus,
  });

  const lanSelectorMutation = useMutation({
    mutationFn: (exposeProfilesOnLan: boolean) =>
      nativeVault.setSecuritySettings({ exposeProfilesOnLan }),
    onSuccess: refreshStatus,
  });

  const rotateMasterMutation = useMutation({
    gcTime: 0,
    mutationFn: () =>
      nativeVault.recovery({ currentPassword: masterCurrent, newPassword: masterNext }),
    onSuccess: refreshStatus,
    onSettled: () => {
      setMasterCurrent("");
      setMasterNext("");
      setMasterConfirm("");
    },
  });

  const regenRecoveryMutation = useMutation({
    gcTime: 0,
    mutationFn: () => nativeVault.regenerateRecoveryKey(regenPassword),
    onSuccess: (result) => {
      setFreshRecoveryKey(result.recoveryKey);
      setCopiedRecovery(false);
      void refreshStatus();
    },
    onSettled: () => setRegenPassword(""),
  });

  const persistedLockFailure = useSyncExternalStore(
    subscribeVaultLockError,
    getVaultLockError,
    () => null,
  );
  const persistedLockError =
    persistedLockFailure?.source === "panel" ? persistedLockFailure.error : null;

  const lockVaultMutation = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      clearVaultLockError();
      flushSync(() => {
        pausePrivateAccess();
      });
      await withAsyncCleanup(
        async () => {
          await client.cancelQueries({ queryKey: ["session"] });
          await client.cancelQueries({ queryKey: nativeKeys.status });
          await clearPrivateClientState(client);
          try {
            await nativeVault.lock();
            clearVaultLockError();
          } catch (error) {
            recordVaultLockError(error, "panel");
            throw error;
          }
          client.removeQueries({ queryKey: ["session"] });
        },
        async () => {
          await withAsyncCleanup(
            async () => {
              await client.cancelQueries({ queryKey: nativeKeys.status });
              await refreshStatus();
            },
            () => resumePrivateAccess(),
          );
        },
      );
    },
  });

  const currentTimeout = unlockedStatus?.inactivityTimeoutMinutes ?? null;
  const exposeProfilesOnLan = unlockedStatus?.exposeProfilesOnLan ?? false;

  if (statusQuery.data?.managed)
    return (
      <Panel>
        <h2 className="text-lg font-semibold">Segurança do cofre hospedado</h2>
        <p className="mt-1 text-sm text-clinical-muted">
          O serviço administra a custódia e a abertura do cofre criptografado. Bloqueie sua sessão
          pelo botão de bloqueio no cabeçalho, sem interromper o acesso de outros profissionais.
        </p>
      </Panel>
    );

  return (
    <Panel>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Segurança do cofre local</h2>
          <p className="mt-1 text-sm text-clinical-muted">
            Senha que protege o cofre, abertura automática neste computador, bloqueio por
            inatividade e trancamento completo.
          </p>
        </div>
        <Button
          variant="secondary"
          disabled={lockVaultMutation.isPending}
          onClick={() => lockVaultMutation.mutate()}
        >
          <LockKeyhole size={16} />
          Trancar cofre
        </Button>
      </div>

      <ErrorNotice
        error={lockVaultMutation.error ?? persistedLockError}
        message="Não foi possível trancar o cofre. Ele continua aberto; tente novamente."
        className="mt-4"
      />
      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <div className="grid gap-3 rounded-lg border border-clinical-border p-4">
          <div className="flex items-center gap-2 font-medium text-clinical-text">
            <ShieldCheck size={18} />
            <span>Auto-desbloqueio neste computador (Cofre do SO)</span>
          </div>
          <p className="text-sm text-clinical-muted">
            {unlockedStatus?.methods.osKeyringAvailable
              ? unlockedStatus.methods.osKeyring
                ? "Ativo: o cofre abre automaticamente usando o chaveiro seguro deste computador."
                : "Disponível, mas desativado neste computador."
              : (unlockedStatus?.methods.osKeyringUnavailableReason ??
                "Indisponível neste sistema operacional.")}
          </p>
          {unlockedStatus?.methods.osKeyringAvailable || unlockedStatus?.methods.osKeyring ? (
            <>
              <Field label="Senha mestra atual do cofre (mínimo 12 caracteres)">
                <Input
                  type="password"
                  autoComplete="off"
                  minLength={12}
                  value={osPassword}
                  onChange={(event) => setOsPassword(event.target.value)}
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                {unlockedStatus?.methods.osKeyring ? (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={osUnlockMutation.isPending || osPassword.length < 12}
                    onClick={() => osUnlockMutation.mutate(false)}
                  >
                    {osUnlockMutation.isPending ? (
                      <ActivityIcon kind="vault" size={16} className="text-current" />
                    ) : null}
                    {osUnlockMutation.isPending
                      ? "Desativando auto-desbloqueio..."
                      : "Desativar auto-desbloqueio"}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    disabled={
                      osUnlockMutation.isPending ||
                      !unlockedStatus?.methods.osKeyringAvailable ||
                      osPassword.length < 12
                    }
                    onClick={() => osUnlockMutation.mutate(true)}
                  >
                    {osUnlockMutation.isPending ? (
                      <ActivityIcon kind="vault" size={16} className="text-current" />
                    ) : null}
                    {osUnlockMutation.isPending
                      ? "Ativando auto-desbloqueio..."
                      : "Ativar auto-desbloqueio"}
                  </Button>
                )}
              </div>
            </>
          ) : null}
          <ErrorNotice
            error={osUnlockMutation.error}
            message="Não foi possível concluir a operação no cofre. A configuração anterior continua válida."
          />
          {osUnlockMutation.isSuccess ? (
            <output className="block text-sm text-clinical-primary">
              Configuração de auto-desbloqueio atualizada.
            </output>
          ) : null}
        </div>

        <div className="grid gap-3 rounded-lg border border-clinical-border p-4">
          <h3 className="font-medium text-clinical-text">Bloqueio automático por inatividade</h3>
          <p className="text-sm text-clinical-muted">
            Encerra automaticamente a sessão ativa após o período sem interação, voltando ao seletor
            de perfil.
          </p>
          <Field label="Tempo de inatividade">
            <select
              className="min-h-11 rounded-md border border-clinical-border bg-clinical-surface px-3 py-2 text-sm text-clinical-text"
              value={currentTimeout === null ? "" : String(currentTimeout)}
              disabled={inactivityMutation.isPending}
              onChange={(event) => inactivityMutation.mutate(parseTimeout(event.target.value))}
            >
              {timeoutOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
          <ErrorNotice
            error={inactivityMutation.error}
            message="Não foi possível alterar o tempo de inatividade. O valor anterior continua valendo."
          />
          {inactivityMutation.isSuccess ? (
            <output className="block text-sm text-clinical-primary">
              Tempo de inatividade atualizado.
            </output>
          ) : null}
        </div>

        <div className="grid gap-3 rounded-lg border border-clinical-border p-4">
          <h3 className="font-medium text-clinical-text">
            Seletor de perfis na rede local ou Tailscale
          </h3>
          <p className="text-sm text-clinical-muted">
            Por padrão, a lista clicável de perfis fica visível apenas neste computador. Em outros
            equipamentos da rede local ou do Tailscale, cada profissional digita e-mail ou nome
            cadastrado e senha, sem ver a lista de perfis.
          </p>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={exposeProfilesOnLan}
              disabled={lanSelectorMutation.isPending}
              onChange={(event) => lanSelectorMutation.mutate(event.target.checked)}
            />
            <span className="font-medium text-clinical-text">
              Exibir lista de perfis clicáveis em acessos pela rede local ou Tailscale
            </span>
          </label>
          <ErrorNotice
            error={lanSelectorMutation.error}
            message="Não foi possível concluir a operação no cofre. A configuração anterior continua válida."
          />
          {lanSelectorMutation.isSuccess ? (
            <output className="block text-sm text-clinical-primary">
              Política de seletor de perfis em acessos remotos atualizada.
            </output>
          ) : null}
        </div>

        <div className="grid gap-3 rounded-lg border border-clinical-border p-4">
          <div className="flex items-center gap-2 font-medium text-clinical-text">
            <KeyRound size={18} />
            <span>Gerar nova Chave de Recuperação</span>
          </div>
          <p className="text-sm text-clinical-muted">
            Invalida a chave de recuperação anterior e gera uma nova para o mesmo cofre. Guarde a
            nova chave fora deste computador.
          </p>
          <Field label="Senha mestra atual do cofre (mínimo 12 caracteres)">
            <Input
              type="password"
              autoComplete="off"
              minLength={12}
              value={regenPassword}
              onChange={(event) => setRegenPassword(event.target.value)}
            />
          </Field>
          <div>
            <Button
              type="button"
              variant="secondary"
              disabled={regenRecoveryMutation.isPending || regenPassword.length < 12}
              onClick={() => regenRecoveryMutation.mutate()}
            >
              {regenRecoveryMutation.isPending ? (
                <ActivityIcon kind="vault" size={16} className="text-current" />
              ) : null}
              {regenRecoveryMutation.isPending
                ? "Gerando nova chave..."
                : "Gerar nova chave de recuperação"}
            </Button>
          </div>
          <ErrorNotice
            error={regenRecoveryMutation.error}
            message="Não foi possível concluir a operação no cofre. A configuração anterior continua válida."
          />
          {freshRecoveryKey ? (
            <div className="grid gap-2 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3">
              <p className="font-mono text-[11px] font-medium tracking-[0.08em] text-clinical-warning-ink uppercase">
                Nova Chave de Recuperação (exibida uma única vez)
              </p>
              <code className="break-all rounded-sm border border-clinical-border bg-clinical-surface p-2 font-mono text-xs text-clinical-text">
                {freshRecoveryKey}
              </code>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    void copyText(freshRecoveryKey).then(() => setCopiedRecovery(true));
                  }}
                >
                  <BlurSwap swapKey={copiedRecovery ? "copiada" : "copiar"}>
                    {copiedRecovery ? <Check size={14} /> : <Copy size={14} />}
                    {copiedRecovery ? "Chave copiada" : "Copiar chave de recuperação"}
                  </BlurSwap>
                </Button>
                <Button type="button" variant="secondary" onClick={() => window.print()}>
                  <Printer size={14} />
                  Imprimir chave de recuperação
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <form
        autoComplete="off"
        className="mt-5 grid gap-4 rounded-lg border border-clinical-border p-4 md:grid-cols-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (masterNext === masterConfirm) rotateMasterMutation.mutate();
        }}
      >
        <div className="md:col-span-3">
          <h3 className="font-medium text-clinical-text">Trocar senha mestra do cofre</h3>
          <p className="mt-1 text-sm text-clinical-muted">
            Troca a senha que protege o cofre sem reescrever os prontuários.
          </p>
        </div>
        <Field label="Senha mestra atual (mínimo 12 caracteres)">
          <Input
            type="password"
            autoComplete="off"
            minLength={12}
            required
            value={masterCurrent}
            onChange={(event) => setMasterCurrent(event.target.value)}
          />
        </Field>
        <Field label="Nova senha mestra (mínimo 12 caracteres)">
          <Input
            type="password"
            autoComplete="new-password"
            minLength={12}
            required
            value={masterNext}
            onChange={(event) => setMasterNext(event.target.value)}
          />
        </Field>
        <Field label="Confirmar nova senha mestra">
          <Input
            type="password"
            autoComplete="new-password"
            required
            value={masterConfirm}
            onChange={(event) => setMasterConfirm(event.target.value)}
          />
        </Field>
        <div className="md:col-span-3 flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            disabled={
              rotateMasterMutation.isPending ||
              masterCurrent.length < 12 ||
              masterNext.length < 12 ||
              masterNext !== masterConfirm
            }
          >
            {rotateMasterMutation.isPending ? (
              <ActivityIcon kind="vault" size={16} className="text-current" />
            ) : null}
            {rotateMasterMutation.isPending ? "Trocando senha mestra..." : "Trocar senha mestra"}
          </Button>
          <ErrorNotice
            error={rotateMasterMutation.error}
            message="Não foi possível concluir a operação no cofre. A configuração anterior continua válida."
          />
          {rotateMasterMutation.isSuccess ? (
            <output className="block text-sm text-clinical-primary">
              Senha mestra atualizada.
            </output>
          ) : null}
        </div>
      </form>
    </Panel>
  );
}
