import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BackupVerificationSummary,
  NativeBackupPolicy,
  NativeJobSummary,
} from "@pluma/contracts/vault-jobs";
import { nativeRestoreUploadMaxBytes } from "@pluma/contracts/vault-jobs";
import { newId } from "@pluma/shared/ids";
import { ArcRings } from "@pluma/ui";
import { useConfirmDialog } from "../components/confirm-dialog";
import { Button, Field, FileInput, Input, Panel } from "../components/ui/primitives";
import { RowsSkeleton } from "./ui-feedback";
import { nativeBackups } from "../lib/api/native-backups";
import { queryKeys } from "../lib/api/query-keys";
import { ErrorNotice } from "./ui-feedback";

/** "1440" -> "1 dia"; "90" -> "1 h 30 min"; below an hour stays in minutes. */
function formatIntervalMinutes(value: string): string | null {
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes < 60) return null;
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? "1 dia" : `${days} dias`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hourLabel = hours === 1 ? "1 hora" : `${hours} horas`;
  return rest ? `${hourLabel} e ${rest} min` : hourLabel;
}

type PreflightSource =
  | { kind: "upload"; uploadId: string }
  | { kind: "artifact"; artifactId: string }
  | { kind: "path"; path: string };
type RestoreSource = PreflightSource | { kind: "file"; file: File } | { kind: "empty" };
type RestoreDraft =
  | { kind: "select"; source: RestoreSource }
  | { kind: "preflight"; source: PreflightSource; jobId: string; confirmation: string };

