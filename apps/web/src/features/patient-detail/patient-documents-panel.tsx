import { useMutation } from "@tanstack/react-query";
import {
  type CreatePatientDocumentInput,
  maxPatientDocumentBytes,
  patientDocumentFileFormats,
  patientDocumentSchema,
} from "@medsuite/contracts/patient-document";
import { Schema } from "effect";
import type { listPatientDocuments } from "../../lib/api";
import { useState } from "react";
import { FilePlus2 } from "lucide-react";
import { Button, Field, Input, Select, Textarea } from "../../components/ui/primitives";
import { createPatientDocument } from "../../lib/api";
import { fileToBase64, formatFileSize } from "./helpers";
import { RecordList } from "./record-list";
import { getActiveApiBaseUrl } from "../../lib/api/client";

const acceptedFileTypes = Object.entries(patientDocumentFileFormats)
  .flatMap(([mimeType, extensions]) => [mimeType].concat(extensions))
  .join(",");
const readDocumentType = Schema.decodeUnknownSync(patientDocumentSchema.fields.documentType);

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
  const mutation = useMutation({
    mutationFn: async () => {
      if (!form.file) {
        throw new Error("Selecione um arquivo.");
      }

      return createPatientDocument({
        requestId,
        patientId,
        consultationId,
        documentType: form.documentType,
        title: form.title,
        fileName: form.file.name,
        mimeType: form.file.type || "application/octet-stream",
        sizeBytes: form.file.size,
        contentBase64: await fileToBase64(form.file),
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
              <Input
                type="file"
                accept={acceptedFileTypes}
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
              <FilePlus2 size={16} />
              Arquivar documento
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
            </div>
          ),
        }))}
      />
    </div>
  );
}
