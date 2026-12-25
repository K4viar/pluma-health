import {
  documentHandoverCandidate,
  handoverOriginal,
  hasSourceArchive,
  type DocumentHandoverCandidate,
} from "@pluma/client-runtime/document-handover";
import { useQuery } from "@tanstack/react-query";
import { listPatientDocuments, queryKeys } from "../../lib/api";
import { SignedPdfActions } from "../signed-pdf-actions";
import type { MedicalCertificate } from "@pluma/contracts/certificate";
import type { EncounterDocument } from "@pluma/contracts/clinical/encounter-documents";
import type { ExamRequest } from "@pluma/contracts/exam-request";
import type { Prescription } from "@pluma/contracts/prescription";
import { CheckCircle2, Printer, Share2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Badge, Button } from "../../components/ui/primitives";
import { useDialogFocus } from "../../components/use-dialog-focus";
import type { Patient } from "../patient-detail/types";

type ShareableSignedDocument = DocumentHandoverCandidate & {
  title: string;
  signatureLabel: string;
  printPath?: string | undefined;
};
export type { ShareableSignedDocument };

// Only formally reviewed candidates can reach this handover. No symbolic signature, live
// demographic/issuer fields, or reconstructed plaintext can authorize patient delivery.
export function buildSignedEncounterDocuments(input: {
  patient: Patient;
  prescriptions: readonly Prescription[];
  examRequests: readonly ExamRequest[];
  certificates: readonly MedicalCertificate[];
  documents?: readonly EncounterDocument[];
}): ShareableSignedDocument[] {
  const items: ShareableSignedDocument[] = [];
  function add(
    candidate: DocumentHandoverCandidate | undefined,
    title: string,
    printPath?: string,
  ) {
    if (!candidate) return;
    items.push({
      ...candidate,
      title,
      signatureLabel:
        candidate.mode === "paper"
          ? "Revisado para assinatura manuscrita"
          : "Revisado para assinatura digital",
      printPath,
    });
  }
  for (const [index, item] of input.prescriptions.entries())
    add(
      documentHandoverCandidate("prescription", input.patient.id, item),
      `Receita ${index + 1}`,
      `/print/prescriptions/${item.id}`,
    );
  for (const [index, item] of input.examRequests.entries())
    add(
      documentHandoverCandidate("examRequest", input.patient.id, item),
      `Solicitação de exames ${index + 1}`,
      `/print/exam-requests/${item.id}`,
    );
  for (const [index, item] of input.certificates.entries())
    add(
      documentHandoverCandidate("medicalCertificate", input.patient.id, item),
      `Atestado ${index + 1}`,
      `/print/certificates/${item.id}`,
    );
  for (const item of input.documents ?? [])
    add(documentHandoverCandidate("encounterDocument", input.patient.id, item), item.title);
  return items;
}

function archiveList(patientId: string, dialog = false) {
  return {
    queryKey: dialog
      ? [...queryKeys.patientDocuments(patientId), "handover-dialog"]
      : queryKeys.patientDocuments(patientId),
    queryFn: () => listPatientDocuments(patientId),
    enabled: Boolean(patientId),
    refetchOnMount: dialog ? ("always" as const) : false,
  };
}

function DocumentDelivery({
  doc,
  archives,
}: {
  doc: ShareableSignedDocument;
  archives: Awaited<ReturnType<typeof listPatientDocuments>>["patientDocuments"];
}) {
  const original = handoverOriginal(doc, archives);
  if (original?.signedPdf)
    return (
      <SignedPdfActions
        documentId={original.id}
        sha256={original.signedPdf.sha256}
        patientId={original.patientId}
        sourceHead={original.signedPdf.sourceHead}
        detachedSignatureDocumentId={original.signedPdf.detachedSignatureDocumentId}
        detachedSignature={original.signedPdf.detachedSignature}
      />
    );
  if (hasSourceArchive(doc, archives))
    return (
      <p role="alert">
        A correspondência da assinatura não foi confirmada. Confira o arquivo no prontuário.
      </p>
    );
  return (
    <div className="grid gap-1">
      <p className="text-xs text-clinical-muted">
        {doc.mode === "paper"
          ? "Para entrega em papel, confira a emissão e assine à mão. Não há arquivo digital assinado."
          : "A entrega eletrônica aguarda o PDF original assinado e verificado."}
      </p>
      {doc.printPath && (
        <a href={doc.printPath} target="_blank" rel="noreferrer" className="underline">
          {doc.mode === "paper" ? "Revisar / imprimir original em papel" : "Revisar / assinar"}
        </a>
      )}
    </div>
  );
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
  useDialogFocus(dialogRef, onClose, true);
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-modal="true"
      data-testid="share-signed-documents-dialog"
      className="m-auto max-h-[90dvh] w-[min(94vw,38rem)] overflow-auto rounded-xl border border-clinical-border bg-clinical-surface p-5 text-clinical-text shadow-xl backdrop:bg-black/55"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2
            id={titleId}
            tabIndex={-1}
            data-dialog-initial-focus
            className="text-lg font-semibold"
          >
            Entregar documentos ao paciente
          </h2>
          <p className="text-sm">Paciente selecionado: {patientName}</p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Fechar
        </Button>
      </div>
      <ShareSignedDocumentsContent documents={documents} onPrint={onPrint} />
    </dialog>
  );
}

