import { useAtomValue } from "@effect/atom-react";
import { serverConnectionAtom } from "@pluma/client-runtime";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { nativeRestoreUploadMaxBytes } from "@pluma/contracts/vault-jobs";
import { newId } from "@pluma/shared/ids";
import { ArcRings } from "@pluma/ui";
import { useConfirmDialog } from "../components/confirm-dialog";
import { Button, Field, FileInput, Input, Panel } from "../components/ui/primitives";
import { nativeBackups } from "../lib/api/native-backups";
import { queryKeys } from "../lib/api/query-keys";
import { JobRow, RecoveryVerificationSummaryCard } from "./native-backup-jobs";
import { BackupPolicyForm } from "./native-backup-policy";
import { ErrorNotice, RowsSkeleton } from "./ui-feedback";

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
  const connection = useAtomValue(serverConnectionAtom);
  const wsConnected = connection.status === "connected";
  const jobs = useQuery({
    queryKey: queryKeys.jobs,
    queryFn: nativeBackups.jobs,
    refetchInterval: ({ state }) => {
      const active = state.data?.jobs.some(
        (job) => job.status === "queued" || job.status === "running",
      );
      return active ? 1500 : wsConnected ? false : 10_000;
    },
  });
  const hasActiveJob =
    jobs.data?.jobs.some((job) => job.status === "queued" || job.status === "running") ?? false;
  const policy = useQuery({
    queryKey: queryKeys.backupPolicy,
    queryFn: nativeBackups.policy,
    refetchOnWindowFocus: false,
    refetchInterval: hasActiveJob ? 5000 : wsConnected ? false : 30_000,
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
