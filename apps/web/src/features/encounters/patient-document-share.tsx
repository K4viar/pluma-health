import { activeSignedDocument } from "@medsuite/client-runtime/operations";
import { useQuery } from "@tanstack/react-query";
import { listPatientDocuments, queryKeys } from "../../lib/api";
import { SignedPdfActions } from "../signed-pdf-actions";
import type { MedicalCertificate } from "@medsuite/contracts/certificate";
import type { EncounterDocument } from "@medsuite/contracts/clinical/encounter-documents";
import type { ExamRequest } from "@medsuite/contracts/exam-request";
import type { Prescription } from "@medsuite/contracts/prescription";
import type { AppSettings } from "@medsuite/contracts/settings";
import { richTextToPlainText } from "@medsuite/shared/rich-text";
import { Check, CheckCircle2, Copy, Download, Printer, Share2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Badge, Button } from "../../components/ui/primitives";
import { useDialogFocus } from "../../components/use-dialog-focus";
import { formatCpf, formatDate, formatDateTime } from "../patient-detail/helpers";
import type { Patient } from "../patient-detail/types";
import { copyText } from "../settings/copy-text";

export interface ShareableSignedDocument {
  readonly id: string;
  readonly patientId: string;
  readonly updatedAt: string;
  readonly kind: "prescription" | "examRequest" | "certificate" | "document" | "consultation";
  readonly title: string;
  readonly signedAt: string;
  readonly signatureLabel: string;
  readonly plainText: string;
  readonly printPath?: string;
}

