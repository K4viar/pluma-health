import { activeSignedDocument } from "@pluma/client-runtime/operations";
import type {
  DocumentOutput,
  DocumentOutputInput,
} from "@pluma/contracts/clinical/document-review";
import type { Letterhead } from "@pluma/contracts/clinical/encounter-documents";
import { SignedPdfActions } from "./signed-pdf-actions";
import { VidaasSigningPanel } from "./vidaas-signing-panel";
import { DocumentDeliveryToggle } from "./patient-detail/record-list";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { getSession } from "../lib/api";
import { keyedJsonItems, PlumaMark } from "@pluma/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  getAppSettings,
  getCertificate,
  getClinicalSummary,
  getExamRequest,
  getPatient,
  getPrescription,
  getDocumentOutput,
  listPatientSafetyEntries,
  listPatientDocuments,
  queryKeys,
} from "../lib/api";
import { Button, EmptyState, Panel } from "../components/ui/primitives";
import { DocumentSkeleton, ErrorNotice } from "./ui-feedback";
import { useAccessScope } from "../lib/access-scope";
import { clientRuntime } from "../connection/runtime";

type PrintKind = "prescription" | "examRequest" | "certificate" | "chartSummary";
type FormalKind = Exclude<PrintKind, "chartSummary">;
type ApprovedOutput = Exclude<DocumentOutput, { status: "blocked" }>;

export function PrintPage({ kind, id }: { kind: PrintKind; id: string }) {
  const { epoch, blocked } = useAccessScope();
  if (blocked || clientRuntime.http.accessEpoch() !== epoch)
    return (
      <EmptyState>
        <p role="alert">Acesso indisponível para impressão.</p>
        <p>
          A sessão ou o cofre mudou desde que este documento foi aberto. Volte ao prontuário e abra
          a impressão novamente; nada foi impresso.
        </p>
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Recarregar a página
        </Button>
      </EmptyState>
    );
  return kind === "chartSummary" ? (
    <ChartSummaryPage key={id + epoch} id={id} />
  ) : (
    <FormalPrintPage key={JSON.stringify([kind, id, epoch])} kind={kind} id={id} epoch={epoch} />
  );
}

async function readSource(kind: FormalKind, id: string) {
  if (kind === "prescription") return (await getPrescription(id)).prescription;
  if (kind === "examRequest") return (await getExamRequest(id)).examRequest;
  return (await getCertificate(id)).medicalCertificate;
}

function OutputDocument({ output, paper }: { output: ApprovedOutput; paper: boolean }) {
  return (
    <div style={output.marginMm ? { padding: `${output.marginMm}mm` } : undefined}>
      {output.logoDataUrl && (
        <img
          src={output.logoDataUrl}
          alt="Logomarca do timbrado revisado"
          className="max-h-20 max-w-32 object-contain mb-4"
        />
      )}
      <h1 className="font-serif text-xl font-semibold text-clinical-text">{output.title}</h1>
      <p className="mt-4 whitespace-pre-wrap break-words text-sm">{output.text}</p>
      {paper ? (
        <footer className="mt-8 break-inside-avoid border-t border-clinical-border pt-3 text-xs">
          Documento em papel sem assinatura digital. É necessária a assinatura manuscrita do
          profissional identificado.
        </footer>
      ) : (
        <p className="mt-4 font-semibold text-sm">
          Prévia sem validade digital. Não entregar ou dispensar.
        </p>
      )}
    </div>
  );
}

function printWithGrant(output: ApprovedOutput, setGrant: (grant: ApprovedOutput | null) => void) {
  flushSync(() => setGrant(output));
  try {
    window.print();
  } finally {
    flushSync(() => setGrant(null));
  }
}

