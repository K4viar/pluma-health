import { useChartCommitGuard } from "./chart-commit-guard";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type CreatePatientDocumentInput,
  type PatientDocument,
  type AudioArchiveGovernanceInput,
  maxPatientDocumentBytes,
  patientDocumentFileFormats,
  createPatientDocumentInputSchema,
} from "@pluma/contracts/patient-document";
import { Schema } from "effect";
import { listPatients, type listPatientDocuments } from "../../lib/api";
import { useState } from "react";
import { FilePlus2 } from "lucide-react";
import {
  ActivityIcon,
  Button,
  Field,
  FileInput,
  Input,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { uploadPatientDocument, updateArchiveGovernance } from "../../lib/api";
import {
  commitHistoricalPdfImport,
  commitHistoricalPdfReassociation,
  previewHistoricalPdfImport,
  previewHistoricalPdfReassociation,
} from "../../lib/api/portability";
import type {
  HistoricalPdfImportPreviewOutput,
  HistoricalPdfReassociatePreviewOutput,
} from "@pluma/contracts/patient-import";
import { fileToBase64, formatFileSize } from "./helpers";
import { RecordList } from "./record-list";
import { SignedPdfActions } from "../signed-pdf-actions";
import { getActiveApiBaseUrl } from "../../lib/api/client";

const acceptedFileTypes = Object.entries(patientDocumentFileFormats)
  .flatMap(([mimeType, extensions]) => [mimeType].concat(extensions))
  .join(",");
const readDocumentType = Schema.decodeUnknownSync(
  createPatientDocumentInputSchema.fields.documentType,
);

function ArchiveGovernancePanel({
  document,
  canWrite,
  onSaved,
}: {
  document: PatientDocument;
  canWrite: boolean;
  onSaved: () => Promise<void>;
}) {
  const governance = document.archiveGovernance;
  const [mode, setMode] = useState<"indefinite" | "review">(
    governance?.retention.mode ?? "indefinite",
  );
  const [reviewDate, setReviewDate] = useState(
    governance?.retention.mode === "review" ? governance.retention.reviewDate : "",
  );
  const [reason, setReason] = useState("");
  const [editing, setEditing] = useState(false);
  const mutation = useMutation({
    mutationFn: (input: AudioArchiveGovernanceInput) => updateArchiveGovernance(document.id, input),
    onSuccess: async () => {
      setEditing(false);
      setReason("");
      await onSaved();
    },
  });
  if (!governance) return null;
  const due =
    governance.retention.mode === "review" &&
    governance.retention.reviewDate <= new Date().toISOString().slice(0, 10);
  const base = () => ({
    requestId: crypto.randomUUID(),
    expectedUpdatedAt: document.updatedAt,
    reason: reason.trim(),
  });
  const validReason = reason.trim().length >= 10;
  return (
    <div className="grid gap-2 rounded-md border border-clinical-border p-2 text-sm">
      <p>
        {governance.retention.mode === "indefinite"
          ? "Guarda indefinida"
          : `Revisar guarda em ${governance.retention.reviewDate}`}
      </p>
      <p className="text-xs text-clinical-muted">{governance.retention.justification}</p>
      {due && (
        <p className="text-clinical-danger-ink">
          Revisão da necessidade de guarda pendente. Nenhum áudio é apagado automaticamente.
        </p>
      )}
      {governance.legalHold && (
        <p className="font-medium">Preservação legal ativa — {governance.legalHold.reason}</p>
      )}
      {canWrite && (
        <>
          <Button variant="secondary" onClick={() => setEditing(!editing)}>
            {editing ? "Cancelar" : "Gerenciar guarda e preservação legal"}
          </Button>
          {editing && (
            <>
              <Field label="Política de guarda">
                <Select
                  value={mode}
                  onChange={(e) => setMode(e.target.value === "review" ? "review" : "indefinite")}
                >
                  <option value="indefinite">Indefinida</option>
                  <option value="review">Revisão em data específica</option>
                </Select>
              </Field>
              {mode === "review" && (
                <Field label="Data de revisão">
                  <Input
                    type="date"
                    lang="pt-BR"
                    value={reviewDate}
                    onChange={(e) => setReviewDate(e.target.value)}
                  />
                </Field>
              )}
              <Field label="Justificativa da alteração ou da preservação legal">
                <Textarea
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={
                    mutation.isPending ||
                    !validReason ||
                    (mode === "review" && reviewDate <= new Date().toISOString().slice(0, 10))
                  }
                  onClick={() =>
                    mutation.mutate({
                      ...base(),
                      action: "retention",
                      retention:
                        mode === "indefinite"
                          ? { mode: "indefinite", justification: reason.trim() }
                          : { mode: "review", reviewDate, justification: reason.trim() },
                    })
                  }
                >
                  Salvar guarda
                </Button>
                <Button
                  variant="secondary"
                  disabled={mutation.isPending || !validReason}
                  onClick={() =>
                    mutation.mutate({
                      ...base(),
                      action: governance.legalHold ? "release-hold" : "place-hold",
                    })
                  }
                >
                  {governance.legalHold ? "Encerrar preservação legal" : "Ativar preservação legal"}
                </Button>
              </div>
              <p className="text-xs text-clinical-muted">
                Alterações são registradas no histórico assinado. A revisão não autoriza eliminação
                automática de prontuário ou cópias históricas.
              </p>
              {mutation.error && (
                <p className="text-clinical-danger-ink">{mutation.error.message}</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function HistoricalPdfImportBox({
  patientId,
  consultationId,
  onSaved,
}: {
  patientId: string;
  consultationId: string | null;
  onSaved: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [originLabel, setOriginLabel] = useState("");
  const [externalReference, setExternalReference] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [contentBase64, setContentBase64] = useState("");
  const [preview, setPreview] = useState<HistoricalPdfImportPreviewOutput | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [fileError, setFileError] = useState("");
  const guard = useChartCommitGuard();

  const resetPreview = () => {
    setPreview(null);
    setConfirmed(false);
    previewMutation.reset();
    commitMutation.reset();
  };

  const previewMutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Selecione um arquivo PDF histórico.");
      const target = { patientId, consultationId };
      guard(target);
      const base64 = await fileToBase64(file);
      guard(target);
      setContentBase64(base64);
      return previewHistoricalPdfImport({
        patientId,
        consultationId,
        title: title.trim(),
        fileName: file.name,
        originLabel: originLabel.trim(),
        ...(externalReference.trim() ? { externalReference: externalReference.trim() } : {}),
        sizeBytes: file.size,
        contentBase64: base64,
      });
    },
    onSuccess: (data) => {
      setPreview(data);
      setConfirmed(false);
      setRequestId(crypto.randomUUID());
    },
  });

  const commitMutation = useMutation({
    mutationFn: async () => {
      if (!preview || !file || !contentBase64)
        throw new Error("Gere a pré-visualização antes de confirmar a importação.");
      const target = { patientId, consultationId };
      guard(target);
      return commitHistoricalPdfImport({
        requestId,
        expectedPreviewDigest: preview.previewDigest,
        expectedPatientHead: preview.patient.patientHead,
        confirmIdentityAndPendingVerification: true,
        patientId,
        consultationId,
        title: preview.title,
        fileName: preview.fileName,
        originLabel: preview.originLabel,
        ...(preview.externalReference ? { externalReference: preview.externalReference } : {}),
        sizeBytes: preview.sizeBytes,
        contentBase64,
      });
    },
    onSuccess: async () => {
      setOpen(false);
      setTitle("");
      setOriginLabel("");
      setExternalReference("");
      setFile(null);
      setContentBase64("");
      setPreview(null);
      setConfirmed(false);
      setRequestId(crypto.randomUUID());
      await onSaved();
    },
  });

  const busy = previewMutation.isPending || commitMutation.isPending;

  if (!open) {
    return (
      <div className="mt-3 border-t border-clinical-border pt-3">
        <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
          <FilePlus2 size={15} aria-hidden="true" />
          Importar PDF histórico externo
        </Button>
      </div>
    );
  }

  return (
    <div className="mt-3 grid gap-3 rounded-md border border-clinical-border bg-clinical-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-clinical-text">
          Importar PDF histórico externo (preservação byte a byte)
        </h4>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
          Fechar
        </Button>
      </div>
      <p className="text-xs text-clinical-muted">
        O arquivo é preservado sem alteração e fica explicitamente com{" "}
        <strong>verificação pendente</strong>. Aparência visual de assinatura não é tratada como
        assinatura validada nem como ato clínico emitido no sistema.
      </p>
      <Field label="Arquivo PDF histórico (máx. 10 MB)">
        <FileInput
          accept="application/pdf,.pdf"
          fileName={file?.name ?? null}
          onChange={(event) => {
            const picked = event.currentTarget.files?.[0] ?? null;
            resetPreview();
            setContentBase64("");
            if (picked && picked.size === 0) {
              setFileError("O arquivo PDF selecionado está vazio.");
              setFile(null);
              return;
            }
            if (picked && picked.size > maxPatientDocumentBytes) {
              setFileError(`Máximo de ${formatFileSize(maxPatientDocumentBytes)}.`);
              setFile(null);
              return;
            }
            setFileError("");
            setFile(picked);
            if (picked && !title) setTitle(picked.name.replace(/\.pdf$/iu, "").slice(0, 200));
          }}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Título do documento histórico">
          <Input
            value={title}
            maxLength={200}
            disabled={busy}
            onChange={(event) => {
              setTitle(event.target.value);
              resetPreview();
            }}
          />
        </Field>
        <Field label="Origem / procedência">
          <Input
            value={originLabel}
            maxLength={200}
            disabled={busy}
            placeholder="Ex.: Prontuário legado Clínica X"
            onChange={(event) => {
              setOriginLabel(event.target.value);
              resetPreview();
            }}
          />
        </Field>
      </div>
      <Field label="Referência externa (opcional)">
        <Input
          value={externalReference}
          maxLength={200}
          disabled={busy}
          placeholder="Número de prontuário anterior ou protocolo"
          onChange={(event) => {
            setExternalReference(event.target.value);
            resetPreview();
          }}
        />
      </Field>
      {fileError || previewMutation.error || commitMutation.error ? (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {fileError || previewMutation.error?.message || commitMutation.error?.message}
        </p>
      ) : null}
      {!preview ? (
        <Button
          type="button"
          disabled={busy || !file || title.trim().length < 2 || originLabel.trim().length < 2}
          onClick={() => previewMutation.mutate()}
        >
          {previewMutation.isPending ? "Validando PDF..." : "Pré-visualizar importação histórica"}
        </Button>
      ) : (
        <div className="grid gap-2 rounded-md border border-clinical-warning/40 bg-clinical-warning-surface p-3 text-xs text-clinical-text">
          <p className="font-semibold">
            Paciente confirmado: {preview.patient.fullName} · Nasc. {preview.patient.dateOfBirth} ·
            CPF {preview.patient.cpfMasked}
          </p>
          <p>
            Origem: <strong>{preview.originLabel}</strong> · SHA-256:{" "}
            <code className="break-all">{preview.sha256}</code>
          </p>
          <p>{preview.verificationNotice}</p>
          {preview.duplicateDocumentId ? (
            <p role="alert" className="font-medium text-clinical-danger-ink">
              Este PDF (mesmo SHA-256) já está preservado neste prontuário.
            </p>
          ) : (
            <>
              <label className="flex items-start gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                Confirmo o paciente, a procedência e que o arquivo ficará com verificação externa
                pendente.
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={!confirmed || busy}
                  onClick={() => commitMutation.mutate()}
                >
                  {commitMutation.isPending ? "Importando..." : "Confirmar importação histórica"}
                </Button>
                <Button type="button" variant="secondary" disabled={busy} onClick={resetPreview}>
                  Refazer prévia
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function HistoricalPdfReassociateBox({
  document,
  patientId,
  consultationId,
  onSaved,
}: {
  document: PatientDocument;
  patientId: string;
  consultationId: string | null;
  onSaved: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [targetPatientId, setTargetPatientId] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<HistoricalPdfReassociatePreviewOutput | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const guard = useChartCommitGuard();

  const patientsQuery = useQuery({
    queryKey: ["historical-pdf-reassociate-patients", search.trim()],
    queryFn: () => listPatients(search.trim()),
    enabled: open,
  });
  const candidates = (patientsQuery.data?.patients ?? []).filter((item) => item.id !== patientId);

  const resetPreview = () => {
    setPreview(null);
    setConfirmed(false);
    previewMutation.reset();
    commitMutation.reset();
  };

  const previewMutation = useMutation({
    mutationFn: async () => {
      guard({ patientId, consultationId });
      return previewHistoricalPdfReassociation(document.id, {
        targetPatientId,
        reason: reason.trim(),
      });
    },
    onSuccess: (data) => {
      setPreview(data);
      setConfirmed(false);
      setRequestId(crypto.randomUUID());
    },
  });

  const commitMutation = useMutation({
    mutationFn: async () => {
      if (!preview) throw new Error("Gere a pré-visualização antes de reassociar.");
      guard({ patientId, consultationId });
      return commitHistoricalPdfReassociation(document.id, {
        requestId,
        targetPatientId: preview.targetPatient.patientId,
        expectedDocumentHead: preview.documentHead,
        expectedSourcePatientHead: preview.sourcePatient.patientHead,
        expectedTargetPatientHead: preview.targetPatient.patientHead,
        expectedPreviewDigest: preview.previewDigest,
        reason: preview.reason,
        confirmIdentityChange: true,
      });
    },
    onSuccess: async () => {
      setOpen(false);
      setTargetPatientId("");
      setReason("");
      setPreview(null);
      setConfirmed(false);
      await onSaved();
    },
  });

  const busy = previewMutation.isPending || commitMutation.isPending;

  if (!open) {
    return (
      <div>
        <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
          Reassociar para outro prontuário
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-2 rounded border border-clinical-border bg-clinical-surface p-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">Reassociar PDF histórico</span>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
          Fechar
        </Button>
      </div>
      <Field label="Buscar paciente de destino">
        <Input
          value={search}
          disabled={busy}
          placeholder="Nome ou CPF"
          onChange={(event) => setSearch(event.target.value)}
        />
      </Field>
      <Field label="Paciente de destino">
        <Select
          value={targetPatientId}
          disabled={busy}
          onChange={(event) => {
            setTargetPatientId(event.target.value);
            resetPreview();
          }}
        >
          <option value="">Selecione o paciente de destino</option>
          {candidates.map((item) => (
            <option key={item.id} value={item.id}>
              {item.fullName} · Nasc. {item.dateOfBirth}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Motivo da reassociação">
        <Input
          value={reason}
          maxLength={500}
          disabled={busy}
          placeholder="Ex.: Importado no homônimo incorreto"
          onChange={(event) => {
            setReason(event.target.value);
            resetPreview();
          }}
        />
      </Field>
      {previewMutation.error || commitMutation.error ? (
        <p role="alert" className="text-clinical-danger-ink">
          {previewMutation.error?.message || commitMutation.error?.message}
        </p>
      ) : null}
      {!preview ? (
        <Button
          type="button"
          disabled={busy || !targetPatientId || reason.trim().length < 5}
          onClick={() => previewMutation.mutate()}
        >
          {previewMutation.isPending ? "Validando reassociação..." : "Pré-visualizar reassociação"}
        </Button>
      ) : (
        <div className="grid gap-2 rounded border border-clinical-warning/40 bg-clinical-warning-surface p-2">
          <p>
            Origem: <strong>{preview.sourcePatient.fullName}</strong> (Nasc.{" "}
            {preview.sourcePatient.dateOfBirth} · CPF {preview.sourcePatient.cpfMasked})
          </p>
          <p>
            Destino: <strong>{preview.targetPatient.fullName}</strong> (Nasc.{" "}
            {preview.targetPatient.dateOfBirth} · CPF {preview.targetPatient.cpfMasked})
          </p>
          {preview.duplicateInTargetDocumentId ? (
            <p role="alert" className="font-medium text-clinical-danger-ink">
              O prontuário de destino já possui este mesmo PDF histórico.
            </p>
          ) : (
            <>
              <label className="flex items-start gap-2 font-medium">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                Confirmo a transferência da linhagem e o bloqueio de download no prontuário atual.
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={!confirmed || busy}
                  onClick={() => commitMutation.mutate()}
                >
                  {commitMutation.isPending ? "Reassociando..." : "Confirmar reassociação"}
                </Button>
                <Button type="button" variant="secondary" disabled={busy} onClick={resetPreview}>
                  Refazer prévia
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function PatientDocumentsPanel({
  canWrite,
  patientId,
  consultationId = null,
  patientDocuments,
  onSaved,
}: {
  canWrite: boolean;
  patientId: string;
  consultationId?: string | null;
  patientDocuments: Awaited<ReturnType<typeof listPatientDocuments>>["patientDocuments"];
  onSaved: () => Promise<void>;
}) {
  const [form, setForm] = useState<{
    title: string;
    documentType: CreatePatientDocumentInput["documentType"];
    resultText: string;
    notes: string;
    file: File | null;
  }>({
    title: "",
    documentType: "exam_result",
    resultText: "",
    notes: "",
    file: null,
  });
  const fileError =
    form.file && form.file.size > maxPatientDocumentBytes
      ? `Máximo de ${formatFileSize(maxPatientDocumentBytes)}.`
      : "";
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const guard = useChartCommitGuard();
  const mutation = useMutation({
    mutationFn: async () => {
      if (!form.file) {
        throw new Error("Selecione um arquivo.");
      }

      const target = { patientId, consultationId };
      guard(target);
      const contentBase64 = await fileToBase64(form.file);
      guard(target);
      return uploadPatientDocument({
        requestId,
        patientId,
        consultationId,
        documentType: form.documentType,
        title: form.title,
        fileName: form.file.name,
        mimeType: form.file.type || "application/octet-stream",
        sizeBytes: form.file.size,
        contentBase64,
        resultText: form.resultText,
        notes: form.notes,
      });
    },
    onSuccess: async () => {
      setRequestId(crypto.randomUUID());
      setForm({
        title: "",
        documentType: "exam_result",
        resultText: "",
        notes: "",
        file: null,
      });
      await onSaved();
    },
  });

  return (
    <div className="rounded-md border border-clinical-border bg-clinical-surface-subtle p-3">
      <h3 className="mb-3 text-sm font-semibold text-clinical-text">Resultados e documentos</h3>
      {canWrite ? (
        <>
          <div className="grid gap-3">
            <Field label="Arquivo">
              <FileInput
                accept={acceptedFileTypes}
                fileName={form.file?.name ?? null}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0] ?? null;
                  setForm({
                    ...form,
                    file,
                    title: form.title || file?.name.replace(/\.[^.]+$/u, "") || "",
                  });
                }}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Título">
                <Input
                  value={form.title}
                  onChange={(event) => setForm({ ...form, title: event.target.value })}
                />
              </Field>
              <Field label="Tipo">
                <Select
                  value={form.documentType}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      documentType: readDocumentType(event.target.value),
                    })
                  }
                >
                  <option value="exam_result">Resultado</option>
                  <option value="report">Laudo</option>
                  <option value="image">Imagem</option>
                  <option value="pdf">PDF</option>
                  {consultationId && (
                    <option value="recording_consent">
                      Autorização assinada de gravação (PDF)
                    </option>
                  )}
                  <option value="other">Outro</option>
                </Select>
              </Field>
            </div>
            <Field label="Resultado/laudo">
              <Textarea
                value={form.resultText}
                onChange={(event) => setForm({ ...form, resultText: event.target.value })}
              />
            </Field>
            <Field label="Notas">
              <Textarea
                value={form.notes}
                onChange={(event) => setForm({ ...form, notes: event.target.value })}
              />
            </Field>
            {fileError || mutation.error ? (
              <p className="text-sm text-clinical-danger-ink">
                {fileError || mutation.error?.message}
              </p>
            ) : null}
            <Button
              disabled={!form.file || !form.title || Boolean(fileError) || mutation.isPending}
              onClick={() => mutation.mutate()}
            >
              {mutation.isPending ? (
                <ActivityIcon kind="upload" size={16} className="text-current" />
              ) : (
                <FilePlus2 size={16} />
              )}
              {mutation.isPending ? "Arquivando..." : "Arquivar documento"}
            </Button>
            {mutation.isSuccess ? (
              <p className="text-sm text-clinical-success-ink">Documento arquivado.</p>
            ) : null}
          </div>
          <HistoricalPdfImportBox
            patientId={patientId}
            consultationId={consultationId}
            onSaved={onSaved}
          />
        </>
      ) : (
        <p className="text-sm text-clinical-muted">Modo somente leitura.</p>
      )}
      <RecordList
        id={!consultationId ? "patient-documents-history" : undefined}
        title="Documentos arquivados"
        empty="Nenhum documento arquivado."
        items={patientDocuments.map((document) => ({
          id: document.id,
          title: document.title,
          subtitle: `${document.fileName} · ${formatFileSize(document.sizeBytes)}`,
          body: (
            <div className="grid gap-2">
              {document.resultText ? <p>{document.resultText}</p> : null}
              {document.notes ? <p>{document.notes}</p> : null}
              {document.signedPdf && (
                <p className="text-xs text-clinical-muted break-all">
                  ICP-Brasil ·{" "}
                  {document.signedPdf.provider === "serpro"
                    ? "SERPRO · assinatura destacada"
                    : document.signedPdf.provider === "windows"
                      ? "Certificado do Windows"
                      : document.signedPdf.provider === "a1"
                        ? "Certificado A1 local"
                        : document.signedPdf.provider === "pkcs11"
                          ? "Token A3 local"
                          : document.signedPdf.provider === "birdid"
                            ? "Bird ID"
                            : document.signedPdf.provider === "safeid"
                              ? "SafeID"
                              : document.signedPdf.provider === "externalPdf"
                                ? "PDF importado e verificado"
                                : document.signedPdf.provider === "externalProvider"
                                  ? "Provedor externo de receita"
                                  : "VIDaaS"}{" "}
                  · Validado em {new Date(document.signedPdf.verifiedAt).toLocaleString("pt-BR")}
                  <br />
                  SHA-256: {document.signedPdf.sha256}
                  <br />
                  Evidência: {document.signedPdf.evidenceDocumentId}
                </p>
              )}
              {document.audioArchive && (
                <p className="text-xs text-clinical-muted">
                  {document.audioArchive.format} ·{" "}
                  {Math.round(document.audioArchive.pcmBytes / 32000)} s · autorização{" "}
                  {document.audioArchive.consentDocumentId}
                </p>
              )}
              {document.archiveGovernance && (
                <ArchiveGovernancePanel
                  key={document.updatedAt}
                  document={document}
                  canWrite={canWrite}
                  onSaved={onSaved}
                />
              )}
              {document.historicalExternalPdf && (
                <div className="grid gap-1 rounded border border-clinical-warning/35 bg-clinical-warning-surface p-2 text-xs text-clinical-text">
                  <p className="font-semibold">
                    PDF histórico externo · Verificação pendente (não validado como assinatura
                    digital nem ato clínico)
                  </p>
                  <p>
                    Origem: {document.historicalExternalPdf.originLabel}
                    {document.historicalExternalPdf.externalReference
                      ? ` · Ref.: ${document.historicalExternalPdf.externalReference}`
                      : ""}
                  </p>
                  <p className="break-all font-mono text-[11px] text-clinical-muted">
                    SHA-256: {document.historicalExternalPdf.sha256}
                  </p>
                  {document.historicalExternalPdf.reassociatedFrom ? (
                    <p className="text-clinical-muted">
                      Reassociado de outro prontuário em{" "}
                      {new Date(
                        document.historicalExternalPdf.reassociatedFrom.reassociatedAt,
                      ).toLocaleString("pt-BR")}
                      : {document.historicalExternalPdf.reassociatedFrom.reason}
                    </p>
                  ) : null}
                  {document.historicalExternalPdf.supersededBy ? (
                    <p className="font-medium text-clinical-danger-ink">
                      Reassociado para outro prontuário em{" "}
                      {new Date(
                        document.historicalExternalPdf.supersededBy.reassociatedAt,
                      ).toLocaleString("pt-BR")}
                      ; download bloqueado neste prontuário.
                    </p>
                  ) : canWrite ? (
                    <HistoricalPdfReassociateBox
                      document={document}
                      patientId={patientId}
                      consultationId={consultationId}
                      onSaved={onSaved}
                    />
                  ) : null}
                </div>
              )}
              {document.signedPdf ? (
                <SignedPdfActions
                  documentId={document.id}
                  sha256={document.signedPdf.sha256}
                  patientId={document.patientId}
                  sourceHead={document.signedPdf.sourceHead}
                  historical={
                    document.signedPdf.sourceOrigin === "external_reviewed" ||
                    (document.signedPdf.sourceKind !== "consultation" &&
                      !document.signedPdf.issueReviewDigest)
                  }
                  detachedSignatureDocumentId={document.signedPdf.detachedSignatureDocumentId}
                  detachedSignature={document.signedPdf.detachedSignature}
                />
              ) : document.historicalExternalPdf?.supersededBy ? null : (
                <a
                  className="text-sm font-medium text-clinical-primary hover:underline"
                  href={
                    getActiveApiBaseUrl() +
                    "/api/patient-documents/" +
                    encodeURIComponent(document.id) +
                    "/file"
                  }
                  download={document.fileName}
                >
                  Baixar arquivo
                </a>
              )}
            </div>
          ),
        }))}
      />
    </div>
  );
}
