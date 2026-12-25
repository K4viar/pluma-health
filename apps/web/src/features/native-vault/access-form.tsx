import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Download, KeyRound, Printer, ShieldCheck } from "lucide-react";
import type { VaultInactivityTimeout, VaultStatus } from "@pluma/contracts/vault";
import { BlurSwap } from "@pluma/ui";
import { ActivityIcon, Button, Field, Input, LoadingNotice } from "../../components/ui/primitives";
import { AuthFrame } from "../auth/auth-frame";
import { nativeVault } from "../../lib/api/native-vault";
import { nativeKeys } from "../../lib/native-private-state";
import {
  onboardingMasterPasswordMaxLength,
  onboardingMasterPasswordMinLength,
  onboardingPasswordIssues,
  onboardingProfilePasswordMaxLength,
  onboardingProfilePasswordMinLength,
} from "./profile-password";
import { authErrorMessage } from "../auth/auth-error";
import { isValidOptionalPin } from "../auth/setup-validation";

type LockedStatus = Extract<VaultStatus, { state: "locked" }>;
type UninitializedStatus = Extract<VaultStatus, { state: "uninitialized" }>;

const inactivityOptions: ReadonlyArray<{ label: string; value: string }> = [
  { label: "Desativado", value: "" },
  { label: "5 minutos", value: "5" },
  { label: "15 minutos", value: "15" },
  { label: "30 minutos", value: "30" },
];

function parseInactivity(value: string): VaultInactivityTimeout {
  if (value === "5") return 5;
  if (value === "15") return 15;
  if (value === "30") return 30;
  return null;
}

async function copyRecoveryText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.append(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  textarea.remove();
  if (!ok) throw new Error("Selecione e copie a chave manualmente.");
}

function downloadRecoveryKeyFile(
  recoveryKey: string,
  title = "pluma-health-chave-recuperacao.txt",
) {
  const lines = [
    "Pluma Health — CHAVE DE RECUPERAÇÃO DO COFRE",
    "",
    "Guarde este documento em local seguro fora deste computador.",
    "Esta chave permite destravar o cofre e redefinir a senha mestra caso voce a esqueca.",
    "",
    `Chave de recuperacao: ${recoveryKey}`,
    `Emitida em: ${new Date().toLocaleString("pt-BR")}`,
    "",
  ].join("\n");
  const blob = new Blob([lines], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = title;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function Gate({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <AuthFrame title={title} {...(subtitle ? { subtitle } : {})}>
      {children}
    </AuthFrame>
  );
}

export function RecoveryKeyReceiptPanel({
  recoveryKey,
  onConfirmed,
  actionLabel = "Concluir e abrir prontuário",
}: {
  recoveryKey: string;
  onConfirmed: () => void;
  actionLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  return (
    <Gate
      title="Guarde sua Chave de Recuperação"
      subtitle="Esta chave é exibida uma única vez. Sem ela e sem a senha mestra, não será possível recuperar o cofre criptografado."
    >
      <div className="grid gap-4">
        <div className="rounded-lg border border-clinical-warning/35 bg-clinical-warning-surface p-4">
          <p className="mb-2 font-mono text-[11px] font-medium tracking-[0.08em] text-clinical-warning-ink uppercase">
            Chave de Recuperação
          </p>
          <code
            data-testid="vault-recovery-key"
            className="block select-all rounded-md border border-clinical-border bg-clinical-surface p-3 font-mono text-[13px] font-medium tracking-wider text-clinical-text sm:text-sm"
          >
            {recoveryKey.split("-").map((group, index, groups) => (
              <span key={index} className="whitespace-nowrap">
                {group}
                {index < groups.length - 1 ? "-" : ""}
              </span>
            ))}
          </code>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setCopyError(null);
              void copyRecoveryText(recoveryKey)
                .then(() => setCopied(true))
                .catch((error: unknown) =>
                  setCopyError(
                    authErrorMessage(error, "Não foi possível copiar. Copie manualmente."),
                  ),
                );
            }}
          >
            <BlurSwap swapKey={copied ? "copiada" : "copiar"}>
              {copied ? <Check size={16} /> : <Copy size={16} />}
              {copied ? "Chave copiada" : "Copiar chave"}
            </BlurSwap>
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => downloadRecoveryKeyFile(recoveryKey)}
          >
            <Download size={16} />
            Exportar (.txt)
          </Button>
          <Button type="button" variant="secondary" onClick={() => window.print()}>
            <Printer size={16} />
            Imprimir
          </Button>
        </div>
        {copyError ? (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {copyError}
          </p>
        ) : null}
        <label className="flex items-start gap-3 rounded-md border border-clinical-border p-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          <span>
            Confirmo que copiei, imprimi ou guardei esta Chave de Recuperação em um local seguro
            fora deste computador.
          </span>
        </label>
        <Button type="button" disabled={!confirmed} onClick={onConfirmed}>
          {actionLabel}
        </Button>
      </div>
    </Gate>
  );
}