function FormalPrintPage({ kind, id, epoch }: { kind: FormalKind; id: string; epoch: number }) {
  const sourceKind = kind === "certificate" ? "medicalCertificate" : kind;
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canWrite = roleHasPermission(session.data?.user?.role ?? "viewer", "clinical:write");
  const sourceQuery = useQuery({
    queryKey: queryKeys.print(kind, id),
    queryFn: () => readSource(kind, id),
    refetchOnMount: "always",
  });
  const source = sourceQuery.data;
  const patientId = source?.patientId ?? "";
  const input: DocumentOutputInput | undefined = source?.sourceHead
    ? { kind: sourceKind, sourceId: id, patientId, expectedSourceHead: source.sourceHead }
    : undefined;
  const output = useQuery({
    queryKey: [...queryKeys.print("document-output", id), input?.expectedSourceHead ?? ""],
    enabled: !!input,
    queryFn: () => getDocumentOutput(input!),
    refetchOnMount: "always",
    retry: false,
  });
  const archives = useQuery({
    queryKey: queryKeys.patientDocuments(patientId),
    queryFn: () => listPatientDocuments(patientId),
    enabled: !!patientId,
    refetchOnMount: "always",
    retry: false,
  });
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [grant, setGrant] = useState<ApprovedOutput | null>(null);
  const print = useMutation({
    mutationFn: async (selection: ApprovedOutput) => {
      if (selection.status !== "paper" || !input)
        throw new Error("Esta modalidade não autoriza impressão.");
      const original = await listPatientDocuments(selection.patientId);
      if (
        activeSignedDocument(
          original.patientDocuments,
          selection.patientId,
          sourceKind,
          id,
          selection.sourceHead,
        )
      ) {
        void archives.refetch();
        throw new Error("Há um original assinado. Utilize o arquivo arquivado.");
      }
      const fresh = await getDocumentOutput(input);
      if (
        fresh.status !== "paper" ||
        JSON.stringify(fresh) !== JSON.stringify(selection) ||
        !mounted.current ||
        clientRuntime.http.accessEpoch() !== epoch
      ) {
        void sourceQuery.refetch();
        void output.refetch();
        throw new Error("A revisão ou o acesso mudou. Confira novamente antes de imprimir.");
      }
      printWithGrant(fresh, setGrant);
    },
  });

  const outputReady =
    sourceQuery.isSuccess &&
    !sourceQuery.isFetching &&
    (!input || (output.isSuccess && !output.isFetching));
  const ready = outputReady && archives.isSuccess && !archives.isFetching;
  const selected = outputReady ? output.data : undefined;
  const archived =
    archives.isSuccess && !archives.isFetching
      ? archives.data.patientDocuments.filter(
          (doc) =>
            doc.patientId === patientId &&
            doc.signedPdf?.sourceKind === sourceKind &&
            doc.signedPdf.sourceId === id,
        )
      : [];
  const current = source?.sourceHead
    ? activeSignedDocument(
        archives.data?.patientDocuments ?? [],
        patientId,
        sourceKind,
        id,
        source.sourceHead,
      )
    : undefined;
  const currentArchived = archived.filter((document) => document.id === current?.id);
  const historicalArchived = archived.filter((document) => document.id !== current?.id);

  return (
    <>
      <div className="no-print mx-auto grid max-w-6xl items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Panel className="print-surface bg-white shadow-none">
          {!ready && !sourceQuery.isError && !archives.isError && !output.isError && (
            <DocumentSkeleton label="Conferindo a revisão documental" />
          )}
          {(sourceQuery.isError || archives.isError || output.isError) && (
            <EmptyState>
              <p role="alert">
                Não foi possível conferir todos os dados da revisão. A entrega foi bloqueada.
              </p>
              <Button
                className="mt-3"
                variant="secondary"
                onClick={() => {
                  void sourceQuery.refetch();
                  if (input) void output.refetch();
                  if (patientId) void archives.refetch();
                }}
              >
                Tentar novamente
              </Button>
            </EmptyState>
          )}
          {ready && (!input || selected?.status === "blocked") && (
            <section>
              <h1 className="font-serif text-xl font-semibold">
                Registro clínico — não dispensável
              </h1>
              <p role="alert" className="mt-3 text-sm">
                {selected?.status === "blocked"
                  ? selected.reason
                  : "Autoria ou revisão documental não confirmada. Consulte o prontuário."}
              </p>
              <p className="mt-3 text-sm text-clinical-muted">
                Para entregar o documento ao paciente, complete e confirme seu perfil profissional
                (CRM/UF, especialidade e identificação) e revise o documento no prontuário.
              </p>
              <a
                href="/settings"
                className="mt-3 inline-flex min-h-11 items-center rounded-md border border-clinical-border-strong px-3 text-sm font-medium text-clinical-text"
              >
                Completar perfil profissional
              </a>
            </section>
          )}
          {selected && selected.status !== "blocked" && (
            <OutputDocument output={selected} paper={selected.status === "paper"} />
          )}
        </Panel>
        <aside className="grid gap-3 lg:sticky lg:top-14">
          {ready && selected?.status === "paper" && !current && (
            <Panel className="grid gap-3">
              <h2 className="font-semibold">Ação atual</h2>
              <Button disabled={print.isPending} onClick={() => print.mutate(selected)}>
                <Printer size={16} /> Imprimir cópia em papel (sem validade digital)
              </Button>
              <p className="text-sm text-clinical-muted">
                Confira a versão e obtenha a assinatura manuscrita do profissional identificado. A
                impressão não constitui assinatura digital nem confirma entrega ao paciente.
              </p>
              {print.error && <p role="alert">{print.error.message}</p>}
            </Panel>
          )}
          {ready &&
            selected?.status !== "blocked" &&
            source &&
            source.issue &&
            source.issue.mode !== "clinical_record" && (
              <Panel className="grid gap-2">
                <h2 className="font-semibold">Entrega ao paciente</h2>
                <p className="text-xs text-clinical-muted">
                  Imprimir, baixar ou copiar o documento não registra entrega. Confirme abaixo
                  apenas após entregar efetivamente ao paciente.
                </p>
                <DocumentDeliveryToggle
                  documentType={sourceKind}
                  documentId={source.id}
                  patientId={source.patientId}
                  sourceHead={source.sourceHead}
                  issue={source.issue}
                  deliveredAt={source.deliveredAt}
                  canWrite={canWrite}
                  onUpdated={() => sourceQuery.refetch()}
                />
              </Panel>
            )}
          {!archives.isError &&
            selected?.status === "electronic_candidate" &&
            selected.signingEligible &&
            !current &&
            source && (
              <VidaasSigningPanel
                kind={sourceKind}
                sourceId={id}
                sourceHead={selected.sourceHead}
                updatedAt={selected.sourceUpdatedAt}
                patientId={patientId}
              />
            )}
          {selected?.status === "electronic_candidate" && !selected.signingEligible && !current && (
            <Panel>
              <p className="text-sm">
                A emissão eletrônica precisa ser assinada pelo autor autorizado desta revisão.
                Confira o perfil e a revisão antes de assinar.
              </p>
            </Panel>
          )}
          {currentArchived.map(
            (document) =>
              document.signedPdf && (
                <Panel key={document.id} className="grid gap-2">
                  <h2 className="font-semibold">Original assinado atual</h2>
                  <SignedPdfActions
                    documentId={document.id}
                    sha256={document.signedPdf.sha256}
                    patientId={document.patientId}
                    sourceHead={document.signedPdf.sourceHead}
                    detachedSignatureDocumentId={document.signedPdf.detachedSignatureDocumentId}
                    detachedSignature={document.signedPdf.detachedSignature}
                    historical={selected?.status !== "electronic_candidate"}
                  />
                </Panel>
              ),
          )}
          {historicalArchived.length > 0 && (
            <details className="grid gap-3 rounded-lg border border-clinical-border p-3">
              <summary className="min-h-10 cursor-pointer rounded-sm py-2 font-medium text-clinical-primary focus-visible:outline-2 focus-visible:outline-clinical-primary">
                Versões assinadas anteriores ({historicalArchived.length})
              </summary>
              <div className="mt-3 grid gap-3">
                {historicalArchived.map(
                  (document) =>
                    document.signedPdf && (
                      <Panel key={document.id} className="grid gap-2">
                        <h2 className="font-semibold">Original histórico</h2>
                        <SignedPdfActions
                          documentId={document.id}
                          sha256={document.signedPdf.sha256}
                          patientId={document.patientId}
                          sourceHead={document.signedPdf.sourceHead}
                          detachedSignatureDocumentId={
                            document.signedPdf.detachedSignatureDocumentId
                          }
                          detachedSignature={document.signedPdf.detachedSignature}
                          historical
                        />
                      </Panel>
                    ),
                )}
              </div>
            </details>
          )}
        </aside>
      </div>
      <div className="hidden print:block">
        {grant ? (
          <OutputDocument output={grant} paper />
        ) : (
          <p>Documento não autorizado para esta impressão.</p>
        )}
      </div>
    </>
  );
}

