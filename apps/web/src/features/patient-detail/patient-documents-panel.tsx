import { useChartCommitGuard } from "./chart-commit-guard";
import { useMutation } from "@tanstack/react-query";
import {
  type CreatePatientDocumentInput,
  type PatientDocument,
  type AudioArchiveGovernanceInput,
  maxPatientDocumentBytes,
  patientDocumentFileFormats,
  createPatientDocumentInputSchema,
} from "@pluma/contracts/patient-document";
import { Schema } from "effect";
import type { listPatientDocuments } from "../../lib/api";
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
              ) : (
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
