import { type ComponentProps, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Play, Printer, RotateCcw } from "lucide-react";
import {
  classifyHandoverResource,
  extendDocumentHandover,
  handoverStatusMessage,
  type HandoverState,
} from "@pluma/client-runtime/document-handover";
import type { EncounterDocument } from "@pluma/contracts/clinical/encounter-documents";
import { consultationAiPreferenceOptions, type Consultation } from "@pluma/contracts/consultation";
import { Button, Field, Input, Panel, SectionHeader, Select } from "../../components/ui/primitives";
import { queryKeys, reopenConsultation } from "../../lib/api";
import { listEncounterDocuments } from "../../lib/api/encounter-documents";
import {
  buildSignedEncounterDocuments,
  SignedDocumentsHandoverBar,
} from "../encounters/patient-document-share";
import { PrintPreviewModal } from "../encounters/print-preview-modal";
import { CertificatePrint, ExamRequestPrint, PrescriptionPrint } from "../print-page";
import { SignedPdfActions } from "../signed-pdf-actions";
import { VidaasSigningPanel } from "../vidaas-signing-panel";
import { ClosedPrivateDrafts } from "./closed-private-drafts";
import type { EncounterWorkspace } from "./encounter-workspace";
import { formatDate, formatDateTime } from "./helpers";
import { DocumentDeliveryToggle, RecordList } from "./record-list";
import { RevisionHistory } from "./revision-history";
import { ScribeReviewHistory } from "./scribe-review-history";
import type { Patient } from "./types";

