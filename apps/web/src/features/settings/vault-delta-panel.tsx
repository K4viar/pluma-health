import { calendarDateSchema, isoDateTimeSchema, type JsonValue } from "@pluma/contracts/shared";
import type {
  DeltaApplyResult,
  DeltaConflictReview,
  DeltaPreflightResult,
} from "@pluma/contracts/vault-delta";
import { nativeRestoreUploadMaxBytes } from "@pluma/contracts/vault-jobs";
import { newId } from "@pluma/shared/ids";
import { formatDate, formatDateTime } from "@pluma/shared/patient-display";
import { ArcRings } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  GitCompareArrows,
  Laptop,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  Field,
  FileInput,
  Input,
  Panel,
  Textarea,
} from "../../components/ui/primitives";
import { nativeDeltas } from "../../lib/api/native-deltas";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";

const deltaStatusKey = ["nativeVault", "deltaStatus"] as const;
const isCalendarDate = Schema.is(calendarDateSchema);
const isIsoDateTime = Schema.is(isoDateTimeSchema);
const conflictFieldLabels = new Map([
  ["id", "Identificador"],
  ["name", "Nome"],
  ["fullName", "Nome completo"],
  ["documentId", "CPF"],
  ["dateOfBirth", "Data de nascimento"],
  ["phone", "Telefone"],
  ["email", "E-mail"],
  ["address", "Endereço"],
  ["title", "Título"],
  ["description", "Descrição"],
  ["notes", "Observações"],
  ["enabled", "Ativo"],
  ["createdAt", "Criado em"],
  ["updatedAt", "Atualizado em"],
  ["startAt", "Início"],
  ["endAt", "Fim"],
  ["revision", "Revisão"],
]);

function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

const conflictTitleFields = ["fullName", "name", "title", "label", "analyte"] as const;

/**
 * Human triage label for a conflict (E-07), derived only from fields the
 * review payload already carries. The contract has no record type, patient
 * name or device name, so anything not present stays unnamed instead of
 * being invented.
 */
function conflictRecordTitle(review: DeltaConflictReview): string | null {
  const values = [review.commonAncestor.value, ...review.alternatives.map((alt) => alt.value)];
  for (const value of values) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    for (const field of conflictTitleFields) {
      const candidate = value[field];
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
  }
  return null;
}

function formatConflictValue(value: JsonValue): string | null {
  if (value === null) return "Sem valor";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return null;
  const candidate: unknown = value;
  if (isCalendarDate(candidate)) return formatDate(value);
  if (isIsoDateTime(candidate)) return formatDateTime(value);
  return value.trim() ? value : "Em branco";
}

