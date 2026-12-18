import { activeSignedDocument } from "@pluma/client-runtime/operations";
import { SignedPdfActions } from "./signed-pdf-actions";
import { VidaasSigningPanel } from "./vidaas-signing-panel";
import type { Letterhead } from "@pluma/contracts/clinical/encounter-documents";
import { useLocation } from "@tanstack/react-router";
import { getLetterhead } from "../lib/api/encounter-documents";
import { PlumaMark } from "@pluma/ui";
import { useQuery } from "@tanstack/react-query";
import { Printer, Share2 } from "lucide-react";
import { useState } from "react";
import {
  getAppSettings,
  getCertificate,
  getClinicalSummary,
  getExamRequest,
  getPatient,
  getPrescription,
  listPatientSafetyEntries,
  listPatientDocuments,
  queryKeys,
} from "../lib/api";
import { Button, EmptyState, LoadingNotice, Panel } from "../components/ui/primitives";
import {
  buildSignedEncounterDocuments,
  ShareSignedDocumentsDialog,
} from "./encounters/patient-document-share";

type PrintKind = "prescription" | "examRequest" | "certificate" | "chartSummary";

export function PrintPage({ kind, id }: { kind: PrintKind; id: string }) {
  const [sharing, setSharing] = useState(false);
  const search = useLocation({ select: (location) => location.searchStr });
  const letterheadId = new URLSearchParams(search).get("letterheadId");
  const custom = useQuery({
    queryKey: [...queryKeys.letterheads, letterheadId ?? ""],
    queryFn: () => getLetterhead(letterheadId ?? ""),
    enabled: Boolean(letterheadId),
  });
  const letterhead = custom.data?.letterhead;
  const settings = useQuery({ queryKey: queryKeys.appSettings, queryFn: getAppSettings });
  const prescription = useQuery({
    queryKey: queryKeys.print("prescription", id),
    queryFn: () => getPrescription(id),
    enabled: kind === "prescription",
  });
  const examRequest = useQuery({
    queryKey: queryKeys.print("exam-request", id),
    queryFn: () => getExamRequest(id),
    enabled: kind === "examRequest",
  });
  const certificate = useQuery({
    queryKey: queryKeys.print("certificate", id),
    queryFn: () => getCertificate(id),
    enabled: kind === "certificate",
  });
  const patientId =
    kind === "chartSummary"
      ? id
      : (prescription.data?.prescription.patientId ??
        examRequest.data?.examRequest.patientId ??
        certificate.data?.medicalCertificate.patientId ??
        "");
  const patient = useQuery({
    queryKey: queryKeys.print("patient", patientId),
    queryFn: () => getPatient(patientId),
    enabled: Boolean(patientId),
  });
  const archives = useQuery({
    queryKey: queryKeys.patientDocuments(patientId),
    queryFn: () => listPatientDocuments(patientId),
    enabled: Boolean(patientId) && kind !== "chartSummary",
    refetchOnMount: "always",
  });
  const summary = useQuery({
    queryKey: queryKeys.print("summary", patientId),
    queryFn: () => getClinicalSummary(patientId),
    enabled: kind === "chartSummary" && Boolean(patientId),
  });
  const safety = useQuery({
    queryKey: queryKeys.print("safety", patientId),
    queryFn: () => listPatientSafetyEntries(patientId),
    enabled: kind === "chartSummary" && Boolean(patientId),
  });

  const appSettings = settings.data;
  const patientData = patient.data?.patient;
  const loading =
    archives.isLoading ||
    custom.isLoading ||
    settings.isLoading ||
    patient.isLoading ||
    prescription.isLoading ||
    examRequest.isLoading ||
    certificate.isLoading ||
    summary.isLoading ||
    safety.isLoading;
  const failed =
    archives.isError ||
    custom.isError ||
    settings.isError ||
    patient.isError ||
    (kind === "prescription" && prescription.isError) ||
    (kind === "examRequest" && examRequest.isError) ||
    (kind === "certificate" && certificate.isError) ||
    (kind === "chartSummary" && (summary.isError || safety.isError));

  if (loading) {
    return (
      <LoadingNotice kind="read" size={22} className="py-4 text-sm text-clinical-muted">
        Preparando impressão...
      </LoadingNotice>
    );
  }

  if (failed) {
    return (
      <EmptyState>
        <p role="alert">
          Não foi possível carregar todos os dados do documento. A impressão foi bloqueada para não
          omitir informações clínicas.
        </p>
        <Button className="mt-3" variant="secondary" onClick={() => window.location.reload()}>
          Tentar novamente
        </Button>
      </EmptyState>
    );
  }

  if (!appSettings || !patientData) {
    return <EmptyState>Documento não encontrado para impressão.</EmptyState>;
  }

  const source =
    prescription.data?.prescription ??
    examRequest.data?.examRequest ??
    certificate.data?.medicalCertificate;
  const signed =
    source && kind !== "chartSummary"
      ? activeSignedDocument(
          archives.data?.patientDocuments ?? [],
          patientId,
          kind === "certificate" ? "medicalCertificate" : kind,
          id,
          source.updatedAt,
        )
      : undefined;
  const shareableDocs = buildSignedEncounterDocuments({
    patient: patientData,
    prescriptions: prescription.data ? [prescription.data.prescription] : [],
    examRequests: examRequest.data ? [examRequest.data.examRequest] : [],
    certificates: certificate.data ? [certificate.data.medicalCertificate] : [],
    settings: appSettings,
  });

  const hasSigningTools = kind !== "chartSummary";

  return (
    <div
      className={
        hasSigningTools
          ? "mx-auto grid max-w-6xl items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] print:block print:max-w-none"
          : "mx-auto max-w-3xl print:max-w-none"
      }
    >
      <Panel className="print-surface bg-white shadow-none">
        {!hasSigningTools && (
          <div className="no-print mb-4 flex flex-wrap justify-end gap-2">
            <Button onClick={() => window.print()}>
              <Printer size={16} />
              Imprimir cópia em papel (sem validade digital)
            </Button>
          </div>
        )}
        <p className="hidden print:block text-xs">
          Cópia em papel sem validade digital ICP-Brasil.
        </p>
        <div style={letterhead && { padding: `${letterhead.marginMm}mm` }}>
          <PrintLetterhead letterhead={letterhead} fallback={appSettings} />
          <PrintPatientHeader patient={patientData} />
          {kind === "prescription" && prescription.data ? (
            <PrescriptionPrint prescription={prescription.data.prescription} />
          ) : null}
          {kind === "examRequest" && examRequest.data ? (
            <ExamRequestPrint examRequest={examRequest.data.examRequest} />
          ) : null}
          {kind === "certificate" && certificate.data ? (
            <CertificatePrint certificate={certificate.data.medicalCertificate} />
          ) : null}
          {kind === "chartSummary" && summary.data ? (
            <ChartSummaryPrint
              summary={summary.data.clinicalSummary}
              safetyEntries={safety.data?.entries ?? []}
            />
          ) : null}
          <PrintSignature footer={letterhead?.footerText ?? appSettings.documentFooter} />
        </div>
      </Panel>
      {hasSigningTools ? (
        <aside className="no-print grid gap-3 lg:sticky lg:top-14">
          <Panel className="grid gap-3">
            <div className="flex flex-wrap gap-2">
              {signed?.signedPdf ? (
                <SignedPdfActions
                  documentId={signed.id}
                  sha256={signed.signedPdf.sha256}
                  detachedSignatureDocumentId={signed.signedPdf.detachedSignatureDocumentId}
                />
              ) : shareableDocs.length > 0 ? (
                <Button variant="secondary" onClick={() => setSharing(true)}>
                  <Share2 size={16} />
                  Compartilhar documento
                </Button>
              ) : null}
              <Button onClick={() => window.print()}>
                <Printer size={16} />
                Imprimir cópia em papel (sem validade digital)
              </Button>
            </div>
            <p className="text-xs text-clinical-muted">
              A impressão desta prévia não contém assinatura ICP-Brasil. Baixe o PDF assinado na
              seção de assinatura digital ou no prontuário. Para assinatura externa, salve o PDF,
              utilize o{" "}
              <a
                href="https://assinar-com.vidaas.com.br/"
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                portal oficial VIDaaS
              </a>{" "}
              e confira o resultado antes de anexá-lo ao prontuário.
            </p>
          </Panel>
          {!signed && kind === "prescription" && prescription.data && (
            <VidaasSigningPanel
              key={prescription.data.prescription.updatedAt}
              kind="prescription"
              sourceId={id}
              updatedAt={prescription.data.prescription.updatedAt}
              patientId={patientId}
              letterheadId={letterheadId ?? undefined}
            />
          )}
          {!signed && kind === "examRequest" && examRequest.data && (
            <VidaasSigningPanel
              key={examRequest.data.examRequest.updatedAt}
              kind="examRequest"
              sourceId={id}
              updatedAt={examRequest.data.examRequest.updatedAt}
              patientId={patientId}
              letterheadId={letterheadId ?? undefined}
            />
          )}
          {!signed && kind === "certificate" && certificate.data && (
            <VidaasSigningPanel
              key={certificate.data.medicalCertificate.updatedAt}
              kind="medicalCertificate"
              sourceId={id}
              updatedAt={certificate.data.medicalCertificate.updatedAt}
              patientId={patientId}
              letterheadId={letterheadId ?? undefined}
            />
          )}
        </aside>
      ) : null}
      {sharing && shareableDocs.length > 0 ? (
        <ShareSignedDocumentsDialog
          patientName={patientData.fullName}
          documents={shareableDocs}
          onClose={() => setSharing(false)}
          onPrint={() => {
            setSharing(false);
            window.print();
          }}
        />
      ) : null}
    </div>
  );
}