export function VaultAccessForm({
  status,
  onRecoveryKeyIssued,
}: {
  status: UninitializedStatus | LockedStatus;
  onRecoveryKeyIssued?: (recoveryKey: string) => void;
}) {
  if (status.managed)
    return (
      <Gate title="Ambiente hospedado indisponível">
        <p>
          O desbloqueio deste cofre é administrado pelo serviço hospedeiro; ele não pode ser feito
          neste computador. Esta tela verifica o ambiente sozinha a cada poucos segundos e abre
          assim que ele voltar. Se a indisponibilidade persistir, contate o suporte do serviço que
          hospeda o cofre pelo canal habitual dele — não há canal de suporte dentro do Pluma nesta
          tela.
        </p>
        <Button type="button" variant="secondary" onClick={() => window.location.reload()}>
          Verificar novamente
        </Button>
      </Gate>
    );
  if (status.state === "uninitialized") {
    return (
      <VaultOnboardingForm
        status={status}
        {...(onRecoveryKeyIssued ? { onRecoveryKeyIssued } : {})}
      />
    );
  }
  return <VaultUnlockForm status={status} />;
}

function VaultOnboardingForm({
  status,
  onRecoveryKeyIssued,
}: {
  status: UninitializedStatus;
  onRecoveryKeyIssued?: (recoveryKey: string) => void;
}) {
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [crm, setCrm] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [masterPassword, setMasterPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [profilePassword, setProfilePassword] = useState("");
  const [profileConfirmation, setProfileConfirmation] = useState("");
  const [pin, setPin] = useState("");
  const [enableOsUnlock, setEnableOsUnlock] = useState(false);
  const [inactivity, setInactivity] = useState("15");
  const [localRecoveryKey, setLocalRecoveryKey] = useState<string | null>(null);

  const pinValid = isValidOptionalPin(pin);
  const passwordIssues = onboardingPasswordIssues({
    masterPassword,
    masterConfirmation: confirmation,
    profilePassword,
    profileConfirmation,
  });

  const createMutation = useMutation({
    mutationKey: nativeKeys.unlock,
    gcTime: 0,
    onMutate: () => client.cancelQueries({ queryKey: nativeKeys.status }),
    mutationFn: () =>
      nativeVault.create({
        masterPassword,
        profile: {
          name: name.trim(),
          ...(crm.trim() ? { crm: crm.trim() } : {}),
          ...(specialty.trim() ? { specialty: specialty.trim() } : {}),
          password: profilePassword,
          ...(pin.length > 0 ? { pin } : {}),
        },
        enableOsUnlock: status.methods.osKeyringAvailable ? enableOsUnlock : false,
        inactivityTimeoutMinutes: parseInactivity(inactivity),
      }),
    onSuccess: (created) => {
      setMasterPassword("");
      setConfirmation("");
      setProfilePassword("");
      setProfileConfirmation("");
      setPin("");
      if (onRecoveryKeyIssued) {
        onRecoveryKeyIssued(created.recoveryKey);
      } else {
        setLocalRecoveryKey(created.recoveryKey);
      }
    },
  });

  if (localRecoveryKey) {
    return (
      <RecoveryKeyReceiptPanel
        recoveryKey={localRecoveryKey}
        onConfirmed={() => {
          setLocalRecoveryKey(null);
          void client.invalidateQueries({ queryKey: nativeKeys.status });
          void client.invalidateQueries({ queryKey: nativeKeys.setup });
          client.removeQueries({ queryKey: ["session"] });
          void client.invalidateQueries({ queryKey: ["authProfiles"] });
        }}
      />
    );
  }

  return (
    <Gate
      title="Configurar cofre local"
      subtitle="Seus prontuários ficam criptografados neste computador."
    >
      <form
        autoComplete="off"
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (passwordIssues.valid && pinValid) createMutation.mutate();
        }}
      >
        <div className="grid gap-3 rounded-lg border border-clinical-border p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-clinical-muted">
            1. Perfil clínico local (administrador)
          </p>
          <Field label="Nome completo">
            <Input
              required
              minLength={2}
              maxLength={120}
              placeholder="Ex.: Dra. Maria Silva"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="CRM / UF (opcional)">
              <Input
                maxLength={120}
                placeholder="Ex.: CRM/SP 123456"
                value={crm}
                onChange={(event) => setCrm(event.target.value)}
              />
            </Field>
            <Field label="Especialidade (opcional)">
              <Input
                maxLength={120}
                placeholder="Ex.: Clínica Médica"
                value={specialty}
                onChange={(event) => setSpecialty(event.target.value)}
              />
            </Field>
          </div>
          <Field
            label={`Senha do perfil (${onboardingProfilePasswordMinLength} a ${onboardingProfilePasswordMaxLength} caracteres)`}
          >
            <Input
              type="password"
              autoComplete="new-password"
              minLength={onboardingProfilePasswordMinLength}
              required
              aria-invalid={passwordIssues.profileTooLong || passwordIssues.sameAsMaster}
              value={profilePassword}
              onChange={(event) => setProfilePassword(event.target.value)}
            />
          </Field>
          <p className="text-sm text-clinical-muted">
            É a senha para entrar no prontuário no dia a dia. Deve ser diferente da senha mestra do
            cofre, definida abaixo.
          </p>
          {passwordIssues.profileTooLong ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              A senha do perfil pode ter no máximo {onboardingProfilePasswordMaxLength} caracteres.
            </p>
          ) : null}
          {passwordIssues.sameAsMaster ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              A senha do perfil deve ser diferente da senha mestra do cofre.
            </p>
          ) : null}
          <Field label="Confirmar senha do perfil">
            <Input
              type="password"
              autoComplete="new-password"
              minLength={onboardingProfilePasswordMinLength}
              required
              aria-invalid={passwordIssues.profileConfirmationMismatch}
              value={profileConfirmation}
              onChange={(event) => setProfileConfirmation(event.target.value)}
            />
          </Field>
          {passwordIssues.profileConfirmationMismatch ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              As senhas do perfil não coincidem.
            </p>
          ) : null}
        </div>

        <div className="grid gap-3 rounded-lg border border-clinical-border p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-clinical-muted">
            2. Senha mestra do cofre
          </p>
          <Field label={`Senha mestra (mínimo ${onboardingMasterPasswordMinLength} caracteres)`}>
            <Input
              type="password"
              autoComplete="new-password"
              minLength={12}
              required
              aria-invalid={passwordIssues.masterTooLong}
              value={masterPassword}
              onChange={(event) => setMasterPassword(event.target.value)}
            />
          </Field>
          {passwordIssues.masterTooLong ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              A senha mestra pode ter no máximo {onboardingMasterPasswordMaxLength} caracteres.
            </p>
          ) : null}
          <p className="text-sm text-clinical-muted">
            Destranca o cofre criptografado. Guarde-a separada da senha do perfil: sem ela e sem a
            chave de recuperação, o cofre não pode ser aberto.
          </p>
          <Field label="Confirmar senha mestra">
            <Input
              type="password"
              autoComplete="new-password"
              minLength={12}
              required
              aria-invalid={passwordIssues.masterConfirmationMismatch}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </Field>
          {passwordIssues.masterConfirmationMismatch ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              As senhas mestras não coincidem.
            </p>
          ) : null}
        </div>

        <details className="rounded-lg border border-clinical-border p-3">
          <summary className="min-h-10 cursor-pointer rounded-sm py-2 text-xs font-semibold uppercase tracking-wide text-clinical-muted focus-visible:outline-2 focus-visible:outline-clinical-primary">
            3. Acesso rápido e bloqueio (opcional)
          </summary>
          <div className="mt-3 grid gap-3">
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                disabled={!status.methods.osKeyringAvailable}
                checked={status.methods.osKeyringAvailable && enableOsUnlock}
                onChange={(event) => setEnableOsUnlock(event.target.checked)}
              />
              <span className="font-medium text-clinical-text">
                Destrancar automaticamente neste computador (Cofre do SO)
                <span className="mt-0.5 block text-xs font-normal text-clinical-muted">
                  {status.methods.osKeyringAvailable
                    ? "Abre o cofre automaticamente usando o chaveiro criptografado do sistema operacional."
                    : (status.methods.osKeyringUnavailableReason ??
                      "Indisponível neste sistema operacional.")}
                </span>
              </span>
            </label>
            <Field label="PIN rápido opcional do seu perfil (4 a 6 dígitos)">
              <Input
                type="password"
                inputMode="numeric"
                pattern="\d{4,6}"
                maxLength={6}
                autoComplete="off"
                placeholder="4 a 6 dígitos"
                aria-invalid={!pinValid}
                value={pin}
                onChange={(event) => setPin(event.target.value.replaceAll(/\D/gu, "").slice(0, 6))}
              />
            </Field>
            {!pinValid ? (
              <p role="alert" className="text-xs text-clinical-danger-ink">
                Use entre 4 e 6 dígitos numéricos no PIN opcional ou deixe o campo em branco.
              </p>
            ) : null}
            <Field label="Bloqueio automático da sessão por inatividade">
              <select
                className="min-h-11 rounded-md border border-clinical-border bg-clinical-surface px-3 py-2 text-sm text-clinical-text"
                value={inactivity}
                onChange={(event) => setInactivity(event.target.value)}
              >
                {inactivityOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </details>

        {createMutation.error ? (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {authErrorMessage(
              createMutation.error,
              "Não foi possível criar o cofre. Confira os dados e tente novamente.",
            )}
          </p>
        ) : null}

        <Button
          type="submit"
          disabled={
            createMutation.isPending || name.trim().length < 2 || !passwordIssues.valid || !pinValid
          }
        >
          {createMutation.isPending ? (
            <ActivityIcon kind="vault" size={16} className="text-current" />
          ) : null}
          {createMutation.isPending
            ? "Criando cofre criptografado..."
            : "Criar cofre e gerar chave de recuperação"}
        </Button>
      </form>
    </Gate>
  );
}