function ConflictJson({ value }: { value: JsonValue }) {
  return (
    <details className="min-w-0 rounded bg-clinical-surface-subtle p-2 text-clinical-text">
      <summary className="cursor-pointer font-medium">Ver dados em JSON</summary>
      <pre className="mt-1 whitespace-pre-wrap wrap-anywhere">{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}

function ConflictValue({ value }: { value: JsonValue }) {
  const formatted = formatConflictValue(value);
  if (formatted !== null) {
    return <p className="whitespace-pre-wrap wrap-anywhere">{formatted}</p>;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return <ConflictJson value={value} />;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return <p>Sem campos preenchidos</p>;

  return (
    <dl className="grid gap-2">
      {entries.map(([field, fieldValue]) => {
        const label =
          conflictFieldLabels.get(field) ??
          field
            .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
            .replace(/[_-]+/gu, " ")
            .replace(/^./u, (initial) => initial.toLocaleUpperCase("pt-BR"));
        const text = formatConflictValue(fieldValue);
        return (
          <div key={field} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
            <dt className="font-medium wrap-anywhere text-clinical-muted">{label}</dt>
            <dd className="min-w-0 whitespace-pre-wrap wrap-anywhere">
              {text === null ? <ConflictJson value={fieldValue} /> : text}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function VaultDeltaPanel() {
  const client = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const notifiedApplyJob = useRef<string | null>(null);

  const [fromSeq, setFromSeq] = useState("");
  const [throughSeq, setThroughSeq] = useState("");
  const [exportedReceipt, setExportedReceipt] = useState<{
    fileName: string;
    sha256: string;
  } | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadReceipt, setUploadReceipt] = useState<{
    uploadId: string;
    sizeBytes: number;
    sha256: string;
  } | null>(null);
  const [preflightJobId, setPreflightJobId] = useState<string | null>(null);
  const [applyJobId, setApplyJobId] = useState<string | null>(null);
  const [applyConfirmation, setApplyConfirmation] = useState("");

  const [activeConflictStreamId, setActiveConflictStreamId] = useState<string | null>(null);
  const [manualConflictStreamId, setManualConflictStreamId] = useState("");

  const statusQuery = useQuery({
    queryKey: deltaStatusKey,
    queryFn: nativeDeltas.status,
  });

  const preflightJobQuery = useQuery({
    queryKey: ["nativeVault", "deltaJob", preflightJobId],
    queryFn: () => nativeDeltas.job(preflightJobId!),
    enabled: Boolean(preflightJobId),
    refetchInterval: (query) => {
      const state = query.state.data?.job.status;
      return state === "queued" || state === "running" ? 1000 : false;
    },
  });

  const applyJobQuery = useQuery({
    queryKey: ["nativeVault", "deltaJob", applyJobId],
    queryFn: () => nativeDeltas.job(applyJobId!),
    enabled: Boolean(applyJobId),
    refetchInterval: (query) => {
      const state = query.state.data?.job.status;
      return state === "queued" || state === "running" ? 1000 : false;
    },
  });

  const preflightResult: DeltaPreflightResult | null =
    preflightJobQuery.data?.job.status === "succeeded" &&
    preflightJobQuery.data.job.result?.type === "delta-preflight"
      ? preflightJobQuery.data.job.result
      : null;

  const applyResult: DeltaApplyResult | null =
    applyJobQuery.data?.job.status === "succeeded" &&
    applyJobQuery.data.job.result?.type === "delta-apply"
      ? applyJobQuery.data.job.result
      : null;

  useEffect(() => {
    if (!applyResult || !applyJobId || notifiedApplyJob.current === applyJobId) return;
    notifiedApplyJob.current = applyJobId;
    void client.invalidateQueries({ queryKey: deltaStatusKey });
  }, [applyJobId, applyResult, client]);

  const exportMutation = useMutation({
    mutationFn: async () => {
      const from = fromSeq.trim() ? Number(fromSeq.trim()) : undefined;
      const through = throughSeq.trim() ? Number(throughSeq.trim()) : undefined;
      if (from !== undefined && (!Number.isInteger(from) || from < 1)) {
        throw new Error("Informe uma sequência inicial válida (>= 1).");
      }
      if (through !== undefined && (!Number.isInteger(through) || through < 1)) {
        throw new Error("Informe uma sequência final válida (>= 1).");
      }
      const exported = await nativeDeltas.exportFile({
        ...(from !== undefined ? { fromDeviceSeq: from } : {}),
        ...(through !== undefined ? { throughDeviceSeq: through } : {}),
      });
      const objectUrl = URL.createObjectURL(exported.blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = exported.fileName;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      return { fileName: exported.fileName, sha256: exported.sha256 };
    },
    onSuccess: (receipt) => {
      setExportedReceipt(receipt);
    },
  });

  const uploadAndPreflightMutation = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > nativeRestoreUploadMaxBytes) {
        throw new Error("O arquivo .plumadelta excede o limite de 64 MiB.");
      }
      const uploaded = await nativeDeltas.upload(file);
      const { jobId } = await nativeDeltas.preflight({
        uploadId: uploaded.uploadId,
        requestId: newId(),
      });
      return { uploaded, jobId };
    },
    onSuccess: ({ uploaded, jobId }) => {
      setUploadReceipt(uploaded);
      setPreflightJobId(jobId);
      setApplyJobId(null);
      setApplyConfirmation("");
    },
  });

  const applyMutation = useMutation({
    mutationFn: async (preview: DeltaPreflightResult) => {
      const { jobId } = await nativeDeltas.apply({
        preflightId: preview.preflightId,
        sourceSha256: preview.sourceSha256,
        requestId: newId(),
        confirmation: "APLICAR",
      });
      return jobId;
    },
    onSuccess: (jobId) => {
      setApplyJobId(jobId);
      setApplyConfirmation("");
    },
  });

  const discardMutation = useMutation({
    mutationFn: nativeDeltas.discard,
    onSuccess: () => {
      setSelectedFile(null);
      setUploadReceipt(null);
      setPreflightJobId(null);
      setApplyConfirmation("");
      if (fileInputRef.current) fileInputRef.current.value = "";
    },
  });

  const status = statusQuery.data;
  const conflictIds = Array.from(
    new Set([
      ...(status?.pendingConflictStreamIds ?? []),
      ...(applyResult?.pendingReviewStreamIds ?? []),
    ]),
  );

  const applying =
    applyMutation.isPending ||
    (applyJobId !== null &&
      (applyJobQuery.isPending ||
        applyJobQuery.data?.job.status === "queued" ||
        applyJobQuery.data?.job.status === "running"));

  const busy =
    exportMutation.isPending ||
    uploadAndPreflightMutation.isPending ||
    applying ||
    discardMutation.isPending;

  const failure =
    statusQuery.error ??
    exportMutation.error ??
    uploadAndPreflightMutation.error ??
    applyMutation.error ??
    discardMutation.error ??
    preflightJobQuery.error ??
    applyJobQuery.error;

  return (
    <div className="grid min-w-0 gap-6" data-testid="vault-delta-panel">
      <Panel className="min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Sincronização entre cofres (.plumadelta)</h2>
            <p className="mt-1 text-sm text-clinical-muted">
              Troque alterações assinadas e criptografadas entre dois computadores autorizados do
              mesmo cofre (por exemplo, consultório e casa), sem expor prontuários ou credenciais.
            </p>
          </div>
          {status && conflictIds.length > 0 ? (
            <Badge tone="amber">
              {conflictIds.length}{" "}
              {conflictIds.length === 1 ? "conflito pendente" : "conflitos pendentes"}
            </Badge>
          ) : null}
        </div>

        {!status && !statusQuery.isError ? (
          <div className="mt-4">
            <RowsSkeleton label="Verificando o estado da sincronização" rows={2} />
          </div>
        ) : null}
        {status ? (
          <div className="mt-4 grid gap-3 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-4 text-sm">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <div>
                <span className="text-xs text-clinical-muted">Cofre</span>
                <p className="font-mono text-xs">{shortId(status.vaultId)}</p>
              </div>
              <div>
                <span className="text-xs text-clinical-muted">Dispositivo local</span>
                <p className="font-mono text-xs">{shortId(status.deviceId)}</p>
              </div>
              <div>
                <span className="text-xs text-clinical-muted">Sequência local</span>
                <p className="font-semibold tabular-nums">1 até {status.latestDeviceSeq}</p>
              </div>
            </div>
            {status.devices.length > 0 ? (
              <div className="grid gap-1.5 border-t border-clinical-border pt-3">
                <span className="text-xs font-medium text-clinical-muted">
                  Dispositivos conhecidos neste cofre
                </span>
                <ul className="grid gap-1.5 sm:grid-cols-2">
                  {status.devices.map((device) => (
                    <li
                      key={device.deviceId}
                      className="flex items-center justify-between gap-2 rounded-md border border-clinical-border bg-clinical-surface px-3 py-2 text-xs"
                    >
                      <span className="flex items-center gap-1.5 font-mono">
                        <Laptop size={13} className="text-clinical-primary" />
                        {shortId(device.deviceId)}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {device.isLocal ? <Badge tone="blue">Este PC</Badge> : null}
                        <span className="tabular-nums text-clinical-muted">
                          seq. {device.latestSeq}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="mt-5 grid min-w-0 gap-4 border-t border-clinical-border pt-4">
          <h3 className="text-sm font-semibold">1. Exportar alterações deste computador</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Sequência inicial (opcional)">
              <Input
                type="number"
                min={1}
                placeholder="1"
                value={fromSeq}
                onChange={(event) => setFromSeq(event.target.value)}
              />
            </Field>
            <Field label="Sequência final (opcional)">
              <Input
                type="number"
                min={1}
                placeholder={status ? String(status.latestDeviceSeq || 1) : "Última"}
                value={throughSeq}
                onChange={(event) => setThroughSeq(event.target.value)}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={busy || !status || status.latestDeviceSeq === 0}
              onClick={() => exportMutation.mutate()}
              data-testid="delta-export-button"
            >
              {exportMutation.isPending ? (
                <ArcRings animation="transfer" size={16} decorative />
              ) : (
                <ArrowDownToLine size={16} />
              )}
              {exportMutation.isPending ? "Exportando delta..." : "Exportar delta (.plumadelta)"}
            </Button>
          </div>
          {exportedReceipt ? (
            <output
              data-testid="delta-export-receipt"
              className="block min-w-0 break-all rounded-md border border-clinical-success/35 bg-clinical-success-surface p-3 text-xs text-clinical-text"
            >
              <strong>Delta exportado:</strong> {exportedReceipt.fileName}
              {exportedReceipt.sha256 ? (
                <details className="mt-1">
                  <summary className="cursor-pointer text-clinical-muted">
                    Detalhes da exportação
                  </summary>
                  <span className="mt-1 block break-all font-mono text-clinical-muted">
                    SHA-256: {exportedReceipt.sha256}
                  </span>
                </details>
              ) : null}
            </output>
          ) : null}
        </div>

        <div className="mt-5 grid min-w-0 gap-4 border-t border-clinical-border pt-4">
          <h3 className="text-sm font-semibold">2. Importar delta de outro computador</h3>
          <Field label="Arquivo assinado (.plumadelta, até 64 MiB)">
            <FileInput
              ref={fileInputRef}
              accept=".plumadelta"
              disabled={busy}
              data-testid="delta-file-input"
              fileName={selectedFile?.name ?? null}
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null;
                setSelectedFile(file);
                setUploadReceipt(null);
                setPreflightJobId(null);
                setApplyJobId(null);
                setApplyConfirmation("");
              }}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={!selectedFile || busy}
              onClick={() => {
                if (selectedFile) uploadAndPreflightMutation.mutate(selectedFile);
              }}
              data-testid="delta-preflight-button"
            >
              {uploadAndPreflightMutation.isPending ? (
                <ArcRings
                  animation="transfer"
                  size={16}
                  decorative
                  className="text-clinical-primary"
                />
              ) : (
                <ArrowUpFromLine size={16} />
              )}
              {uploadAndPreflightMutation.isPending
                ? "Enviando e validando..."
                : "Enviar e validar prévia"}
            </Button>
            {uploadReceipt || preflightJobId ? (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => discardMutation.mutate()}
              >
                Descartar prévia
              </Button>
            ) : null}
          </div>

          {preflightJobQuery.data?.job.status === "queued" ||
          preflightJobQuery.data?.job.status === "running" ? (
            <output className="flex items-center gap-2.5 text-sm text-clinical-muted">
              <ArcRings
                animation="assemble"
                size={20}
                decorative
                className="text-clinical-primary"
              />
              <span>Validando assinatura e integridade do arquivo de sincronização...</span>
            </output>
          ) : null}

          {preflightJobQuery.data?.job.status === "failed" ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              {preflightJobQuery.data.job.error ??
                "Não foi possível validar o arquivo .plumadelta. Nenhum registro foi alterado."}
            </p>
          ) : null}

          {preflightResult ? (
            <div
              data-testid="delta-preflight-preview"
              className="grid min-w-0 gap-3 rounded-lg border border-clinical-warning/35 bg-clinical-warning-surface p-4 text-sm text-clinical-warning-ink"
            >
              <div className="flex items-center gap-2 font-semibold">
                <ShieldCheck size={16} />
                <span>Prévia autenticada pronta para aplicação</span>
              </div>
              <dl className="grid gap-1 text-xs sm:grid-cols-2">
                <div>
                  <dt>Dispositivo de origem</dt>
                  <dd className="font-mono">{shortId(preflightResult.sourceDeviceId)}</dd>
                </div>
                <div>
                  <dt>Faixa de sequências</dt>
                  <dd className="tabular-nums">
                    {preflightResult.fromDeviceSeq} até {preflightResult.throughDeviceSeq}
                  </dd>
                </div>
                <div>
                  <dt>Novos registros limpos</dt>
                  <dd className="font-semibold tabular-nums">{preflightResult.cleanNew}</dd>
                </div>
                <div>
                  <dt>Conflitos para revisão</dt>
                  <dd className="font-semibold tabular-nums">{preflightResult.conflictingNew}</dd>
                </div>
                <div>
                  <dt>Duplicados ignorados</dt>
                  <dd className="tabular-nums">{preflightResult.duplicates}</dd>
                </div>
                <div>
                  <dt>Prévia válida até</dt>
                  <dd>{new Date(preflightResult.expiresAt).toLocaleTimeString("pt-BR")}</dd>
                </div>
              </dl>
              <p className="break-all font-mono text-xs">SHA-256: {preflightResult.sourceSha256}</p>
              <Field label="Digite APLICAR para confirmar a sincronização">
                <Input
                  value={applyConfirmation}
                  placeholder="APLICAR"
                  data-testid="delta-apply-confirmation"
                  onChange={(event) => setApplyConfirmation(event.target.value)}
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={applyConfirmation !== "APLICAR" || busy}
                  onClick={() => applyMutation.mutate(preflightResult)}
                  data-testid="delta-apply-button"
                >
                  {applying ? <ArcRings animation="work" size={16} decorative /> : null}
                  {applying ? "Aplicando..." : "Aplicar delta no cofre"}
                </Button>
              </div>
            </div>
          ) : null}

          {applyJobQuery.data?.job.status === "failed" ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              {applyJobQuery.data.job.error ?? "Não foi possível aplicar o delta."}
            </p>
          ) : null}

          {applyResult ? (
            <output
              data-testid="delta-apply-receipt"
              className="block rounded-lg border border-clinical-success/40 bg-clinical-success-surface p-4 text-sm text-clinical-text"
            >
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 size={16} className="text-clinical-success-ink" />
                <span>
                  Sincronização aplicada: {applyResult.imported} fato(s) importado(s),{" "}
                  {applyResult.cleanNew} limpo(s), {applyResult.conflictingNew} em conflito.
                </span>
              </div>
              {applyResult.safetyFileName ? (
                <p className="mt-1 break-all text-xs text-clinical-muted">
                  Cópia de segurança gerada antes da aplicação: {applyResult.safetyFileName}
                </p>
              ) : null}
            </output>
          ) : null}
        </div>

        <ErrorNotice
          error={failure}
          message="Não foi possível concluir a sincronização entre cofres. Nenhum registro foi alterado por esta tentativa."
          onRetry={statusQuery.error ? () => void statusQuery.refetch() : undefined}
          className="mt-4"
        />
      </Panel>

      <Panel className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitCompareArrows size={18} className="text-clinical-primary" />
            <h3 className="text-base font-semibold">3. Conflitos de sincronização para revisão</h3>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => void statusQuery.refetch()}
          >
            Atualizar lista
          </Button>
        </div>
        <p className="mt-1 text-sm text-clinical-muted">
          Quando o mesmo registro é editado nos dois computadores antes da sincronização, escolha
          aqui qual versão deve prevalecer com justificativa auditável.
        </p>

        {conflictIds.length === 0 && !status && !statusQuery.isError ? (
          <div className="mt-3">
            <RowsSkeleton label="Verificando conflitos de sincronização" rows={2} />
          </div>
        ) : conflictIds.length === 0 && !status && statusQuery.isError ? (
          <div className="mt-3 grid justify-items-start gap-2">
            <p role="alert" className="text-sm text-clinical-danger-ink">
              Não foi possível verificar os conflitos de sincronização.
            </p>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={statusQuery.isFetching}
              onClick={() => void statusQuery.refetch()}
            >
              Tentar novamente
            </Button>
          </div>
        ) : conflictIds.length > 0 ? (
          <ul className="mt-4 grid gap-2" data-testid="delta-conflicts-list">
            {conflictIds.map((streamId, conflictIndex) => (
              <ConflictListItem
                key={streamId}
                streamId={streamId}
                index={conflictIndex}
                onReview={() => setActiveConflictStreamId(streamId)}
              />
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-clinical-muted">
            Nenhum conflito pendente de revisão neste cofre.
          </p>
        )}

        <details className="mt-4 border-t border-clinical-border pt-3">
          <summary className="cursor-pointer text-sm font-medium text-clinical-muted">
            Abrir revisão por identificador (avançado)
          </summary>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div className="min-w-60 flex-1">
              <Field label="Abrir revisão por ID de fluxo (UUID, opcional)">
                <Input
                  value={manualConflictStreamId}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  onChange={(event) => setManualConflictStreamId(event.target.value)}
                />
              </Field>
            </div>
            <Button
              type="button"
              variant="secondary"
              disabled={!manualConflictStreamId.trim()}
              onClick={() => setActiveConflictStreamId(manualConflictStreamId.trim())}
            >
              Abrir revisão
            </Button>
          </div>
        </details>

        {activeConflictStreamId ? (
          <ConflictResolverCard
            key={activeConflictStreamId}
            streamId={activeConflictStreamId}
            onClose={() => setActiveConflictStreamId(null)}
            onResolved={async () => {
              setActiveConflictStreamId(null);
              await client.invalidateQueries({ queryKey: deltaStatusKey });
            }}
          />
        ) : null}
      </Panel>
    </div>
  );
}

function ConflictListItem({
  streamId,
  index,
  onReview,
}: {
  streamId: string;
  index: number;
  onReview: () => void;
}) {
  // Same query key as the resolver: triage reuses the review the resolver
  // will open, instead of deciding from a bare identifier.
  const reviewQuery = useQuery({
    queryKey: ["nativeVault", "deltaConflict", streamId],
    queryFn: () => nativeDeltas.reviewConflict(streamId),
  });
  const title = reviewQuery.data ? conflictRecordTitle(reviewQuery.data) : null;
  const latest = reviewQuery.data?.alternatives
    .map((alt) => alt.recordedAt)
    .toSorted()
    .at(-1);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-sm text-clinical-warning-ink">
      <div className="flex items-center gap-2">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>
          Conflito de sincronização {index + 1}
          {title ? (
            <>
              {" — "}
              <strong>{title}</strong>
            </>
          ) : reviewQuery.isPending ? (
            <span className="text-clinical-muted"> — identificando o registro…</span>
          ) : null}
          {latest ? (
            <span className="block text-xs tabular-nums">
              Versão mais recente em {new Date(latest).toLocaleString("pt-BR")} ·{" "}
              {reviewQuery.data?.alternatives.length} versões divergentes
            </span>
          ) : null}
        </span>
      </div>
      <Button type="button" size="sm" variant="secondary" onClick={onReview}>
        Revisar conflito{title ? ` de ${title}` : ""}
      </Button>
    </li>
  );
}

function ConflictResolverCard({
  streamId,
  onClose,
  onResolved,
}: {
  streamId: string;
  onClose: () => void;
  onResolved: () => Promise<void>;
}) {
  const [selectedHead, setSelectedHead] = useState("");
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState("");

  const reviewQuery = useQuery({
    queryKey: ["nativeVault", "deltaConflict", streamId],
    queryFn: () => nativeDeltas.reviewConflict(streamId),
  });

  const resolveMutation = useMutation({
    mutationFn: (review: DeltaConflictReview) =>
      nativeDeltas.resolveConflict(streamId, {
        requestId: newId(),
        selectedHead,
        reviewedHeads: review.alternatives.map((alt) => alt.revision.head),
        reason: reason.trim(),
        confirmation: "RESOLVER",
      }),
    onSuccess: onResolved,
  });

  const review = reviewQuery.data;

  return (
    <div
      data-testid="delta-conflict-resolver"
      className="mt-4 grid min-w-0 gap-4 rounded-xl border border-clinical-border bg-clinical-surface-subtle p-4 text-clinical-text"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-semibold text-clinical-text">
            Revisão de conflito
            {review && conflictRecordTitle(review) ? ` — ${conflictRecordTitle(review)}` : ""}
          </h4>
          <details className="text-xs text-clinical-muted">
            <summary className="cursor-pointer">Detalhes técnicos</summary>
            <p className="font-mono">{streamId}</p>
          </details>
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Fechar
        </Button>
      </div>

      {reviewQuery.isPending ? (
        <RowsSkeleton label="Carregando versões em conflito" rows={2} />
      ) : null}

      <ErrorNotice
        error={reviewQuery.error}
        message="Não foi possível concluir a operação de sincronização."
      />

      {review ? (
        <>
          <div className="rounded-lg border border-clinical-border bg-clinical-surface p-3 text-xs">
            <p className="font-semibold text-clinical-text">
              Versão base (ancestral comum · v{review.commonAncestor.revision.version})
            </p>
            <p className="text-clinical-muted">
              Gravado em {new Date(review.commonAncestor.recordedAt).toLocaleString("pt-BR")} ·
              autor (identificador curto) {shortId(review.commonAncestor.actorId)}
            </p>
            <div className="mt-2">
              <ConflictValue value={review.commonAncestor.value} />
            </div>
          </div>

          <fieldset className="grid min-w-0 gap-3 md:grid-cols-2">
            <legend className="mb-1 text-sm font-semibold text-clinical-text">
              Escolha a versão que deve permanecer ativa
            </legend>
            {review.alternatives.map((alternative, index) => {
              const head = alternative.revision.head;
              const checked = selectedHead === head;
              return (
                <div
                  key={head}
                  className={`grid min-w-0 content-start gap-2 rounded-lg border p-3 text-xs transition-colors ${
                    checked
                      ? "border-clinical-primary bg-clinical-primary/5"
                      : "border-clinical-border bg-clinical-surface"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex flex-1 cursor-pointer items-center gap-2 font-semibold text-clinical-text">
                      <input
                        type="radio"
                        name={`conflict-${streamId}`}
                        checked={checked}
                        onChange={() => setSelectedHead(head)}
                      />
                      Alternativa {index + 1} (v{alternative.revision.version})
                    </label>
                    {alternative.deleted ? <Badge tone="red">Excluído</Badge> : null}
                  </div>
                  <span className="text-clinical-muted">
                    {new Date(alternative.recordedAt).toLocaleString("pt-BR")} · autor
                    (identificador curto) {shortId(alternative.actorId)}
                  </span>
                  <ConflictValue value={alternative.value} />
                </div>
              );
            })}
          </fieldset>

          <Field label="Motivo da resolução (mínimo 3 caracteres)">
            <Textarea
              value={reason}
              maxLength={500}
              placeholder="Ex.: Mantida a revisão mais completa preenchida no consultório."
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>

          <Field label="Digite RESOLVER para confirmar">
            <Input
              value={confirmation}
              placeholder="RESOLVER"
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </Field>

          <ErrorNotice
            error={resolveMutation.error}
            message="Não foi possível concluir a operação de sincronização."
          />

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={
                !selectedHead ||
                reason.trim().length < 3 ||
                confirmation !== "RESOLVER" ||
                resolveMutation.isPending
              }
              onClick={() => resolveMutation.mutate(review)}
            >
              {resolveMutation.isPending ? "Resolvendo..." : "Confirmar resolução"}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