export function NativeBackupPanel() {
  const { confirm, dialog } = useConfirmDialog();
  const client = useQueryClient();
  const policy = useQuery({
    queryKey: queryKeys.backupPolicy,
    queryFn: nativeBackups.policy,
    refetchOnWindowFocus: false,
    refetchInterval: 5000,
  });
  const jobs = useQuery({
    queryKey: queryKeys.jobs,
    queryFn: nativeBackups.jobs,
    refetchInterval: 1500,
  });
  const [draft, setDraft] = useState<RestoreDraft>({ kind: "select", source: { kind: "empty" } });
  const [passphrase, setPassphrase] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const { source } = draft;
  const selectSource = (sourceLocal: RestoreSource) => {
    setDraft({ kind: "select", source: sourceLocal });
    if (sourceLocal.kind !== "file" && fileInput.current) fileInput.current.value = "";
  };
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.jobs }),
      client.invalidateQueries({ queryKey: queryKeys.backupPolicy }),
    ]);
  const create = useMutation({
    mutationFn: () => nativeBackups.create(newId(), "recovery"),
    onSuccess: refresh,
  });
  const archive = useMutation({
    mutationFn: () => nativeBackups.create(newId(), "clinical"),
    onSuccess: refresh,
  });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > nativeRestoreUploadMaxBytes)
        throw new Error("Envie até 64 MiB ou selecione uma cópia já disponível no servidor.");
      return nativeBackups.upload(file);
    },
    onSuccess: ({ uploadId }) => selectSource({ kind: "upload", uploadId }),
  });
  const preflight = useMutation({
    mutationFn: (sourceLocal2: PreflightSource) =>
      nativeBackups.preflight({
        requestId: newId(),
        ...(sourceLocal2.kind === "path"
          ? { sourcePath: sourceLocal2.path.trim() }
          : sourceLocal2.kind === "artifact"
            ? { artifactId: sourceLocal2.artifactId }
            : { uploadId: sourceLocal2.uploadId }),
        passphrase,
      }),
    onSuccess: ({ jobId }, sourceLocal3) => {
      setDraft({ kind: "preflight", source: sourceLocal3, jobId, confirmation: "" });
      void refresh();
    },
    onSettled: () => setPassphrase(""),
  });
  const selected =
    draft.kind === "preflight" ? jobs.data?.jobs.find((job) => job.id === draft.jobId) : undefined;
  const preview =
    selected?.status === "succeeded" && selected.result?.type === "preflight"
      ? selected.result
      : null;
  const apply = useMutation({
    mutationFn: (preflightId: string) =>
      nativeBackups.apply({
        requestId: newId(),
        preflightId,
        passphrase,
        confirmation: "RESTAURAR",
      }),
    onSuccess: refresh,
    onSettled: () => {
      setPassphrase("");
      setDraft((current) =>
        current.kind === "preflight" ? { ...current, confirmation: "" } : current,
      );
    },
  });
  const discard = useMutation({
    mutationFn: nativeBackups.discard,
    onSuccess: () => {
      selectSource({ kind: "empty" });
      setPassphrase("");
    },
  });
  const restoreBusy =
    upload.isPending || preflight.isPending || apply.isPending || discard.isPending;
  const preflightRunning = selected?.status === "queued" || selected?.status === "running";
  const preflightSource =
    source.kind === "upload" ||
    source.kind === "artifact" ||
    (source.kind === "path" && policy.data?.canUseLocalPaths && source.path.trim().length > 0)
      ? source
      : null;
  const managed = policy.data?.managed === true;
  const history = jobs.data?.jobs ?? [];
  const clinicalVersions = history.filter(
    (job, index) =>
      job.result?.type === "snapshot" &&
      job.result.clinicalArchive &&
      !history
        .slice(0, index)
        .some(
          (prior) =>
            prior.result?.type === "snapshot" &&
            prior.result.clinicalArchive &&
            job.result?.type === "snapshot" &&
            prior.result.sha256 === job.result.sha256,
        ),
  );
  const recoveryJobs = history.filter(
    (job) => !(job.result?.type === "snapshot" && job.result.clinicalArchive),
  );
  // Until policy and jobs resolve, managed/empty/actionable states would be
  // guesses; show loading (or the load error) instead of a false empty state.
  if (policy.data === undefined || jobs.data === undefined) {
    const loadError = policy.error ?? jobs.error;
    return (
      <Panel>
        {loadError ? (
          <>
            <p role="alert" className="mb-2 text-sm text-clinical-danger-ink">
              Não foi possível consultar as cópias de segurança.
            </p>
            <Button
              variant="secondary"
              disabled={policy.isFetching || jobs.isFetching}
              onClick={() => {
                void policy.refetch();
                void jobs.refetch();
              }}
            >
              Tentar novamente
            </Button>
          </>
        ) : (
          <RowsSkeleton label="Consultando cópias de segurança" rows={3} />
        )}
      </Panel>
    );
  }
  return (
    <div className="grid gap-6">
      {dialog}
      {!managed && (
        <Panel>
          <h2 className="text-lg font-semibold">Histórico dos prontuários</h2>
          <p className="mt-2 text-sm text-clinical-muted">
            Versões dos prontuários concluídos e documentos aprovados. Não restaura contas nem
            configurações do aplicativo.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              disabled={archive.isPending || !policy.data?.policy.clinicalArchive}
              onClick={() => archive.mutate()}
            >
              {archive.isPending ? "Registrando versão…" : "Registrar versão agora"}
            </Button>
          </div>
          {!policy.data?.policy.clinicalArchive && (
            <p className="mt-2 text-sm text-clinical-muted">
              Configure o histórico clínico abaixo para começar.
            </p>
          )}
          <ErrorNotice
            error={archive.error}
            message="Não foi possível registrar a versão clínica."
            className="mt-3"
          />
          <ul className="mt-4 grid min-h-24 content-start gap-3">
            {clinicalVersions.slice(0, 8).map((job) => (
              <JobRow key={job.id} job={job} restoreBusy={restoreBusy} onRestore={() => {}} />
            ))}
          </ul>
          {clinicalVersions.length > 8 && (
            <p className="mt-2 text-sm text-clinical-muted">
              Mostrando as 8 versões mais recentes de {clinicalVersions.length}.
            </p>
          )}
          {clinicalVersions.length === 0 && (
            <p className="mt-2 text-sm text-clinical-muted">Nenhuma versão clínica publicada.</p>
          )}
        </Panel>
      )}
      <Panel>
        <h2 className="text-lg font-semibold">Recuperação do aplicativo e do cofre</h2>
        <p className="mt-2 text-sm text-clinical-muted">
          A cópia completa restaura contas, configurações e todos os dados, inclusive transcrições e
          rascunhos. Guarde a senha de recuperação fora deste computador.
        </p>
        {policy.data?.verificationSummary ? (
          <RecoveryVerificationSummaryCard summary={policy.data.verificationSummary} />
        ) : null}
        {managed && (
          <p className="mt-2 text-sm text-clinical-muted">
            Rotina automática administrada pelo serviço. Para restaurar ou migrar uma cópia,
            solicite a credencial de recuperação por um canal seguro ao operador.
          </p>
        )}
        {(policy.data?.pendingReplicas ?? 0) > 0 ? (
          <output className="block mt-3 text-sm text-clinical-warning-ink">
            {policy.data?.pendingReplicas} cópia(s) ainda aguardam replicação. O Pluma Health
            tentará novamente enquanto o cofre estiver aberto.
          </output>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={() => create.mutate()} disabled={create.isPending}>
            {create.isPending ? <ArcRings animation="transfer" size={16} decorative /> : null}
            {create.isPending ? "Criando cópia completa…" : "Criar cópia completa agora"}
          </Button>
          {!managed && (
            <Button
              variant="secondary"
              disabled={restoreBusy}
              onClick={async () => {
                const confirmed = await confirm({
                  title: "Descartar prévias pendentes?",
                  description:
                    "As prévias de restauração e os arquivos temporários que você enviou serão descartados. As cópias de segurança e a fila de replicação serão mantidas.",
                  confirmLabel: "Descartar prévias",
                  tone: "danger",
                });
                if (confirmed) discard.mutate();
              }}
            >
              Descartar minhas prévias pendentes
            </Button>
          )}
        </div>
        <ErrorNotice
          error={create.error ?? discard.error}
          message="Não foi possível concluir a operação de cópia. Nenhuma cópia foi alterada."
          className="mt-3"
        />
        <ErrorNotice
          error={jobs.error ?? policy.error}
          message="Não foi possível carregar as cópias e a rotina de backup."
          onRetry={() => {
            void jobs.refetch();
            void policy.refetch();
          }}
          className="mt-3"
        />
        {recoveryJobs.length === 0 ? (
          <p className="mt-2 text-sm text-clinical-muted">Nenhuma cópia completa registrada.</p>
        ) : null}
        <ul className="mt-4 grid min-h-24 content-start gap-3">
          {recoveryJobs.slice(0, 8).map((job) => (
            <JobRow
              key={job.id}
              job={job}
              restoreBusy={restoreBusy}
              allowRestore={!managed}
              onRestore={(artifactId) => {
                selectSource({ kind: "artifact", artifactId });
                setPassphrase("");
              }}
            />
          ))}
        </ul>
        {recoveryJobs.length > 8 && (
          <p className="mt-2 text-sm text-clinical-muted">
            Mostrando as 8 cópias mais recentes de {recoveryJobs.length}.
          </p>
        )}
      </Panel>
      {!managed && (
        <Panel>
          <h2 className="text-lg font-semibold">Restaurar o cofre completo</h2>
          <p className="mt-2 text-sm text-clinical-muted">
            A prévia não substitui registros. A aplicação exige confirmação, preserva uma cópia
            local do estado atual e encerra todas as sessões. Cópias automáticas ficam pausadas até
            nova configuração.
          </p>
          <div className="mt-4 grid gap-4">
            <p className="text-sm text-clinical-muted">
              O envio pelo navegador aceita até 64 MiB. Para cópias maiores disponíveis no servidor,
              escolha “Usar na restauração” na lista de cópias.
            </p>
            <Field label="Arquivo de recuperação (.plumavault)">
              <FileInput
                ref={fileInput}
                accept=".plumavault"
                disabled={restoreBusy}
                fileName={source.kind === "file" ? source.file.name : null}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  selectSource(file ? { kind: "file", file } : { kind: "empty" });
                  setPassphrase("");
                }}
              />
            </Field>
            <Button
              variant="secondary"
              disabled={source.kind !== "file" || restoreBusy}
              onClick={() => {
                if (source.kind === "file") upload.mutate(source.file);
              }}
            >
              {upload.isPending ? (
                <ArcRings
                  animation="transfer"
                  size={16}
                  decorative
                  className="text-clinical-primary"
                />
              ) : null}
              {upload.isPending
                ? "Enviando arquivo criptografado…"
                : "Enviar arquivo criptografado"}
            </Button>
            {source.kind === "upload" ? (
              <output className="block text-sm text-clinical-success-ink">
                Arquivo recebido em área temporária criptografada.
              </output>
            ) : null}
            {source.kind === "artifact" ? (
              <output className="block text-sm text-clinical-success-ink">
                Cópia do servidor selecionada para restauração.
              </output>
            ) : null}
            {policy.data?.canUseLocalPaths ? (
              <Field label="Ou caminho do arquivo no computador servidor">
                <Input
                  value={source.kind === "path" ? source.path : ""}
                  disabled={restoreBusy}
                  onChange={(event) => {
                    selectSource({ kind: "path", path: event.target.value });
                    if (source.kind !== "path" || draft.kind === "preflight") setPassphrase("");
                  }}
                  placeholder="Caminho completo de uma cópia .plumavault"
                />
              </Field>
            ) : null}
            <Field
              label={
                preview
                  ? "Digite novamente a senha da cópia"
                  : "Senha de recuperação da cópia (mínimo 12 caracteres)"
              }
            >
              <Input
                type="password"
                autoComplete="off"
                minLength={12}
                maxLength={1024}
                disabled={restoreBusy}
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
              />
            </Field>
            {!preview ? (
              <Button
                disabled={
                  restoreBusy || preflightRunning || passphrase.length < 12 || !preflightSource
                }
                onClick={() => {
                  if (preflightSource) preflight.mutate(preflightSource);
                }}
              >
                {preflight.isPending || preflightRunning ? (
                  <ArcRings animation="assemble" size={16} decorative />
                ) : null}
                {preflight.isPending || preflightRunning
                  ? "Validando cópia…"
                  : "Validar cópia antes de restaurar"}
              </Button>
            ) : null}
            {preflightRunning ? (
              <output className="inline-flex items-center gap-2 text-sm text-clinical-muted">
                <ArcRings
                  animation="assemble"
                  size={20}
                  decorative
                  className="text-clinical-primary"
                />
                <span>{selected.progress?.message ?? "Validando arquivo..."}</span>
              </output>
            ) : null}
            <ErrorNotice
              error={upload.error ?? preflight.error ?? apply.error}
              message="Não foi possível concluir esta etapa da restauração. Nenhum registro clínico foi substituído."
            />
            {selected?.status === "failed" ? (
              <p role="alert" className="text-sm text-clinical-danger-ink">
                A cópia não pôde ser validada. Confira o arquivo e a senha; nenhum registro clínico
                foi substituído.
              </p>
            ) : null}
            {preview && draft.kind === "preflight" ? (
              <div className="grid gap-3 rounded-lg border border-clinical-warning/35 bg-clinical-warning-surface text-clinical-warning-ink p-4">
                <p className="font-medium">
                  Prévia validada: a cópia contém {preview.facts} registros e {preview.projections}{" "}
                  índices derivados.
                </p>
                <p className="text-sm">
                  {preview.sameVault
                    ? "A cópia pertence a este cofre."
                    : "Atenção: a cópia pertence a outro cofre."}{" "}
                  {preview.olderSnapshot
                    ? "Há atividade mais recente no cofre atual; ela ficará preservada na cópia de segurança."
                    : ""}
                </p>
                <Field label="Digite RESTAURAR para confirmar">
                  <Input
                    autoComplete="off"
                    value={draft.confirmation}
                    disabled={restoreBusy}
                    onChange={(event) => setDraft({ ...draft, confirmation: event.target.value })}
                  />
                </Field>
                <Button
                  disabled={
                    draft.confirmation !== "RESTAURAR" || passphrase.length < 12 || restoreBusy
                  }
                  onClick={() => apply.mutate(preview.preflightId)}
                >
                  {apply.isPending ? <ArcRings animation="transfer" size={16} decorative /> : null}
                  {apply.isPending ? "Restaurando cópia validada…" : "Restaurar cópia validada"}
                </Button>
              </div>
            ) : null}
          </div>
        </Panel>
      )}
      {policy.data && !managed ? (
        <details className="grid gap-3">
          <summary className="min-h-9 cursor-pointer rounded-sm py-1 font-medium text-clinical-primary focus-visible:outline-2 focus-visible:outline-clinical-primary">
            Avançado: rotinas, agendas, espelhos e retenção
          </summary>
          <BackupPolicyForm
            key={policy.data.policy.updatedAt}
            policy={policy.data.policy}
            local={policy.data.canUseLocalPaths}
          />
        </details>
      ) : null}
    </div>
  );
}
function RecoveryVerificationSummaryCard({ summary }: { summary: BackupVerificationSummary }) {
  const { lastVerifiedBackup, lastProvenRestore, lastVerifiedPreflight, storageLocality } = summary;
  const sameFsWarning =
    storageLocality.sameFilesystemAsVault === true ||
    storageLocality.mirrorsOnSameFilesystemAsVault > 0;
  return (
    <section
      aria-label="Estado de recuperação verificada"
      className="mt-4 grid gap-3 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-4 text-sm"
    >
      <h3 className="font-semibold text-clinical-text">Estado de recuperação verificada</h3>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="grid gap-1 rounded-md border border-clinical-border bg-clinical-surface p-3">
          <span className="text-xs font-medium text-clinical-muted">Última cópia verificada</span>
          {lastVerifiedBackup ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium tabular-nums">
                  {new Date(lastVerifiedBackup.completedAt).toLocaleString("pt-BR")}
                </span>
                <span
                  className={
                    lastVerifiedBackup.verifiedOnDisk
                      ? "rounded border border-clinical-success/25 bg-clinical-success-surface px-1.5 py-0.5 text-xs font-medium text-clinical-success-ink"
                      : "rounded border border-clinical-danger/35 bg-clinical-danger-surface px-1.5 py-0.5 text-xs font-medium text-clinical-danger-ink"
                  }
                >
                  {lastVerifiedBackup.verifiedOnDisk
                    ? "Arquivo verificado em disco"
                    : "Arquivo indisponível ou divergente"}
                </span>
              </div>
              <p className="text-xs text-clinical-muted tabular-nums">
                Checkpoint seq {lastVerifiedBackup.throughGlobalSeq} · SHA-256{" "}
                <span className="font-mono">{lastVerifiedBackup.sha256.slice(0, 12)}</span>
              </p>
              <p className="text-xs text-clinical-muted">
                {lastVerifiedBackup.pendingReplicas > 0
                  ? `${lastVerifiedBackup.pendingReplicas} réplica(s) pendente(s)`
                  : lastVerifiedBackup.mirrorDirectoriesCount > 0
                    ? `Espelhos atualizados (${lastVerifiedBackup.mirrorDirectoriesCount})`
                    : "Nenhum espelho configurado"}
              </p>
            </>
          ) : (
            <p className="text-clinical-muted">Nenhuma cópia verificada registrada</p>
          )}
        </div>

        <div className="grid gap-1 rounded-md border border-clinical-border bg-clinical-surface p-3">
          <span className="text-xs font-medium text-clinical-muted">Último restore comprovado</span>
          {lastProvenRestore ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium tabular-nums">
                  {new Date(lastProvenRestore.completedAt).toLocaleString("pt-BR")}
                </span>
                <span className="rounded border border-clinical-success/25 bg-clinical-success-surface px-1.5 py-0.5 text-xs font-medium text-clinical-success-ink">
                  Restauração aplicada e comprovada
                </span>
              </div>
              <p className="break-all text-xs text-clinical-muted">
                Cópia de segurança:{" "}
                <span className="font-mono">{lastProvenRestore.safetyFileName}</span>
              </p>
            </>
          ) : (
            <p className="text-clinical-muted">
              Nenhuma restauração aplicada registrada neste cofre
            </p>
          )}
          {lastVerifiedPreflight ? (
            <div className="mt-2 border-t border-clinical-border pt-2 text-xs text-clinical-muted">
              <p className="font-medium text-clinical-text">
                Última prévia verificada (isolada, sem substituir o cofre)
              </p>
              <p className="tabular-nums">
                {new Date(lastVerifiedPreflight.completedAt).toLocaleString("pt-BR")} ·{" "}
                {lastVerifiedPreflight.facts} fatos · {lastVerifiedPreflight.projections} projeções
                · {lastVerifiedPreflight.sameVault ? "Mesmo cofre" : "Outro cofre"}
              </p>
              <p className="font-mono">
                SHA-256: {lastVerifiedPreflight.sourceSha256.slice(0, 12)}
              </p>
            </div>
          ) : null}
        </div>
      </div>

      <div
        role={sameFsWarning ? "alert" : "note"}
        className={
          sameFsWarning
            ? "grid gap-1 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-xs text-clinical-warning-ink"
            : "grid gap-1 rounded-md border border-clinical-border bg-clinical-surface p-3 text-xs text-clinical-muted"
        }
      >
        <p className="font-medium">Aviso de mídia física</p>
        <p>Pastas distintas neste computador não garantem discos físicos separados.</p>
        {storageLocality.sameFilesystemAsVault === true &&
        storageLocality.mirrorsOnSameFilesystemAsVault > 0 ? (
          <p>
            O destino principal e {storageLocality.mirrorsOnSameFilesystemAsVault} espelho(s)
            compartilham o mesmo sistema de arquivos/volume do cofre ativo.
          </p>
        ) : storageLocality.sameFilesystemAsVault === true ? (
          <p>
            O destino principal de backup compartilha o mesmo sistema de arquivos/volume do cofre
            ativo.
          </p>
        ) : storageLocality.mirrorsOnSameFilesystemAsVault > 0 ? (
          <p>
            {storageLocality.mirrorsOnSameFilesystemAsVault} espelho(s) configurado(s) compartilham
            o mesmo sistema de arquivos/volume do cofre ativo.
          </p>
        ) : storageLocality.sameFilesystemAsVault === null ? (
          <p>
            Não foi possível confirmar o volume do destino principal agora (pasta ausente ou
            desmontada).
          </p>
        ) : null}
      </div>
    </section>
  );
}