function VaultUnlockForm({ status }: { status: LockedStatus }) {
  const client = useQueryClient();
  const [mode, setMode] = useState<"master" | "recovery">("master");
  const [password, setPassword] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [newMasterPassword, setNewMasterPassword] = useState("");
  const [confirmNewMaster, setConfirmNewMaster] = useState("");
  const autoUnlockAttempted = useRef(false);

  const onUnlocked = (next: VaultStatus) => {
    client.setQueryData(nativeKeys.status, next);
    void client.invalidateQueries({ queryKey: nativeKeys.status });
    void client.invalidateQueries({ queryKey: nativeKeys.setup });
    client.removeQueries({ queryKey: ["session"] });
    void client.invalidateQueries({ queryKey: ["authProfiles"] });
  };

  const osMutation = useMutation({
    mutationKey: nativeKeys.unlock,
    onMutate: () => client.cancelQueries({ queryKey: nativeKeys.status }),
    gcTime: 0,
    mutationFn: () => nativeVault.unlockOs(),
    onSuccess: onUnlocked,
  });

  const masterMutation = useMutation({
    mutationKey: nativeKeys.unlock,
    onMutate: () => client.cancelQueries({ queryKey: nativeKeys.status }),
    gcTime: 0,
    mutationFn: () => nativeVault.unlock(password),
    onSuccess: onUnlocked,
    onSettled: () => setPassword(""),
  });

  const recoveryMutation = useMutation({
    mutationKey: nativeKeys.unlock,
    onMutate: () => client.cancelQueries({ queryKey: nativeKeys.status }),
    gcTime: 0,
    mutationFn: () => nativeVault.unlockRecovery({ recoveryKey, newMasterPassword }),
    onSuccess: onUnlocked,
    onSettled: () => {
      setRecoveryKey("");
      setNewMasterPassword("");
      setConfirmNewMaster("");
    },
  });

  useEffect(() => {
    if (
      !status.metaMissing &&
      status.methods.osKeyring &&
      !status.manuallyLocked &&
      !autoUnlockAttempted.current
    ) {
      autoUnlockAttempted.current = true;
      osMutation.mutate();
    }
  }, [status.metaMissing, status.methods.osKeyring, status.manuallyLocked, osMutation]);

  if (status.metaMissing) {
    return (
      <Gate
        title="Cofre indisponível"
        subtitle="O arquivo de controle do cofre está ausente ou corrompido."
      >
        <p role="alert" className="text-sm text-clinical-danger-ink">
          O acesso foi bloqueado por segurança. Nenhum dado clínico é exibido sem o arquivo de
          controle íntegro do cofre. Para recuperar: restaure uma cópia válida desse arquivo a
          partir do backup do cofre, no computador/servidor onde ele fica, ou inicialize um novo
          cofre local — nenhuma das duas ações é feita nesta tela, para não sobrescrever um cofre
          recuperável. Depois de restaurar, esta tela detecta sozinha em poucos segundos, ou use
          “Verificar novamente”.
        </p>
        <Button type="button" variant="secondary" onClick={() => window.location.reload()}>
          Verificar novamente
        </Button>
      </Gate>
    );
  }

  if (masterMutation.isPending || recoveryMutation.isPending || osMutation.isPending) {
    return (
      <Gate title="Verificando o cofre">
        <LoadingNotice kind="assemble" size={30}>
          Aguarde a verificação de integridade do cofre.
        </LoadingNotice>
      </Gate>
    );
  }

  const activeError =
    mode === "master" ? (masterMutation.error ?? osMutation.error) : recoveryMutation.error;

  return (
    <Gate
      title="Destrancar cofre"
      subtitle={
        status.publicProfiles.length > 1
          ? `${status.publicProfiles.length} perfis clínicos cadastrados neste cofre local.`
          : "Cofre local trancado. Destranque para acessar os prontuários."
      }
    >
      {status.methods.osKeyring && status.manuallyLocked ? (
        <div className="mb-4">
          <Button
            type="button"
            variant="secondary"
            className="w-full"
            disabled={osMutation.isPending}
            onClick={() => osMutation.mutate()}
          >
            <ShieldCheck size={16} />
            Destrancar com o cofre do sistema
          </Button>
        </div>
      ) : null}

      {mode === "master" ? (
        <form
          autoComplete="off"
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            masterMutation.mutate();
          }}
        >
          <Field label="Senha mestra do cofre">
            <Input
              type="password"
              autoComplete="current-password"
              minLength={1}
              maxLength={1024}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          {activeError ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              {authErrorMessage(
                activeError,
                "Não foi possível abrir o cofre. Confira os dados e tente novamente.",
              )}
            </p>
          ) : null}
          <Button type="submit" disabled={masterMutation.isPending || password.length === 0}>
            Destrancar cofre
          </Button>
        </form>
      ) : null}

      {mode === "recovery" ? (
        <form
          autoComplete="off"
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (newMasterPassword === confirmNewMaster) recoveryMutation.mutate();
          }}
        >
          <Field label="Chave de recuperação">
            <Input
              required
              placeholder="XXXX-XXXX-XXXX-..."
              value={recoveryKey}
              onChange={(event) => setRecoveryKey(event.target.value)}
            />
          </Field>
          <Field label="Nova senha mestra (mínimo 12 caracteres)">
            <Input
              type="password"
              autoComplete="new-password"
              minLength={12}
              maxLength={1024}
              required
              value={newMasterPassword}
              onChange={(event) => setNewMasterPassword(event.target.value)}
            />
          </Field>
          <Field label="Confirmar nova senha mestra">
            <Input
              type="password"
              autoComplete="new-password"
              minLength={12}
              maxLength={1024}
              required
              value={confirmNewMaster}
              onChange={(event) => setConfirmNewMaster(event.target.value)}
            />
          </Field>
          {confirmNewMaster.length > 0 && newMasterPassword !== confirmNewMaster ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              As senhas mestras não coincidem.
            </p>
          ) : null}
          {activeError ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              {authErrorMessage(
                activeError,
                "Não foi possível abrir o cofre. Confira os dados e tente novamente.",
              )}
            </p>
          ) : null}
          <Button
            type="submit"
            disabled={
              recoveryMutation.isPending ||
              recoveryKey.trim().length < 16 ||
              newMasterPassword.length < 12 ||
              newMasterPassword !== confirmNewMaster
            }
          >
            <KeyRound size={16} />
            Recuperar cofre e redefinir senha mestra
          </Button>
        </form>
      ) : null}

      <div className="mt-5 flex flex-wrap gap-x-4 gap-y-2 border-t border-clinical-border pt-4 text-sm">
        {mode !== "master" ? (
          <button
            type="button"
            className="font-medium text-clinical-primary underline-offset-2 hover:underline"
            onClick={() => setMode("master")}
          >
            Usar senha mestra
          </button>
        ) : null}
        {mode !== "recovery" ? (
          <button
            type="button"
            className="font-medium text-clinical-muted underline-offset-2 hover:underline"
            onClick={() => setMode("recovery")}
          >
            Recuperar acesso com chave de recuperação
          </button>
        ) : null}
      </div>
    </Gate>
  );
}