type HeaderSettings = Pick<
  Letterhead,
  "clinicName" | "physicianName" | "crmUf" | "clinicAddress" | "clinicPhone"
>;

export function PrintLetterhead({
  letterhead,
  fallback,
}: {
  letterhead: Letterhead | undefined;
  fallback?: HeaderSettings;
}) {
  const header = letterhead ?? fallback;
  if (!header) return null;
  return (
    <header
      className="flex items-start gap-4 border-b border-clinical-border-strong pb-4"
      style={{ borderColor: letterhead?.accentColor }}
    >
      {letterhead?.logoDataUrl ? (
        <img
          src={letterhead.logoDataUrl}
          alt="Logomarca"
          className="max-h-20 max-w-32 object-contain"
        />
      ) : (
        <span
          className={
            letterhead?.accentColor
              ? "grid size-10 shrink-0 place-items-center rounded-md text-white"
              : "grid size-10 shrink-0 place-items-center rounded-md border border-clinical-border bg-clinical-surface"
          }
          style={letterhead?.accentColor ? { backgroundColor: letterhead.accentColor } : undefined}
        >
          <PlumaMark size={30} variant={letterhead?.accentColor ? "monochrome" : "brand"} />
        </span>
      )}
      <div>
        <div
          className="font-serif text-2xl leading-tight font-medium tracking-[-0.02em] text-clinical-text"
          style={{ color: letterhead?.accentColor }}
        >
          {header.clinicName || "Pluma Health"}
        </div>
        {letterhead?.headerSubtitle && (
          <p className="text-sm text-clinical-muted">{letterhead.headerSubtitle}</p>
        )}
        <p className="mt-1 text-sm text-clinical-muted">
          {[header.physicianName || "Profissional responsável", header.crmUf]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="text-sm text-clinical-muted">
          {[header.clinicAddress, header.clinicPhone].filter(Boolean).join(" · ")}
        </p>
      </div>
    </header>
  );
}

export function PrintPatientHeader({
  patient,
}: {
  patient: Pick<
    Awaited<ReturnType<typeof getPatient>>["patient"],
    "fullName" | "dateOfBirth" | "documentId"
  >;
}) {
  return (
    <section className="border-b border-clinical-border py-4 text-sm">
      <div className="font-semibold text-clinical-text">{patient.fullName}</div>
      <p className="text-clinical-muted">
        Nascimento: {formatDate(patient.dateOfBirth)} · CPF: {formatCpf(patient.documentId)}
      </p>
    </section>
  );
}

export function PrintSignature({ footer }: { footer: string | undefined }) {
  return (
    <footer className="mt-8 break-inside-avoid border-t border-clinical-border pt-3 text-xs text-clinical-muted">
      {footer && <p className="whitespace-pre-wrap">{footer}</p>}
      <p>
        Assinatura simbólica do MVP, sem certificação ICP-Brasil. Confira o documento antes de usar.
      </p>
    </footer>
  );
}

export function PrescriptionPrint({
  prescription,
}: {
  prescription: Awaited<ReturnType<typeof getPrescription>>["prescription"];
}) {
  return (
    <section className="py-5">
      <h1 className="font-serif text-xl font-medium tracking-[-0.02em] text-clinical-text">
        Receita
      </h1>
      <div className="mt-4 grid gap-3">
        {prescription.medications.map((medication) => (
          <div key={`${medication.medicationName}-${medication.dosage}`}>
            <div className="font-medium text-clinical-text">
              {medication.medicationName} {medication.dosage}
            </div>
            <div className="text-sm text-clinical-text/80">
              {medication.route} · {medication.frequency} · {medication.duration}
            </div>
            <div className="text-sm text-clinical-text/80">Quantidade: {medication.quantity}</div>
            {medication.instructions ? (
              <p className="text-sm text-clinical-text/80">{medication.instructions}</p>
            ) : null}
          </div>
        ))}
      </div>
      {prescription.notes ? <p className="mt-4 text-sm">{prescription.notes}</p> : null}
      <p className="mt-6 text-xs text-clinical-muted">{prescription.signatureDigital}</p>
    </section>
  );
}

export function ExamRequestPrint({
  examRequest,
}: {
  examRequest: Awaited<ReturnType<typeof getExamRequest>>["examRequest"];
}) {
  return (
    <section className="py-5">
      <h1 className="font-serif text-xl font-medium tracking-[-0.02em] text-clinical-text">
        Solicitação de exames
      </h1>
      <ul className="mt-4 list-disc pl-5 text-sm text-clinical-text/85">
        {examRequest.requestedExams.map((exam) => (
          <li key={exam}>{exam}</li>
        ))}
      </ul>
      <p className="mt-4 text-sm">
        <strong>Indicação:</strong> {examRequest.clinicalIndication}
      </p>
      {examRequest.notes ? <p className="mt-2 text-sm">{examRequest.notes}</p> : null}
      <p className="mt-6 text-xs text-clinical-muted">{examRequest.signatureDigital}</p>
    </section>
  );
}

export function CertificatePrint({
  certificate,
}: {
  certificate: Awaited<ReturnType<typeof getCertificate>>["medicalCertificate"];
}) {
  return (
    <section className="py-5">
      <h1 className="font-serif text-xl font-medium tracking-[-0.02em] text-clinical-text">
        Atestado
      </h1>
      <p className="mt-3 text-sm">
        <strong>Tipo:</strong> {certificateTypeLabel(certificate.certificateType)}
      </p>
      <p className="mt-4 whitespace-pre-wrap text-sm text-clinical-text/85">{certificate.body}</p>
      {certificate.startDate ? (
        <p className="mt-4 text-sm">Data inicial: {formatDate(certificate.startDate)}</p>
      ) : null}
      {certificate.durationDays ? (
        <p className="mt-4 text-sm">Período: {certificate.durationDays} dia(s)</p>
      ) : null}
      <p className="mt-6 text-xs text-clinical-muted">{certificate.signatureDigital}</p>
    </section>
  );
}

function certificateTypeLabel(type: string): string {
  return (
    {
      attendance: "Comparecimento",
      medical_leave: "Afastamento",
      fitness: "Aptidão",
      other: "Outro",
    }[type] ?? type
  );
}

function ChartSummaryPrint({
  summary,
  safetyEntries,
}: {
  summary: Awaited<ReturnType<typeof getClinicalSummary>>["clinicalSummary"];
  safetyEntries: Awaited<ReturnType<typeof listPatientSafetyEntries>>["entries"];
}) {
  return (
    <section className="grid gap-4 py-5 text-sm">
      <h1 className="font-serif text-xl font-medium tracking-[-0.02em] text-clinical-text">
        Resumo do prontuário
      </h1>
      <PrintBlock title="Alergias estruturadas" value={labels(safetyEntries, "allergy")} />
      <PrintBlock title="Alertas estruturados" value={labels(safetyEntries, "alert")} />
      <PrintBlock title="Problemas estruturados" value={labels(safetyEntries, "problem")} />
      <PrintBlock title="Medicamentos estruturados" value={labels(safetyEntries, "medication")} />
      <PrintBlock title="Problemas ativos" value={summary.activeProblems} />
      <PrintBlock title="Medicamentos em uso" value={summary.currentMedications} />
      <PrintBlock title="História relevante" value={summary.relevantHistory} />
      <PrintBlock title="Notas importantes" value={summary.importantNotes} />
    </section>
  );
}

function PrintBlock({ title, value }: { title: string; value: string }) {
  return (
    <section>
      <h2 className="font-semibold text-clinical-text">{title}</h2>
      <p className="mt-1 whitespace-pre-wrap text-clinical-text/80">{value || "Sem registro."}</p>
    </section>
  );
}

function labels(
  entries: Awaited<ReturnType<typeof listPatientSafetyEntries>>["entries"],
  category: "allergy" | "alert" | "problem" | "medication",
): string {
  return entries
    .filter((entry) => entry.category === category && entry.status === "active")
    .map((entry) => `${entry.label}${entry.details ? ` (${entry.details})` : ""}`)
    .join(", ");
}

function formatDate(value: string): string {
  const [date] = value.split("T");
  const parts = date?.split("-");
  return parts?.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : value;
}

function formatCpf(value: string): string {
  const digits = value.replace(/\D/gu, "").slice(0, 11);
  return digits
    .replace(/^(\d{3})(\d)/u, "$1.$2")
    .replace(/^(\d{3})\.(\d{3})(\d)/u, "$1.$2.$3")
    .replace(/^(\d{3})\.(\d{3})\.(\d{3})(\d)/u, "$1.$2.$3-$4");
}