function JobRow({
  job,
  restoreBusy,
  onRestore,
  allowRestore = true,
}: {
  job: NativeJobSummary;
  allowRestore?: boolean;
  restoreBusy: boolean;
  onRestore: (artifactId: string) => void;
}) {
  const labels = {
    "vault.snapshot.create": "Cópia criptografada",
    "vault.restore.preflight": "Prévia de restauração",
    "vault.restore.apply": "Restauração",
  };
  const status = {
    queued: "Na fila",
    running: "Em andamento",
    succeeded: "Concluído",
    failed: "Falhou",
    cancelled: "Interrompido",
  };
  const artifact =
    job.result?.type === "snapshot"
      ? job.result.artifactId
      : job.result?.type === "restore"
        ? job.result.safetyArtifactId
        : null;
  return (
    <li className="rounded-lg border border-clinical-border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2">
          {job.status === "running" || job.status === "queued" ? (
            <ArcRings
              animation={job.type === "vault.restore.preflight" ? "assemble" : "transfer"}
              size={16}
              decorative
              className="text-clinical-primary"
            />
          ) : null}
          <span>
            {job.result?.type === "snapshot" && job.result.clinicalArchive
              ? job.result.unchanged
                ? "Versão existente verificada"
                : "Versão clínica"
              : labels[job.type]}{" "}
            · {status[job.status]} · {new Date(job.createdAt).toLocaleString("pt-BR")}
          </span>
        </span>
        {artifact ? (
          <div className="flex flex-wrap items-center gap-3">
            {job.result?.type === "snapshot" && job.result.clinicalArchive ? (
              <span className="text-clinical-muted">Arquivo clínico seletivo (.plumaclinical)</span>
            ) : job.result?.type === "snapshot" && job.result.repository ? (
              <span className="text-clinical-muted">Versão deduplicada (repositório)</span>
            ) : (
              <a
                className="font-medium text-clinical-primary underline"
                href={nativeBackups.downloadUrl(artifact)}
              >
                {job.result?.type === "restore"
                  ? "Baixar cópia anterior preservada"
                  : "Baixar .plumavault"}
              </a>
            )}
            {allowRestore && !(job.result?.type === "snapshot" && job.result.clinicalArchive) && (
              <Button
                variant="secondary"
                onClick={() => onRestore(artifact)}
                disabled={restoreBusy}
              >
                Usar na restauração
              </Button>
            )}
          </div>
        ) : null}
      </div>
      {job.status === "running" || job.status === "queued" ? (
        <div className="mt-2 grid gap-1">
          <progress
            aria-label={job.progress?.message ?? status[job.status]}
            className="h-2 w-full accent-clinical-primary"
            {...(job.progress?.total
              ? { max: job.progress.total, value: job.progress.current ?? 0 }
              : {})}
          />
          <p className="text-xs text-clinical-muted tabular-nums">
            {job.progress?.message ?? status[job.status]}
            {job.progress?.total
              ? ` · ${Math.floor(((job.progress.current ?? 0) / job.progress.total) * 100)}%`
              : ""}
          </p>
        </div>
      ) : job.progress?.message ? (
        <p className="mt-1 text-clinical-muted">{job.progress.message}</p>
      ) : null}
      {job.error ? (
        <p role="alert" className="mt-1 text-clinical-danger-ink">
          {job.error}
        </p>
      ) : null}
      {job.result?.type === "snapshot" && (job.result.retentionWarnings ?? 0) > 0 ? (
        <output className="block mt-1 text-clinical-warning-ink">
          Algumas versões antigas não puderam ser excluídas com segurança.
        </output>
      ) : null}
      {job.result?.type === "snapshot" ? (
        <details className="mt-1 text-xs text-clinical-muted">
          <summary className="min-h-9 cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-clinical-primary">
            Detalhes da cópia
          </summary>
          <p className="break-all font-mono">SHA-256: {job.result.sha256}</p>
        </details>
      ) : null}
    </li>
  );
}
function BackupPolicyForm({ policy, local }: { policy: NativeBackupPolicy; local: boolean }) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(Boolean(policy.clinicalArchive) && policy.enabled);
  const [timestampFrequency, setTimestampFrequency] = useState<
    "off" | "consultation" | "daily" | "weekly" | "monthly"
  >(policy.timestamp?.frequency ?? "off");
  const [timestampEndpoint, setTimestampEndpoint] = useState(policy.timestamp?.endpoint ?? "");
  const [timestampPem, setTimestampPem] = useState(
    (policy.timestamp?.trustedCertificates ?? []).join("\n"),
  );
  const [timestampOid, setTimestampOid] = useState(policy.timestamp?.policyOid ?? "");
  const [timestampRevocation, setTimestampRevocation] = useState(
    policy.timestamp?.requireRevocationEvidence ?? true,
  );

  const recovery = policy.recoveryRoutine;
  const [recoveryEnabled, setRecoveryEnabled] = useState(
    recovery?.enabled ?? (!policy.clinicalArchive && policy.enabled),
  );
  const [recoveryIntervalEnabled, setRecoveryIntervalEnabled] = useState(
    recovery?.intervalEnabled ?? true,
  );
  const [recoveryInterval, setRecoveryInterval] = useState(
    String(recovery?.intervalMinutes ?? (!policy.clinicalArchive ? policy.intervalMinutes : 1440)),
  );
  const [recoveryDaily, setRecoveryDaily] = useState(Boolean(recovery?.dailyAt));
  const [recoveryTime, setRecoveryTime] = useState(recovery?.dailyAt ?? "23:00");
  const [recoveryClose, setRecoveryClose] = useState(recovery?.onClose ?? false);
  const [recoveryLock, setRecoveryLock] = useState(recovery?.onLock ?? false);
  const [recoveryDirectory, setRecoveryDirectory] = useState(
    recovery?.directory ?? policy.directory,
  );
  const [recoveryMirrors, setRecoveryMirrors] = useState(
    (
      recovery?.mirrorDirectories ??
      (!policy.clinicalArchive ? policy.mirrorDirectories : []) ??
      []
    ).join("\n"),
  );
  const [deduplicate, setDeduplicate] = useState(recovery?.deduplicate ?? false);
  const [transcripts, setTranscripts] = useState(policy.clinicalArchive?.transcripts ?? false);
  const [drafts, setDrafts] = useState(policy.clinicalArchive?.drafts ?? false);
  const [scheduling, setScheduling] = useState(policy.clinicalArchive?.scheduling ?? false);
  const [compressionLevel, setCompressionLevel] = useState(policy.compressionLevel ?? 6);
  const [onLock, setOnLock] = useState(policy.onLock ?? false);
  const [intervalEnabled, setIntervalEnabled] = useState(policy.intervalEnabled !== false);
  const [interval, setInterval] = useState(String(policy.intervalMinutes));
  const [afterConsultation, setAfterConsultation] = useState(
    policy.clinicalArchive ? (policy.afterConsultation ?? true) : true,
  );
  const [onClose, setOnClose] = useState(policy.onClose ?? false);
  const [dailyEnabled, setDailyEnabled] = useState(Boolean(policy.dailyAt));
  const [dailyAt, setDailyAt] = useState(policy.dailyAt ?? "20:00");
  const [timezone, setTimezone] = useState(policy.timezone ?? "America/Sao_Paulo");
  const [directory, setDirectory] = useState(
    policy.clinicalArchive ? policy.directory : policy.directory + "-clinical",
  );
  const [mirrors, setMirrors] = useState(
    (policy.clinicalArchive ? (policy.mirrorDirectories ?? []) : []).join("\n"),
  );
  const [retentionEnabled, setRetentionEnabled] = useState(
    Boolean(recovery?.retention ?? (!policy.clinicalArchive ? policy.retention : null)),
  );
  const [daily, setDaily] = useState(
    String(
      recovery?.retention?.daily ??
        (!policy.clinicalArchive ? policy.retention?.daily : undefined) ??
        30,
    ),
  );
  const [weekly, setWeekly] = useState(
    String(
      recovery?.retention?.weekly ??
        (!policy.clinicalArchive ? policy.retention?.weekly : undefined) ??
        12,
    ),
  );
  const [monthly, setMonthly] = useState(
    String(
      recovery?.retention?.monthly ??
        (!policy.clinicalArchive ? policy.retention?.monthly : undefined) ??
        12,
    ),
  );
  const mutation = useMutation({
    mutationFn: () =>
      nativeBackups.setPolicy({
        enabled,
        deduplicate: false,
        clinicalArchive: { transcripts, drafts, scheduling },
        ...(local
          ? {
              recoveryRoutine: {
                enabled: recoveryEnabled,
                intervalMinutes: Number(recoveryInterval),
                intervalEnabled: recoveryIntervalEnabled,
                dailyAt: recoveryDaily ? recoveryTime : null,
                onClose: recoveryClose,
                onLock: recoveryLock,
                directory: recoveryDirectory,
                mirrorDirectories: recoveryMirrors
                  .split("\n")
                  .map((item) => item.trim())
                  .filter(Boolean),
                deduplicate,
                retention: retentionEnabled
                  ? { daily: Number(daily), weekly: Number(weekly), monthly: Number(monthly) }
                  : null,
              },
            }
          : {}),
        compressionLevel,
        onLock,
        intervalEnabled,
        intervalMinutes: Number(interval),
        afterConsultation,
        onClose,
        dailyAt: dailyEnabled ? dailyAt : null,
        timezone,
        ...(local
          ? {
              directory,
              timestamp:
                timestampFrequency === "off"
                  ? null
                  : {
                      frequency: timestampFrequency,
                      endpoint: timestampEndpoint.trim(),
                      trustedCertificates:
                        timestampPem.match(
                          /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu,
                        ) ?? [],
                      ...(timestampOid.trim() ? { policyOid: timestampOid.trim() } : {}),
                      requireRevocationEvidence: timestampRevocation,
                    },
              mirrorDirectories: mirrors
                .split("\n")
                .map((item) => item.trim())
                .filter(Boolean),
            }
          : {}),
        retention: null,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.backupPolicy }),
  });
  return (
    <Panel>
      <h2 className="text-lg font-semibold">Configuração das rotinas</h2>
      <p className="mt-2 text-sm text-clinical-muted">
        As duas rotinas são independentes, com agenda e destinos próprios. Não sincronize a pasta
        ativa do cofre.
      </p>
      {!local && !policy.clinicalArchive && (
        <p className="mt-2 text-sm text-clinical-warning-ink">
          Configure os destinos iniciais no computador servidor.
        </p>
      )}
      <form
        className="mt-4 grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <fieldset className="grid gap-4 rounded-lg border border-clinical-border p-4">
          <legend className="font-semibold">1. Histórico dos prontuários — incremental</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-clinical-primary"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            Ativar histórico clínico automático
          </label>
          <fieldset disabled={!enabled} className="grid gap-4 disabled:opacity-60">
            <div className="grid gap-2 rounded-md border border-clinical-border p-3 text-sm">
              <p>
                Prontuário concluído, documentos aprovados e adendos, dados clínicos estruturados,
                exames, áudios arquivados e suas autorizações são preservados.
              </p>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={transcripts}
                  onChange={(e) => setTranscripts(e.target.checked)}
                />{" "}
                Transcrições brutas
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={drafts}
                  onChange={(e) => setDrafts(e.target.checked)}
                />{" "}
                Rascunhos e documentos não aprovados
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={scheduling}
                  onChange={(e) => setScheduling(e.target.checked)}
                />{" "}
                Agenda e agendamentos
              </label>
              <p className="text-clinical-warning-ink">
                Versões são preservadas sem rotação automática. Preserve a pasta inteira, inclusive
                .pluma-clinical-v1. Alterar categorias não remove arquivos já publicados.
              </p>
            </div>
            <Field label="Compressão antes da criptografia (novos dados)">
              <select
                className="rounded-md border border-clinical-border bg-clinical-surface p-2"
                value={compressionLevel}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (value === 3 || value === 6 || value === 12 || value === 22)
                    setCompressionLevel(value);
                }}
              >
                <option value={3}>Rápida — Zstd 3</option>
                <option value={6}>Equilibrada — Zstd 6</option>
                <option value={12}>Alta — Zstd 12</option>
                <option value={22}>Máxima — Zstd 22</option>
              </select>
            </Field>
            {local ? (
              <fieldset className="grid gap-3 rounded-lg border border-clinical-border p-3">
                <legend className="text-sm font-semibold">
                  Carimbo de tempo que comprova a data (RFC 3161)
                </legend>
                <Field label="Frequência">
                  <select
                    className="rounded-md border border-clinical-border bg-clinical-surface p-2"
                    value={timestampFrequency}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (
                        value === "off" ||
                        value === "consultation" ||
                        value === "daily" ||
                        value === "weekly" ||
                        value === "monthly"
                      )
                        setTimestampFrequency(value);
                    }}
                  >
                    <option value="off">Desativado</option>
                    <option value="consultation">
                      Após atendimentos (verificação a cada minuto)
                    </option>
                    <option value="daily">Diária</option>
                    <option value="weekly">Semanal</option>
                    <option value="monthly">Mensal</option>
                  </select>
                </Field>
                {timestampFrequency !== "off" ? (
                  <>
                    <Field label="URL HTTPS da autoridade de carimbo">
                      <input
                        className="rounded-md border border-clinical-border bg-clinical-surface p-2"
                        type="url"
                        required
                        value={timestampEndpoint}
                        onChange={(event) => setTimestampEndpoint(event.target.value)}
                      />
                    </Field>
                    <Field label="Certificados de confiança (arquivo PEM)">
                      <textarea
                        className="rounded-md border border-clinical-border bg-clinical-surface p-2 font-mono text-xs"
                        required
                        rows={5}
                        value={timestampPem}
                        onChange={(event) => setTimestampPem(event.target.value)}
                      />
                    </Field>
                    <Field label="Identificador da política (OID, opcional)">
                      <input
                        className="rounded-md border border-clinical-border bg-clinical-surface p-2"
                        value={timestampOid}
                        onChange={(event) => setTimestampOid(event.target.value)}
                      />
                    </Field>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 accent-clinical-primary"
                        checked={timestampRevocation}
                        onChange={(event) => setTimestampRevocation(event.target.checked)}
                      />{" "}
                      Exigir evidência de revogação na validação
                    </label>
                    <p className="text-sm text-clinical-muted">
                      Apenas o resumo criptográfico é transmitido. Configure uma autoridade
                      credenciada na ICP-Brasil se precisar dessa qualificação. A verificação RFC
                      3161 não comprova por si só o credenciamento. Os lotes são avaliados após as
                      20h, no fuso configurado, enquanto o cofre está aberto.
                    </p>
                  </>
                ) : null}
              </fieldset>
            ) : null}
            <fieldset className="grid gap-3 rounded-lg border border-clinical-border p-3">
              <legend className="text-sm font-semibold">Quando criar uma cópia</legend>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={onLock}
                  onChange={(event) => setOnLock(event.target.checked)}
                />
                Antes de bloquear o cofre
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={afterConsultation}
                  onChange={(event) => setAfterConsultation(event.target.checked)}
                />
                Após concluir atendimentos
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={onClose}
                  onChange={(event) => setOnClose(event.target.checked)}
                />
                Ao fechar o aplicativo, se houver alterações
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={dailyEnabled}
                  onChange={(event) => setDailyEnabled(event.target.checked)}
                />
                Diariamente em horário definido
              </label>
              {dailyEnabled ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Field label="Horário diário">
                    <Input
                      type="time"
                      lang="pt-BR"
                      required
                      value={dailyAt}
                      onChange={(event) => setDailyAt(event.target.value)}
                    />
                  </Field>
                  <Field label="Fuso horário (ex.: America/Sao_Paulo)">
                    <Input
                      value={timezone}
                      required
                      onChange={(event) => setTimezone(event.target.value)}
                    />
                  </Field>
                </div>
              ) : null}
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={intervalEnabled}
                  onChange={(event) => setIntervalEnabled(event.target.checked)}
                />
                Em intervalos regulares
              </label>
              <Field label="Intervalo entre cópias (minutos)">
                <Input
                  type="number"
                  min={5}
                  max={10080}
                  required
                  disabled={!intervalEnabled}
                  value={interval}
                  onChange={(event) => setInterval(event.target.value)}
                />
                {formatIntervalMinutes(interval) ? (
                  <span className="text-xs font-normal text-clinical-muted">
                    Equivale a {formatIntervalMinutes(interval)}.
                  </span>
                ) : null}
              </Field>
            </fieldset>
            <Field label="Pasta do histórico clínico">
              <Input
                value={directory}
                disabled={!local}
                onChange={(event) => setDirectory(event.target.value)}
              />
            </Field>
            <Field label="Destinos adicionais (um caminho absoluto por linha)">
              <textarea
                className="min-h-24 rounded-lg border border-clinical-border bg-clinical-surface p-3 text-sm"
                value={mirrors}
                disabled={!local}
                onChange={(event) => setMirrors(event.target.value)}
              />
            </Field>
            <p className="text-sm text-clinical-muted">
              Crie as pastas adicionais antes de salvar. Podem ser pastas sincronizadas pelo
              OneDrive, Google Drive, Dropbox, iCloud, Nextcloud ou unidades externas. A verificação
              confirma o arquivo no destino local, não o envio pelo provedor. As cópias pendentes
              são retomadas após desbloqueio.
            </p>
          </fieldset>
        </fieldset>
        <fieldset
          disabled={!local}
          className="grid gap-4 rounded-lg border border-clinical-border p-4"
        >
          <legend className="font-semibold">2. Recuperação operacional — cofre completo</legend>
          <p className="text-sm text-clinical-warning-ink">
            Inclui todos os dados persistidos, inclusive os excluídos do histórico clínico. Mantenha
            estes destinos separados.
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-clinical-primary"
              checked={recoveryEnabled}
              onChange={(e) => setRecoveryEnabled(e.target.checked)}
            />{" "}
            Ativar recuperação operacional automática
          </label>
          <fieldset disabled={!recoveryEnabled} className="grid gap-4 disabled:opacity-60">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={recoveryIntervalEnabled}
                onChange={(e) => setRecoveryIntervalEnabled(e.target.checked)}
              />{" "}
              Em intervalos regulares
            </label>
            <Field label="Intervalo (minutos)">
              <Input
                type="number"
                min={5}
                max={10080}
                disabled={!recoveryIntervalEnabled}
                value={recoveryInterval}
                onChange={(e) => setRecoveryInterval(e.target.value)}
              />
              {formatIntervalMinutes(recoveryInterval) ? (
                <span className="text-xs font-normal text-clinical-muted">
                  Equivale a {formatIntervalMinutes(recoveryInterval)}.
                </span>
              ) : null}
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={recoveryDaily}
                onChange={(e) => setRecoveryDaily(e.target.checked)}
              />{" "}
              Diariamente em horário definido
            </label>
            {recoveryDaily && (
              <Field label="Horário">
                <Input
                  type="time"
                  lang="pt-BR"
                  value={recoveryTime}
                  onChange={(e) => setRecoveryTime(e.target.value)}
                />
              </Field>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={recoveryClose}
                onChange={(e) => setRecoveryClose(e.target.checked)}
              />{" "}
              Ao fechar, se houver alterações
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={recoveryLock}
                onChange={(e) => setRecoveryLock(e.target.checked)}
              />{" "}
              Antes de bloquear o cofre
            </label>
            <Field label="Pasta da recuperação operacional">
              <Input
                value={recoveryDirectory}
                onChange={(e) => setRecoveryDirectory(e.target.value)}
              />
            </Field>
            <Field label="Destinos adicionais exclusivos (um caminho por linha)">
              <textarea
                className="min-h-24 rounded-lg border border-clinical-border bg-clinical-surface p-3 text-sm"
                value={recoveryMirrors}
                onChange={(e) => setRecoveryMirrors(e.target.value)}
              />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={deduplicate}
                onChange={(e) => setDeduplicate(e.target.checked)}
              />{" "}
              Reutilizar blocos de cópias completas automáticas (experimental)
            </label>
            {deduplicate && (
              <p className="text-sm text-clinical-muted">
                Preserve a pasta .pluma-repository-v1 junto com os manifestos. Cópias manuais são
                portáteis. A retenção limita manifestos, não o espaço ocupado pelos blocos
                compartilhados. Para recuperar espaço, use a compactação offline verificada em uma
                nova pasta, sem alterar a original.
              </p>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={retentionEnabled}
                onChange={(event) => setRetentionEnabled(event.target.checked)}
              />
              Limitar versões automáticas na pasta principal
            </label>
            {retentionEnabled ? (
              <div className="grid gap-3">
                <p className="text-sm text-clinical-warning-ink">
                  ATENÇÃO: cópias automáticas antigas serão excluídas da pasta principal após uma
                  nova cópia verificada. Cópias manuais, de segurança da restauração, pendentes de
                  replicação e das últimas 24h são preservadas. Pastas adicionais não são limpas
                  automaticamente.
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <Field label="Diárias">
                    <Input
                      type="number"
                      min={1}
                      max={365}
                      required
                      value={daily}
                      onChange={(event) => setDaily(event.target.value)}
                    />
                  </Field>
                  <Field label="Semanais">
                    <Input
                      type="number"
                      min={1}
                      max={104}
                      required
                      value={weekly}
                      onChange={(event) => setWeekly(event.target.value)}
                    />
                  </Field>
                  <Field label="Mensais">
                    <Input
                      type="number"
                      min={1}
                      max={120}
                      required
                      value={monthly}
                      onChange={(event) => setMonthly(event.target.value)}
                    />
                  </Field>
                </div>
              </div>
            ) : null}
          </fieldset>
        </fieldset>
        <ErrorNotice
          error={mutation.error}
          message="Não foi possível salvar a rotina de backup. Ela continua como estava."
        />
        <Button
          type="submit"
          disabled={
            mutation.isPending ||
            Number(interval) < 5 ||
            Number(interval) > 10080 ||
            (!local && !policy.clinicalArchive) ||
            (local &&
              (Number(recoveryInterval) < 5 ||
                Number(recoveryInterval) > 10080 ||
                (recoveryEnabled &&
                  !recoveryIntervalEnabled &&
                  !recoveryDaily &&
                  !recoveryClose &&
                  !recoveryLock))) ||
            (enabled &&
              !intervalEnabled &&
              !afterConsultation &&
              !onClose &&
              !onLock &&
              !dailyEnabled)
          }
        >
          Salvar as duas rotinas
        </Button>
      </form>
    </Panel>
  );
}