/**
 * Delivery content without its own dialog, so a host modal (print preview)
 * can show it as a state of the same modal instead of stacking a second one.
 */
export function ShareSignedDocumentsContent({
  documents,
  onPrint,
}: {
  documents: readonly ShareableSignedDocument[];
  onPrint?: (() => void) | undefined;
}) {
  const patientId = documents[0]?.patientId ?? "";
  const archives = useQuery(archiveList(patientId, true));
  const ready =
    archives.isSuccess &&
    !archives.isFetching &&
    !archives.isPaused &&
    !archives.isPlaceholderData &&
    documents.every((doc) => doc.patientId === patientId);
  const rows = ready ? archives.data.patientDocuments : [];
  return (
    <>
      {!ready ? (
        <p role="alert">Confira a disponibilidade dos PDFs antes da entrega.</p>
      ) : (
        <ul className="mt-4 grid gap-2">
          {documents.map((doc) => (
            <li key={doc.id} className="grid gap-2 rounded border border-clinical-border p-3">
              <strong>{doc.title}</strong>
              <DocumentDelivery doc={doc} archives={rows} />
            </li>
          ))}
        </ul>
      )}
      {onPrint &&
        ready &&
        documents.some((doc) => doc.mode === "paper" && !hasSourceArchive(doc, rows)) && (
          <Button type="button" variant="secondary" onClick={onPrint} className="mt-3">
            <Printer size={15} /> Conferir documentos para papel
          </Button>
        )}
      <p className="mt-3 text-xs text-clinical-muted">
        Entregue exclusivamente o arquivo original verificado quando houver assinatura digital.
        Cópias de texto não substituem a assinatura.
      </p>
    </>
  );
}

export function SignedDocumentsHandoverBar({
  patientName,
  documents,
  onOpenPrint,
  title = "Documentos disponíveis para revisão",
}: {
  patientName: string;
  documents: readonly ShareableSignedDocument[];
  onOpenPrint?: (() => void) | undefined;
  title?: string;
}) {
  const [sharing, setSharing] = useState(false);
  const patientId = documents[0]?.patientId ?? "";
  const archives = useQuery(archiveList(patientId));
  const ready =
    archives.isSuccess &&
    !archives.isFetching &&
    !archives.isPaused &&
    !archives.isPlaceholderData &&
    documents.every((doc) => doc.patientId === patientId);
  const rows = ready ? archives.data.patientDocuments : [];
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
            onClick={() => setSharing(true)}
          >
            <Share2 size={14} /> Entregar ao paciente
          </Button>
          {onOpenPrint && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="handover-print-all"
              disabled={
                !ready ||
                !documents.some((doc) => doc.mode === "paper" && !hasSourceArchive(doc, rows))
              }
              onClick={onOpenPrint}
            >
              <Printer size={14} /> Conferir para impressão
            </Button>
          )}
        </div>
      </div>
      {archives.isError ? (
        <div role="alert">
          Não foi possível confirmar os arquivos.{" "}
          <Button size="sm" variant="secondary" onClick={() => void archives.refetch()}>
            Tentar carregar arquivos novamente
          </Button>
        </div>
      ) : !ready ? (
        <output>Conferindo arquivos para entrega…</output>
      ) : null}
      <ul className="grid gap-2">
        {documents.map((doc) => (
          <li
            key={doc.id}
            className="grid gap-2 rounded-lg border border-clinical-border bg-clinical-surface px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              <strong>{doc.title}</strong>
              <Badge tone="slate">
                {ready && handoverOriginal(doc, rows)
                  ? "PDF assinado"
                  : ready
                    ? doc.signatureLabel
                    : "Conferindo assinatura"}
              </Badge>
            </div>
            {ready && <DocumentDelivery doc={doc} archives={rows} />}
          </li>
        ))}
      </ul>
      {sharing && ready && (
        <ShareSignedDocumentsDialog
          patientName={patientName}
          documents={documents}
          onClose={() => setSharing(false)}
          onPrint={
            onOpenPrint
              ? () => {
                  setSharing(false);
                  onOpenPrint();
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