function formatPrescriptionShareText(
  prescription: Prescription,
  patient: Patient,
  settings?: AppSettings,
): string {
  const header = [
    settings?.clinicName,
    settings?.physicianName
      ? `${settings.physicianName}${settings.crmUf ? ` · ${settings.crmUf}` : ""}`
      : "",
    settings?.clinicAddress,
    settings?.clinicPhone,
  ]
    .filter(Boolean)
    .join(" · ");
  const meds = prescription.medications.map(
    (med, index) =>
      `${index + 1}. ${med.medicationName}\n   Dose: ${med.dosage} | Via: ${med.route} | Frequência: ${med.frequency} | Duração: ${med.duration} | Qtd: ${med.quantity}${med.instructions ? `\n   Orientações: ${med.instructions}` : ""}`,
  );
  return [
    header,
    "RECEITA MÉDICA",
    `Paciente: ${patient.fullName} | Nascimento: ${formatDate(patient.dateOfBirth)} | CPF: ${formatCpf(patient.documentId)}`,
    `Emitida em: ${formatDateTime(prescription.createdAt)}`,
    meds.join("\n\n"),
    prescription.notes ? `Observações: ${prescription.notes}` : "",
    `Registro de emissão (sem assinatura ICP-Brasil): ${prescription.signatureDigital}`,
    settings?.documentFooter ?? "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function formatExamRequestShareText(
  examRequest: ExamRequest,
  patient: Patient,
  settings?: AppSettings,
): string {
  const header = [
    settings?.clinicName,
    settings?.physicianName
      ? `${settings.physicianName}${settings.crmUf ? ` · ${settings.crmUf}` : ""}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return [
    header,
    "SOLICITAÇÃO DE EXAMES",
    `Paciente: ${patient.fullName} | Nascimento: ${formatDate(patient.dateOfBirth)} | CPF: ${formatCpf(patient.documentId)}`,
    `Emitida em: ${formatDateTime(examRequest.createdAt)}`,
    examRequest.requestedExams.map((exam, index) => `${index + 1}. ${exam}`).join("\n"),
    `Indicação clínica: ${examRequest.clinicalIndication}`,
    examRequest.notes ? `Observações: ${examRequest.notes}` : "",
    `Registro de emissão (sem assinatura ICP-Brasil): ${examRequest.signatureDigital}`,
    settings?.documentFooter ?? "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function formatCertificateShareText(
  certificate: MedicalCertificate,
  patient: Patient,
  settings?: AppSettings,
): string {
  const header = [
    settings?.clinicName,
    settings?.physicianName
      ? `${settings.physicianName}${settings.crmUf ? ` · ${settings.crmUf}` : ""}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return [
    header,
    "ATESTADO MÉDICO",
    `Paciente: ${patient.fullName} | Nascimento: ${formatDate(patient.dateOfBirth)} | CPF: ${formatCpf(patient.documentId)}`,
    `Emitido em: ${formatDateTime(certificate.createdAt)}`,
    certificate.body,
    certificate.startDate ? `Início: ${formatDate(certificate.startDate)}` : "",
    certificate.durationDays !== null ? `Duração: ${certificate.durationDays} dia(s)` : "",
    `Registro de emissão (sem assinatura ICP-Brasil): ${certificate.signatureDigital}`,
    settings?.documentFooter ?? "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildSignedEncounterDocuments(input: {
  patient: Patient;
  prescriptions: readonly Prescription[];
  examRequests: readonly ExamRequest[];
  certificates: readonly MedicalCertificate[];
  documents?: readonly EncounterDocument[];
  settings?: AppSettings;
}): ShareableSignedDocument[] {
  const items: ShareableSignedDocument[] = [];
  for (const [index, prescription] of input.prescriptions.entries()) {
    if (!prescription.signatureDigital.trim()) continue;
    items.push({
      id: prescription.id,
      patientId: input.patient.id,
      updatedAt: prescription.updatedAt,
      kind: "prescription",
      title: `Receita ${index + 1}`,
      signedAt: prescription.createdAt,
      signatureLabel: prescription.signatureDigital,
      plainText: formatPrescriptionShareText(prescription, input.patient, input.settings),
      printPath: `/print/prescriptions/${prescription.id}`,
    });
  }
  for (const [index, examRequest] of input.examRequests.entries()) {
    if (!examRequest.signatureDigital.trim()) continue;
    items.push({
      id: examRequest.id,
      patientId: input.patient.id,
      updatedAt: examRequest.updatedAt,
      kind: "examRequest",
      title: `Solicitação de exames ${index + 1}`,
      signedAt: examRequest.createdAt,
      signatureLabel: examRequest.signatureDigital,
      plainText: formatExamRequestShareText(examRequest, input.patient, input.settings),
      printPath: `/print/exam-requests/${examRequest.id}`,
    });
  }
  for (const [index, certificate] of input.certificates.entries()) {
    if (!certificate.signatureDigital.trim()) continue;
    items.push({
      id: certificate.id,
      patientId: input.patient.id,
      updatedAt: certificate.updatedAt,
      kind: "certificate",
      title: `Atestado ${index + 1}`,
      signedAt: certificate.createdAt,
      signatureLabel: certificate.signatureDigital,
      plainText: formatCertificateShareText(certificate, input.patient, input.settings),
      printPath: `/print/certificates/${certificate.id}`,
    });
  }
  for (const doc of input.documents ?? []) {
    const text = richTextToPlainText(doc.contentJson).trim();
    if (!text) continue;
    items.push({
      id: doc.id,
      patientId: input.patient.id,
      updatedAt: doc.updatedAt,
      kind: "document",
      title: doc.title,
      signedAt: doc.updatedAt,
      signatureLabel: "Documento salvo no atendimento",
      plainText: `${doc.title}\nPaciente: ${input.patient.fullName}\n\n${text}`,
    });
  }
  return items;
}

function archiveFor(
  doc: ShareableSignedDocument,
  archives: Awaited<ReturnType<typeof listPatientDocuments>>["patientDocuments"],
) {
  return activeSignedDocument(
    archives,
    doc.patientId,
    doc.kind === "certificate"
      ? "medicalCertificate"
      : doc.kind === "document"
        ? "encounterDocument"
        : doc.kind,
    doc.id,
    doc.updatedAt,
  );
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildPrintableHtmlBundle(
  patientName: string,
  documents: readonly ShareableSignedDocument[],
): string {
  const sections = documents
    .map(
      (doc) =>
        `<article style="border:1px solid #cbd5e1;border-radius:10px;padding:20px;margin-bottom:20px;page-break-after:always;">
  <h2 style="margin:0 0 8px 0;font-size:18px;color:#0f172a;">${escapeHtml(doc.title)}</h2>
  <p style="margin:0 0 14px 0;font-size:12px;color:#475569;">Cópia sem assinatura ICP-Brasil · ${escapeHtml(formatDateTime(doc.signedAt))}</p>
  <pre style="margin:0;white-space:pre-wrap;font-family:system-ui,-apple-system,sans-serif;font-size:14px;line-height:1.55;color:#0f172a;">${escapeHtml(doc.plainText)}</pre>
</article>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Cópias de documentos clínicos - ${escapeHtml(patientName)}</title>
</head>
<body style="max-width:780px;margin:24px auto;padding:0 16px;font-family:system-ui,-apple-system,sans-serif;background:#ffffff;color:#0f172a;">
${sections}
</body>
</html>`;
}

async function invokeSystemShare(
  patientName: string,
  documents: readonly ShareableSignedDocument[],
  combinedText: string,
): Promise<{ status: "shared" | "cancelled" | "error"; message?: string }> {
  try {
    const html = buildPrintableHtmlBundle(patientName, documents);
    const safeSlug =
      patientName
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/gu, "")
        .replace(/[^a-z0-9]+/gu, "-")
        .replace(/^-|-$/gu, "") || "paciente";
    const file = new File([html], `documentos-${safeSlug}.html`, { type: "text/html" });
    const title = `Documentos clínicos · ${patientName}`;
    if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
      await navigator.share({ title, text: combinedText, files: [file] });
    } else {
      await navigator.share({ title, text: combinedText });
    }
    return { status: "shared" };
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") {
      return { status: "cancelled" };
    }
    return {
      status: "error",
      message:
        cause instanceof Error
          ? cause.message
          : "Não foi possível abrir o compartilhamento do sistema.",
    };
  }
}

export function ShareSignedDocumentsDialog({
  patientName,
  documents,
  onClose,
  onPrint,
}: {
  patientName: string;
  documents: readonly ShareableSignedDocument[];
  onClose: () => void;
  onPrint?: (() => void) | undefined;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [selectedIds, setSelectedIds] = useState(() => new Set(documents.map((doc) => doc.id)));
  const [confirmed, setConfirmed] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  useDialogFocus(dialogRef, onClose, true);

  const patientId = documents[0]?.patientId ?? "";
  const archives = useQuery({
    queryKey: queryKeys.patientDocuments(patientId),
    queryFn: () => listPatientDocuments(patientId),
    enabled: Boolean(patientId),
    refetchOnMount: "always",
  });
  const verified = archives.isSuccess && !archives.isFetching;
  const archived = archives.data?.patientDocuments ?? [];
  const unsigned = documents.filter(
    (doc) => doc.kind !== "consultation" && !archiveFor(doc, archived),
  );
  const chosen = verified ? unsigned.filter((doc) => selectedIds.has(doc.id)) : [];
  async function confirmUnsigned() {
    const fresh = await listPatientDocuments(patientId);
    if (chosen.some((doc) => archiveFor(doc, fresh.patientDocuments))) {
      await archives.refetch();
      throw new Error("Há um PDF assinado. Utilize o arquivo original.");
    }
  }
  const combinedText = chosen
    .map((doc) => doc.plainText)
    .join("\n\n==============================\n\n");
  const canShare = confirmed && chosen.length > 0;
  const nativeShareSupported = typeof navigator.share === "function";

  async function handleNativeShare() {
    setError("");
    setFeedback("");
    try {
      await confirmUnsigned();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Não foi possível verificar as assinaturas.",
      );
      return;
    }
    const result = await invokeSystemShare(patientName, chosen, combinedText);
    if (result.status === "shared") setFeedback("Compartilhamento aberto com sucesso.");
    else if (result.status === "error" && result.message) setError(result.message);
  }

  async function handleDownload() {
    setError("");
    try {
      await confirmUnsigned();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Não foi possível verificar as assinaturas.",
      );
      return;
    }
    const html = buildPrintableHtmlBundle(patientName, chosen);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `documentos-sem-assinatura-${chosen.length}.html`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setFeedback("Arquivo pronto para envio baixado no dispositivo.");
  }

  async function handleCopy() {
    setError("");
    try {
      await confirmUnsigned();
      await copyText(combinedText);
      setCopied(true);
      setFeedback("Texto dos documentos copiado para a área de transferência.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível copiar o texto.");
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-modal="true"
      data-testid="share-signed-documents-dialog"
      className="m-auto max-h-[90dvh] w-[min(94vw,38rem)] overflow-y-auto rounded-xl border border-clinical-border bg-clinical-surface p-5 text-clinical-text shadow-xl backdrop:bg-black/55"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2
            id={titleId}
            tabIndex={-1}
            data-dialog-initial-focus
            className="text-lg font-semibold"
          >
            Compartilhar documentos com o paciente
          </h2>
          <p className="mt-1 text-sm text-clinical-muted">
            Paciente: <strong>{patientName}</strong>
          </p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Fechar
        </Button>
      </div>

      <fieldset className="mt-4 grid gap-2">
        <legend className="mb-1 text-sm font-semibold">Selecione os documentos</legend>
        {!verified && (
          <p role="alert">Confira a disponibilidade dos PDFs assinados antes de compartilhar.</p>
        )}
        {verified &&
          documents.map((doc) => {
            const archive = archiveFor(doc, archived);
            return archive?.signedPdf ? (
              <div key={doc.id} className="grid gap-2 rounded border border-clinical-border p-3">
                <strong>{doc.title}</strong>
                <SignedPdfActions
                  documentId={archive.id}
                  sha256={archive.signedPdf.sha256}
                  detachedSignatureDocumentId={archive.signedPdf.detachedSignatureDocumentId}
                />
              </div>
            ) : null;
          })}
        {verified &&
          unsigned.map((doc) => (
            <label
              key={doc.id}
              className="flex items-start justify-between gap-3 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3 text-sm"
            >
              <span className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  className="mt-1 size-4"
                  checked={selectedIds.has(doc.id)}
                  onChange={(event) => {
                    const next = new Set(selectedIds);
                    if (event.target.checked) next.add(doc.id);
                    else next.delete(doc.id);
                    setSelectedIds(next);
                    setCopied(false);
                  }}
                />
                <span>
                  <span className="block font-medium text-clinical-text">{doc.title}</span>
                  <span className="block text-xs text-clinical-muted">{doc.signatureLabel}</span>
                </span>
              </span>
              <Badge tone="slate">Sem assinatura ICP-Brasil</Badge>
            </label>
          ))}
      </fieldset>

      <label className="mt-4 flex items-start gap-2.5 rounded-lg border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-xs text-clinical-warning-ink">
        <input
          type="checkbox"
          className="mt-0.5 size-4"
          checked={confirmed}
          data-testid="share-plaintext-confirm"
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        <span>
          Confirmo que conferi o destinatário e autorizo compartilhar este(s) documento(s) em
          formato legível fora do cofre criptografado. Estas cópias não contêm assinatura
          ICP-Brasil; baixe os PDFs assinados no prontuário para entregá-los.
        </span>
      </label>

      {feedback ? (
        <output
          data-testid="share-documents-feedback"
          className="mt-3 block rounded-md bg-clinical-success-surface px-3 py-2 text-xs text-clinical-text"
        >
          {feedback}
        </output>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-xs text-clinical-danger-ink">
          {error}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {nativeShareSupported ? (
          <Button
            type="button"
            disabled={!canShare}
            data-testid="share-native-button"
            onClick={() => void handleNativeShare()}
          >
            <Share2 size={15} /> Compartilhar agora
          </Button>
        ) : null}
        <Button
          type="button"
          variant={nativeShareSupported ? "secondary" : "primary"}
          disabled={!canShare}
          data-testid="share-download-button"
          onClick={() => void handleDownload()}
        >
          <Download size={15} /> Baixar para enviar
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={!canShare}
          data-testid="share-copy-button"
          onClick={() => void handleCopy()}
        >
          {copied ? <Check size={15} /> : <Copy size={15} />}
          {copied ? "Texto copiado" : "Copiar texto"}
        </Button>
        {onPrint ? (
          <Button type="button" variant="ghost" onClick={onPrint}>
            <Printer size={15} /> Imprimir cópia em papel (sem validade digital)
          </Button>
        ) : null}
      </div>
    </dialog>
  );
}

export function SignedDocumentsHandoverBar({
  patientName,
  documents,
  onOpenPrint,
  title = "Documentos emitidos",
}: {
  patientName: string;
  documents: readonly ShareableSignedDocument[];
  onOpenPrint?: (() => void) | undefined;
  title?: string;
}) {
  const [sharingDocs, setSharingDocs] = useState<readonly ShareableSignedDocument[] | null>(null);
  const patientId = documents[0]?.patientId ?? "";
  const archives = useQuery({
    queryKey: queryKeys.patientDocuments(patientId),
    queryFn: () => listPatientDocuments(patientId),
    enabled: Boolean(patientId),
    refetchOnMount: "always",
  });
  const ready = archives.isSuccess && !archives.isFetching;
  if (!documents.length) return null;

  return (
    <div
      data-testid="signed-documents-handover"
      className="grid gap-3 rounded-xl border border-clinical-success/40 bg-clinical-success-surface/60 p-4 text-sm text-clinical-text"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold">
          <CheckCircle2 size={16} className="text-clinical-success" />
          <span>{title}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            data-testid="handover-share-all"
            disabled={!ready}
            onClick={() => setSharingDocs(documents)}
          >
            <Share2 size={14} /> Compartilhar com paciente
          </Button>
          {onOpenPrint ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="handover-print-all"
              onClick={onOpenPrint}
            >
              <Printer size={14} /> Imprimir cópia em papel (sem validade digital)
            </Button>
          ) : null}
        </div>
      </div>

      <ul className="grid gap-2">
        {documents.map((doc) => {
          const archive = ready ? archiveFor(doc, archives.data.patientDocuments) : undefined;
          return (
            <li
              key={doc.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-clinical-border bg-clinical-surface px-3 py-2"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{doc.title}</span>
                  <Badge tone="slate">
                    {archive?.signedPdf
                      ? "PDF assinado"
                      : ready
                        ? "Sem assinatura ICP-Brasil"
                        : "Conferindo assinatura"}
                  </Badge>
                </div>
                <p className="truncate text-xs text-clinical-muted">{doc.signatureLabel}</p>
              </div>
              {archive?.signedPdf ? (
                <SignedPdfActions
                  documentId={archive.id}
                  sha256={archive.signedPdf.sha256}
                  detachedSignatureDocumentId={archive.signedPdf.detachedSignatureDocumentId}
                />
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!ready}
                    onClick={() => setSharingDocs([doc])}
                  >
                    <Share2 size={13} /> Compartilhar
                  </Button>
                  {doc.printPath ? (
                    <a
                      href={doc.printPath}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-8 items-center gap-1 rounded-md border border-clinical-border bg-clinical-surface px-2.5 text-xs font-medium text-clinical-text hover:bg-clinical-surface-subtle"
                    >
                      <Printer size={13} /> Revisar / assinar
                    </a>
                  ) : null}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {sharingDocs ? (
        <ShareSignedDocumentsDialog
          patientName={patientName}
          documents={sharingDocs}
          onClose={() => setSharingDocs(null)}
          onPrint={
            onOpenPrint
              ? () => {
                  setSharingDocs(null);
                  onOpenPrint();
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );
}