export function CompletedEncounterPreview({
  encounter,
  patient,
  prescriptions,
  examRequests,
  certificates,
  recordsState,
  handoverState,
  onRetryRecords,
  patientDocuments,
  canWrite,
  onReopened,
}: { encounter: Consultation; canWrite: boolean; onReopened: () => Promise<void> } & Pick<
  ComponentProps<typeof EncounterWorkspace>,
  | "patient"
  | "prescriptions"
  | "examRequests"
  | "certificates"
  | "recordsState"
  | "handoverState"
  | "onRetryRecords"
  | "patientDocuments"
>) {
  const [printing, setPrinting] = useState(false);
  const [historyId, setHistoryId] = useState("");
  const consultationPdfs = patientDocuments.filter(
    (document) =>
      document.signedPdf?.sourceKind === "consultation" &&
      document.signedPdf.sourceId === encounter.id,
  );
  const currentPdf = consultationPdfs.find(
    (document) => !!encounter.sourceHead && document.signedPdf?.sourceHead === encounter.sourceHead,
  );
  const documents = useQuery({
    queryKey: queryKeys.encounterDocuments(encounter.id),
    queryFn: () => listEncounterDocuments(encounter.id),
  });
  const completeHandover = extendDocumentHandover(
    handoverState,
    classifyHandoverResource("documentos do atendimento", documents),
  );
  const retryHandover = () => {
    onRetryRecords();
    void documents.refetch();
  };
  const linkedPrescriptions = prescriptions.filter((item) => item.consultationId === encounter.id);
  const linkedExamRequests = examRequests.filter((item) => item.consultationId === encounter.id);
  const linkedCertificates = certificates.filter((item) => item.consultationId === encounter.id);
  const signedDocuments = buildSignedEncounterDocuments({
    patient,
    prescriptions: linkedPrescriptions,
    examRequests: linkedExamRequests,
    certificates: linkedCertificates,
    documents: documents.data?.documents ?? [],
  });
  const items = encounterClinicalItems(
    encounter,
    documents.data?.documents ?? [],
    linkedPrescriptions,
    linkedExamRequests,
    linkedCertificates,
    canWrite,
    () => documents.refetch(),
  );
  return (
    <Panel>
      <Link
        to="/patients/$patientId"
        params={{ patientId: patient.id }}
        search={{ tab: "consulta" }}
        className="mb-2 inline-flex min-h-9 items-center text-xs font-medium text-clinical-primary hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
      >
        Voltar aos atendimentos
      </Link>
      <SectionHeader
        title={encounter.title}
        description={`Atendimento concluído · ${formatDate(encounter.consultationDate)}`}
        action={
          <Button
            variant="secondary"
            disabled={
              !documents.isSuccess || recordsState !== "ready" || completeHandover.kind !== "ready"
            }
            onClick={() => setPrinting(true)}
          >
            <Printer size={16} />{" "}
            {currentPdf ? "Imprimir cópia em papel (sem validade digital)" : "Prévia de impressão"}
          </Button>
        }
      />

      <ScribeReviewHistory key={encounter.id} encounterId={encounter.id} patientId={patient.id} />
      {canWrite && <ClosedPrivateDrafts key={encounter.id} encounter={encounter} />}
      {completeHandover.kind === "ready" &&
        consultationPdfs.map(
          (document) =>
            document.signedPdf && (
              <div
                key={document.id}
                className="my-3 grid gap-2 rounded-lg border border-clinical-border p-3"
              >
                <p className="font-semibold">
                  {document.id === currentPdf?.id
                    ? "Consulta assinada · ICP-Brasil (PAdES)"
                    : "Versão anterior assinada · ICP-Brasil (PAdES)"}
                </p>
                <SignedPdfActions
                  documentId={document.id}
                  sha256={document.signedPdf.sha256}
                  patientId={document.patientId}
                  sourceHead={document.signedPdf.sourceHead}
                  detachedSignatureDocumentId={document.signedPdf.detachedSignatureDocumentId}
                  detachedSignature={document.signedPdf.detachedSignature}
                />
              </div>
            ),
        )}
      {canWrite && recordsState === "ready" && completeHandover.kind === "ready" && !currentPdf && (
        <VidaasSigningPanel
          key={encounter.sourceHead ?? encounter.updatedAt}
          kind="consultation"
          sourceId={encounter.id}
          updatedAt={encounter.updatedAt}
          sourceHead={encounter.sourceHead}
          patientId={patient.id}
        />
      )}

      {completeHandover.kind !== "ready" ? (
        <HandoverNotice state={completeHandover} onRetry={retryHandover} />
      ) : signedDocuments.length > 0 ? (
        <div className="mb-4">
          <SignedDocumentsHandoverBar
            patientName={patient.fullName}
            documents={signedDocuments}
            onOpenPrint={
              documents.isSuccess && recordsState === "ready" ? () => setPrinting(true) : undefined
            }
          />
        </div>
      ) : (
        <p className="text-sm text-clinical-muted">
          Nenhum documento disponível para entrega neste atendimento.
        </p>
      )}

      {items.map((item) => (
        <div key={item.id} className="border-t border-clinical-border">
          {item.body}
        </div>
      ))}
      {documents.isSuccess && documents.data.documents.length > 0 && (
        <div className="mt-3 grid gap-2">
          <Field label="Documento para histórico">
            <Select value={historyId} onChange={(event) => setHistoryId(event.target.value)}>
              <option value="">Selecionar documento</option>
              {documents.data.documents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </Select>
          </Field>
          {documents.data.documents
            .filter((item) => item.id === historyId)
            .map((item) => (
              <RevisionHistory
                key={item.id}
                entityType="encounterDocument"
                entityId={item.id}
                sourceHead={item.sourceHead}
                title="Histórico do documento"
              />
            ))}
        </div>
      )}
      {documents.error && <p role="alert">{documents.error.message}</p>}
      {canWrite && (
        <ReopenEncounterControls
          id={encounter.id}
          updatedAt={encounter.updatedAt}
          onSaved={onReopened}
        />
      )}
      {printing && completeHandover.kind === "ready" && (
        <PrintPreviewModal
          patient={patient}
          documents={signedDocuments}
          close={() => setPrinting(false)}
        />
      )}
    </Panel>
  );
}

const richText = (html: string) => (
  <div
    className="clinical-content [&_a]:underline [&_ol]:list-decimal [&_ul]:list-disc [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:p-2"
    dangerouslySetInnerHTML={{ __html: html }}
  />
);

function encounterClinicalItems(
  encounter: Consultation,
  documents: readonly EncounterDocument[],
  prescriptions: ComponentProps<typeof EncounterWorkspace>["prescriptions"],
  exams: ComponentProps<typeof EncounterWorkspace>["examRequests"],
  certificates: ComponentProps<typeof EncounterWorkspace>["certificates"],
  canWrite: boolean,
  onDocumentsUpdated: () => Promise<unknown>,
) {
  return [
    {
      id: encounter.id,
      title: "Evolução principal",
      body: (
        <section className="grid gap-2 py-4 text-sm">
          <h2 className="text-lg font-semibold">Evolução principal</h2>
          <p>
            {encounter.title} · {formatDate(encounter.consultationDate)}
          </p>
          {[
            ["Motivo", encounter.reasonForEncounter],
            ["Avaliação", encounter.assessment],
            ["Conduta", encounter.plan],
          ].map(
            ([label, value]) =>
              value && (
                <p key={label} className="whitespace-pre-wrap">
                  <strong>{label}: </strong>
                  {value}
                </p>
              ),
          )}
          {richText(encounter.renderedHtml)}
        </section>
      ),
    },
    ...documents.map((document) => ({
      id: document.id,
      title: document.title,
      body: (
        <section className="grid gap-2 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{document.title}</h2>
            {document.certification && document.issue?.mode !== "clinical_record" ? (
              <DocumentDeliveryToggle
                documentType="encounterDocument"
                documentId={document.id}
                patientId={document.patientId}
                sourceHead={document.sourceHead}
                issue={document.issue}
                deliveredAt={document.deliveredAt}
                canWrite={canWrite}
                onUpdated={onDocumentsUpdated}
              />
            ) : null}
          </div>
          {richText(document.renderedHtml)}
        </section>
      ),
    })),
    ...prescriptions.map((prescription, index) => ({
      id: prescription.id,
      title: `Receita ${index + 1}`,
      body: <PrescriptionPrint prescription={prescription} />,
    })),
    ...exams.map((examRequest, index) => ({
      id: examRequest.id,
      title: `Solicitação de exames ${index + 1}`,
      body: <ExamRequestPrint examRequest={examRequest} />,
    })),
    ...certificates.map((certificate, index) => ({
      id: certificate.id,
      title: `Atestado ${index + 1}`,
      body: <CertificatePrint certificate={certificate} />,
    })),
  ];
}

export function ClosedEncounterWorkspace({
  canWrite,
  patient,
  completed,
  handoverState,
  onRetryRecords,
  prescriptions,
  examRequests,
  certificates,
  startPending,
  startError,
  onStart,
  onSaved,
}: {
  canWrite: boolean;
  patient: Patient;
  completed: Consultation[];
  handoverState: HandoverState;
  onRetryRecords: () => void;
  prescriptions: ComponentProps<typeof EncounterWorkspace>["prescriptions"];
  examRequests: ComponentProps<typeof EncounterWorkspace>["examRequests"];
  certificates: ComponentProps<typeof EncounterWorkspace>["certificates"];
  startPending: boolean;
  startError: Error | null;
  onStart: () => void;
  onSaved: () => Promise<void>;
}) {
  const [printingEncounter, setPrintingEncounter] = useState<Consultation | null>(null);
  const latestCompleted = completed[0];
  const latestDocuments = useQuery({
    queryKey: queryKeys.encounterDocuments(latestCompleted?.id ?? "none"),
    queryFn: () => listEncounterDocuments(latestCompleted?.id ?? ""),
    enabled: !!latestCompleted,
  });
  const completeHandover = extendDocumentHandover(
    handoverState,
    classifyHandoverResource("documentos do atendimento", latestDocuments),
  );
  const retryHandover = () => {
    onRetryRecords();
    void latestDocuments.refetch();
  };
  const latestSignedDocs = latestCompleted
    ? buildSignedEncounterDocuments({
        patient,
        documents: latestDocuments.data?.documents ?? [],
        prescriptions: prescriptions.filter((item) => item.consultationId === latestCompleted.id),
        examRequests: examRequests.filter((item) => item.consultationId === latestCompleted.id),
        certificates: certificates.filter((item) => item.consultationId === latestCompleted.id),
      })
    : [];
  return (
    <div className="grid gap-4">
      {latestCompleted && completeHandover.kind !== "ready" ? (
        <HandoverNotice state={completeHandover} onRetry={retryHandover} />
      ) : latestCompleted && latestSignedDocs.length > 0 ? (
        <SignedDocumentsHandoverBar
          patientName={patient.fullName}
          documents={latestSignedDocs}
          title={`Documentos emitidos · ${latestCompleted.title}`}
          onOpenPrint={() => setPrintingEncounter(latestCompleted)}
        />
      ) : latestCompleted ? (
        <p className="text-sm text-clinical-muted">
          Nenhum documento disponível para entrega no último atendimento.
        </p>
      ) : null}

      <Panel>
        <SectionHeader
          title="Nenhum atendimento em andamento"
          description={
            canWrite
              ? "Inicie para manter evolução, sinais e documentos na mesma jornada."
              : "Modo somente leitura."
          }
          action={
            canWrite ? (
              <Button disabled={startPending} onClick={onStart}>
                <Play size={16} />
                {startPending ? "Iniciando..." : "Iniciar atendimento"}
              </Button>
            ) : null
          }
        />

        {startError ? (
          <p className="text-sm text-clinical-danger-ink" role="alert">
            {startError.message}
          </p>
        ) : null}
      </Panel>

      <RecordList
        title="Atendimentos concluídos"
        empty="Nenhum atendimento concluído."
        items={completed.map((consultation) => {
          const encounterSignedDocs = buildSignedEncounterDocuments({
            patient,
            prescriptions: prescriptions.filter((item) => item.consultationId === consultation.id),
            examRequests: examRequests.filter((item) => item.consultationId === consultation.id),
            certificates: certificates.filter((item) => item.consultationId === consultation.id),
          });
          return {
            id: consultation.id,
            title: consultation.title,
            subtitle: `${formatDate(consultation.consultationDate)} · concluído em ${consultation.completedAt ? formatDateTime(consultation.completedAt) : "data não registrada"}`,
            body: (
              <div className="grid gap-3">
                <div className="grid gap-1 text-sm text-clinical-text">
                  <p>
                    <strong>Motivo:</strong> {consultation.reasonForEncounter || "não registrado"}
                  </p>
                  <p>
                    <strong>Avaliação:</strong> {consultation.assessment || "não registrada"}
                  </p>
                  {consultation.aiPreference && (
                    <p>
                      <strong>Uso de IA:</strong>{" "}
                      {
                        consultationAiPreferenceOptions.find(
                          ([value]) => value === consultation.aiPreference,
                        )?.[1]
                      }
                    </p>
                  )}
                  {consultation.aiDecisionSupportNote && (
                    <p>
                      <strong>Apoio da IA:</strong> {consultation.aiDecisionSupportNote}
                    </p>
                  )}
                  <p>
                    <strong>Conduta:</strong> {consultation.plan || "não registrada"}
                  </p>
                </div>
                {handoverState.kind === "ready" &&
                encounterSignedDocs.length > 0 &&
                consultation.id !== latestCompleted?.id ? (
                  <SignedDocumentsHandoverBar
                    patientName={patient.fullName}
                    documents={encounterSignedDocs}
                    title="Receitas, exames e atestados deste atendimento"
                  />
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to="/patients/$patientId"
                    params={{ patientId: patient.id }}
                    search={{ tab: "consulta", encounterId: consultation.id }}
                    className="inline-flex min-h-9 items-center text-sm font-medium text-clinical-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-clinical-primary"
                  >
                    Abrir registro do atendimento
                  </Link>
                  {canWrite && (
                    <ReopenEncounterControls
                      id={consultation.id}
                      updatedAt={consultation.updatedAt}
                      onSaved={onSaved}
                    />
                  )}
                </div>
              </div>
            ),
          };
        })}
      />

      {printingEncounter &&
      completeHandover.kind === "ready" &&
      printingEncounter.id === latestCompleted?.id ? (
        <PrintPreviewModal
          patient={patient}
          documents={buildSignedEncounterDocuments({
            patient,
            prescriptions: prescriptions.filter(
              (item) => item.consultationId === printingEncounter.id,
            ),
            examRequests: examRequests.filter(
              (item) => item.consultationId === printingEncounter.id,
            ),
            certificates: certificates.filter(
              (item) => item.consultationId === printingEncounter.id,
            ),
            documents: latestDocuments.data?.documents ?? [],
          })}
          close={() => setPrintingEncounter(null)}
        />
      ) : null}
    </div>
  );
}

function HandoverNotice({
  state,
  onRetry,
}: {
  state: Exclude<HandoverState, { kind: "ready" }>;
  onRetry: () => void;
}) {
  return (
    <Panel>
      <p role={state.failed.length ? "alert" : "status"} className="text-sm text-clinical-muted">
        {handoverStatusMessage(state)}
      </p>
      {state.failed.length > 0 && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Tentar carregar documentos novamente
        </Button>
      )}
    </Panel>
  );
}

function ReopenEncounterControls({
  id,
  updatedAt,
  onSaved,
}: {
  id: string;
  updatedAt: string;
  onSaved: () => Promise<void>;
}) {
  const [reviewed, setReviewed] = useState<{ id: string; updatedAt: string } | null>(null);
  const [reason, setReason] = useState("");
  const reviewCurrent = reviewed !== null && reviewed.id === id && reviewed.updatedAt === updatedAt;
  const reopen = useMutation({
    mutationFn: (input: { id: string; expectedUpdatedAt: string; reason: string }) =>
      reopenConsultation(input.id, {
        expectedUpdatedAt: input.expectedUpdatedAt,
        reason: input.reason,
      }),
    onError: () => onSaved(),
    onSuccess: async () => {
      setReviewed(null);
      setReason("");
      await onSaved();
    },
  });
  if (reviewed === null)
    return (
      <Button variant="secondary" onClick={() => setReviewed({ id, updatedAt })}>
        <RotateCcw size={16} /> Reabrir com auditoria
      </Button>
    );

  return (
    <form
      className="grid gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (reviewCurrent && reason.trim().length >= 3)
          reopen.mutate({
            id: reviewed.id,
            expectedUpdatedAt: reviewed.updatedAt,
            reason: reason.trim(),
          });
      }}
    >
      <Field label="Motivo da reabertura">
        <Input
          minLength={3}
          maxLength={500}
          required
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
      {!reviewCurrent && (
        <p className="text-sm text-clinical-danger-ink" role="alert">
          O atendimento mudou. Cancele e revise o registro atualizado antes de reabrir.
        </p>
      )}
      {reopen.error && (
        <p className="text-sm text-clinical-danger-ink" role="alert">
          {reopen.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={!reviewCurrent || reason.trim().length < 3 || reopen.isPending}
        >
          Reabrir
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={reopen.isPending}
          onClick={() => {
            setReviewed(null);
            setReason("");
            reopen.reset();
          }}
        >
          Cancelar
        </Button>
      </div>
    </form>
  );
}