function ChartSummaryPage({ id }: { id: string }) {
  const settings = useQuery({ queryKey: queryKeys.appSettings, queryFn: getAppSettings });
  const patient = useQuery({
    queryKey: queryKeys.print("patient", id),
    queryFn: () => getPatient(id),
  });
  const summary = useQuery({
    queryKey: queryKeys.print("summary", id),
    queryFn: () => getClinicalSummary(id),
  });
  const safety = useQuery({
    queryKey: queryKeys.print("safety", id),
    queryFn: () => listPatientSafetyEntries(id),
  });
  if (settings.isError || patient.isError || summary.isError || safety.isError)
    return (
      <div className="mx-auto max-w-3xl">
        <ErrorNotice
          error={settings.error ?? patient.error ?? summary.error ?? safety.error}
          message="Não foi possível carregar o resumo do prontuário. Nada foi impresso."
          onRetry={() => {
            void settings.refetch();
            void patient.refetch();
            void summary.refetch();
            void safety.refetch();
          }}
        />
      </div>
    );
  if (!settings.data || !patient.data || !summary.data || !safety.data)
    return (
      <Panel className="mx-auto max-w-3xl">
        <DocumentSkeleton label="Preparando resumo do prontuário" />
      </Panel>
    );
  return (
    <Panel className="print-surface mx-auto max-w-3xl">
      <Button className="no-print mb-3" onClick={() => window.print()}>
        <Printer size={16} /> Imprimir cópia interna do prontuário
      </Button>
      <p className="text-xs">Registro clínico interno. Não constitui documento para dispensação.</p>
      <PrintLetterhead letterhead={undefined} fallback={settings.data} />
      <PrintPatientHeader patient={patient.data.patient} />
      <ChartSummaryPrint
        summary={summary.data.clinicalSummary}
        safetyEntries={safety.data.entries}
      />
    </Panel>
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
        {keyedJsonItems(prescription.medications).map(({ item: medication, key }) => (
          <div key={key}>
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
      <PrintBlock
        title="Alergias estruturadas"
        value={labels(safetyEntries, "allergy")}
        keepEmpty
      />
      <PrintBlock title="Alertas estruturados" value={labels(safetyEntries, "alert")} keepEmpty />
      <PrintBlock title="Problemas estruturados" value={labels(safetyEntries, "problem")} />
      <PrintBlock title="Medicamentos estruturados" value={labels(safetyEntries, "medication")} />
      <PrintBlock title="Problemas ativos" value={summary.activeProblems} />
      <PrintBlock title="Medicamentos em uso" value={summary.currentMedications} />
      <PrintBlock title="História relevante" value={summary.relevantHistory} />
      <PrintBlock title="Notas importantes" value={summary.importantNotes} />
    </section>
  );
}

function PrintBlock({
  title,
  value,
  keepEmpty = false,
}: {
  title: string;
  value: string;
  keepEmpty?: boolean;
}) {
  if (!value && !keepEmpty) return null;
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
