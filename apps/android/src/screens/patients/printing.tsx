import { activeSignedDocument } from "@pluma/client-runtime/operations";
import type {
  DocumentOutput,
  DocumentOutputInput,
} from "@pluma/contracts/clinical/document-review";
import type { PatientDocument } from "@pluma/contracts/patient-document";
import {
  saveArchivedSignedPdf,
  cancelPatientFiles,
  type OriginalExportResult,
} from "../../patient-files";
import { useClinicalAlert } from "../../clinical-alert";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { formatUserError } from "@pluma/shared/errors";
import { formatDate, formatDateTime } from "@pluma/shared/patient-display";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type {
  DeliverableDocumentType,
  RecordDocumentDeliveryInput,
} from "@pluma/contracts/clinical/document-delivery";
import type { DocumentIssueSnapshot } from "@pluma/contracts/clinical/document-issue";
import type { Hub } from "../../hub";
import type { Route, ScreenProps } from "../../navigation";
import { Action, ActionRow, Badge, Field, Message, Screen, Section } from "../../ui";
import { printColors } from "@pluma/design-tokens";
import { nativeCapturePrint } from "./capture";
import { ClinicalSigning } from "./signing";
import { categoryLabels } from "./overview";
import { summaryFields } from "@pluma/client-runtime/summary-draft";

type Kind = Extract<Route, { name: "print" }>["kind"];
type FormalKind = Exclude<Kind, "chartSummary">;
type ApprovedOutput = Exclude<DocumentOutput, { status: "blocked" }>;
const titles = {
  prescription: "Receita",
  examRequest: "Solicitação de exames",
  certificate: "Atestado",
  chartSummary: "Resumo do prontuário",
};
async function readSource(hub: Hub, kind: FormalKind, id: string) {
  if (kind === "prescription") return (await hub.prescriptions.getPrescription(id)).prescription;
  if (kind === "examRequest") return (await hub.documents.getExamRequest(id)).examRequest;
  return (await hub.documents.getCertificate(id)).medicalCertificate;
}
function TextPreview({ text }: { text: string }) {
  return (
    <View
      style={{
        backgroundColor: printColors.bg,
        borderColor: printColors.border,
        borderWidth: 1,
        padding: 20,
        minHeight: 300,
      }}
    >
      <Text style={{ color: printColors.text, fontSize: 13, lineHeight: 20 }}>{text}</Text>
    </View>
  );
}
export function PrintScreen(props: ScreenProps & { kind: Kind; id: string }) {
  const { hub, kind, id, user, back } = props,
    epoch = hub.http.accessEpoch();
  if (epoch === null || !roleHasPermission(user.role, "records:read"))
    return (
      <Screen title={titles[kind]} icon="printer">
        <Action variant="secondary" label="Voltar" onPress={back} />
        <Message error>Acesso indisponível.</Message>
      </Screen>
    );
  return kind === "chartSummary" ? (
    <ChartSummaryScreen key={id + epoch} {...props} />
  ) : (
    <FormalPrintScreen
      key={JSON.stringify([epoch, kind, id])}
      {...props}
      kind={kind}
      epoch={epoch}
    />
  );
}
function FormalPrintScreen({
  hub,
  user,
  back,
  kind,
  id,
  epoch,
}: ScreenProps & { kind: FormalKind; id: string; epoch: number }) {
  const showAlert = useClinicalAlert();
  const sourceKind = kind === "certificate" ? "medicalCertificate" : kind;
  const sourceQuery = useQuery({
    queryKey: ["print", kind, id],
    queryFn: () => readSource(hub, kind, id),
    refetchOnMount: "always",
  });
  const source = sourceQuery.data,
    patientId = source?.patientId ?? "";
  const input: DocumentOutputInput | undefined = source?.sourceHead
    ? { kind: sourceKind, sourceId: id, patientId, expectedSourceHead: source.sourceHead }
    : undefined;
  const output = useQuery({
    queryKey: ["print", kind, id, "document-output", input?.expectedSourceHead ?? ""],
    queryFn: () => hub.documents.getDocumentOutput(input!),
    enabled: !!input,
    refetchOnMount: "always",
    retry: false,
  });
  const archives = useQuery({
    queryKey: ["chart", patientId, "documents"],
    queryFn: () => hub.documents.listPatientDocuments(patientId),
    enabled: !!patientId,
    refetchOnMount: "always",
    retry: false,
  });
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      nativeCapturePrint.cancelPrint();
    };
  }, []);
  const print = useMutation({
    mutationFn: async (selection: ApprovedOutput) => {
      if (selection.status !== "paper" || !input)
        throw new Error("Esta modalidade não autoriza impressão.");
      const original = await hub.documents.listPatientDocuments(patientId);
      if (
        activeSignedDocument(
          original.patientDocuments,
          patientId,
          sourceKind,
          id,
          selection.sourceHead,
        )
      ) {
        void archives.refetch();
        throw new Error("Há um original assinado. Utilize o arquivo arquivado.");
      }
      const fresh = await hub.documents.getDocumentOutput(input);
      if (
        fresh.status !== "paper" ||
        JSON.stringify(fresh) !== JSON.stringify(selection) ||
        !mounted.current ||
        hub.http.accessEpoch() !== epoch
      ) {
        void sourceQuery.refetch();
        void output.refetch();
        throw new Error("A revisão ou o acesso mudou. Confira novamente antes de imprimir.");
      }
      return nativeCapturePrint.print(
        fresh.title,
        fresh.title +
          "\n\n" +
          fresh.text +
          "\n\nDocumento em papel sem assinatura digital. É necessária a assinatura manuscrita do profissional identificado.",
      );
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
  return (
    <Screen title={titles[kind]} icon="printer">
      <Action icon="arrow-left" label="Voltar" variant="ghost" onPress={back} />
      {!ready && !sourceQuery.isError && !output.isError && !archives.isError && (
        <Message activity="load">Conferindo a revisão documental…</Message>
      )}
      {(sourceQuery.isError || output.isError || archives.isError) && (
        <>
          <Message error>
            Não foi possível conferir todos os dados da revisão. A entrega foi bloqueada.
          </Message>
          <Action
            label="Tentar novamente"
            onPress={() => {
              void sourceQuery.refetch();
              if (input) void output.refetch();
              if (patientId) void archives.refetch();
            }}
          />
        </>
      )}
      {ready && (!input || selected?.status === "blocked") && (
        <Section title="Registro clínico — não dispensável">
          <Message error>
            {selected?.status === "blocked"
              ? selected.reason
              : "Autoria ou revisão documental não confirmada. Consulte o prontuário."}
          </Message>
        </Section>
      )}
      {selected && selected.status !== "blocked" && (
        <Section title={selected.title} icon="file-text">
          {selected.status === "electronic_candidate" && (
            <Message error>Prévia sem validade digital. Não entregar ou dispensar.</Message>
          )}
          <TextPreview text={selected.text} />
          {ready && selected.status === "paper" && !current && (
            <>
              <Message muted>
                Documento em papel sem assinatura digital. É necessária a assinatura manuscrita do
                profissional identificado.
              </Message>
              <Action
                label={
                  print.isPending ? "Imprimindo…" : "Imprimir cópia em papel (sem validade digital)"
                }
                loading={print.isPending}
                disabled={print.isPending}
                onPress={() =>
                  showAlert(
                    "Imprimir revisão aprovada?",
                    "Confira o destino. É necessária a assinatura manuscrita.",
                    [
                      { text: "Cancelar", style: "cancel" },
                      { text: "Imprimir", onPress: () => print.mutate(selected) },
                    ],
                  )
                }
              />
            </>
          )}
          {print.error && <Message error>{formatUserError(print.error)}</Message>}
        </Section>
      )}
      {archived.map(
        (document) =>
          document.signedPdf && (
            <ArchivedOriginal
              key={document.id + document.signedPdf.sha256}
              hub={hub}
              patientId={patientId}
              document={document}
              historical={
                document.id !== current?.id || selected?.status !== "electronic_candidate"
              }
            />
          ),
      )}
      {!archives.isError &&
        selected?.status === "electronic_candidate" &&
        selected.signingEligible &&
        !current &&
        roleHasPermission(user.role, "clinical:write") && (
          <ClinicalSigning
            hub={hub}
            kind={sourceKind}
            id={id}
            sourceHead={selected.sourceHead}
            updatedAt={selected.sourceUpdatedAt}
            patientId={patientId}
          />
        )}
      {selected?.status === "electronic_candidate" && !selected.signingEligible && !current && (
        <Message muted>
          A emissão eletrônica precisa ser assinada pelo autor autorizado desta revisão.
        </Message>
      )}
      {ready &&
        selected?.status !== "blocked" &&
        source &&
        source.issue &&
        source.issue.mode !== "clinical_record" && (
          <DocumentDeliverySection
            hub={hub}
            epoch={epoch}
            canWrite={roleHasPermission(user.role, "clinical:write")}
            patientId={patientId}
            documentType={sourceKind}
            documentId={id}
            sourceHead={source.sourceHead}
            issue={source.issue}
            signedOriginal={current}
            legacyDeliveredAt={source.deliveredAt}
          />
        )}
    </Screen>
  );
}

export function DocumentDeliverySection({
  hub,
  epoch,
  canWrite,
  patientId,
  documentType,
  documentId,
  sourceHead,
  issue,
  signedOriginal,
  legacyDeliveredAt,
}: {
  hub: Hub;
  epoch: number;
  canWrite: boolean;
  patientId: string;
  documentType: DeliverableDocumentType;
  documentId: string;
  sourceHead?: string | undefined;
  issue: DocumentIssueSnapshot;
  signedOriginal?: PatientDocument | undefined;
  legacyDeliveredAt?: string | null | undefined;
}) {
  const queryClient = useQueryClient();
  const mounted = useRef(false);
  const confirmRequestIdRef = useRef<{ key: string; id: string } | null>(null);
  const withdrawRequestIdRef = useRef<{ key: string; id: string } | null>(null);
  const [note, setNote] = useState("");
  const [withdrawReason, setWithdrawReason] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const deliveries = useQuery({
    queryKey: ["document-deliveries", patientId, documentType, documentId],
    queryFn: ({ signal }) =>
      hub.documents.listDocumentDeliveries({ patientId, documentType, documentId }, signal),
    enabled: Boolean(patientId),
    refetchOnMount: "always",
    retry: false,
  });

  const mutation = useMutation({
    mutationFn: async (payload: RecordDocumentDeliveryInput) => {
      if (!mounted.current || hub.http.accessEpoch() !== epoch) {
        throw new Error("O acesso ao prontuário mudou. Reabra o documento.");
      }
      const result = await hub.documents.recordDocumentDelivery(payload);
      return {
        result,
        stale: !mounted.current || hub.http.accessEpoch() !== epoch,
      };
    },
    onSuccess: async ({ result, stale }) => {
      if (stale) return;
      if (result.delivery.status === "confirmed") {
        confirmRequestIdRef.current = null;
        setNote("");
      } else {
        withdrawRequestIdRef.current = null;
        setWithdrawing(false);
        setWithdrawReason("");
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["document-deliveries"] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
      ]);
    },
  });

  if (deliveries.isError) {
    return (
      <Section title="Entrega ao paciente" icon="check">
        <Message error>
          Não foi possível confirmar o estado de entrega. Nenhuma entrega foi considerada ausente.
        </Message>
        <Action
          label="Recarregar entrega"
          secondary
          onPress={() => {
            void deliveries.refetch();
          }}
        />
      </Section>
    );
  }
  if (deliveries.isPending) {
    return (
      <Section title="Entrega ao paciente" icon="check">
        <Message activity="load">Conferindo estado de entrega…</Message>
      </Section>
    );
  }

  const rows = deliveries.data.deliveries.filter(
    (entry) =>
      entry.patientId === patientId &&
      entry.documentType === documentType &&
      entry.documentId === documentId,
  );
  const currentConfirmed = rows.find(
    (entry) => entry.currentRevision && entry.status === "confirmed",
  );
  const history = rows.filter((entry) => entry.id !== currentConfirmed?.id);
  const verifiedSigned =
    issue.mode === "electronic_candidate" &&
    signedOriginal?.signedPdf &&
    signedOriginal.signedPdf.issueReviewDigest === issue.reviewDigest &&
    (signedOriginal.signedPdf.provider !== "serpro" ||
      Boolean(signedOriginal.signedPdf.detachedSignature))
      ? signedOriginal
      : undefined;

  return (
    <Section title="Entrega ao paciente" icon="check">
      <Message muted>
        Imprimir, salvar ou copiar o documento não registra entrega. Confirme abaixo apenas após
        entregar efetivamente ao paciente.
      </Message>
      {currentConfirmed ? (
        <>
          <Badge tone="green">
            Entregue em {formatDateTime(currentConfirmed.confirmedAt)} ·{" "}
            {currentConfirmed.channel === "electronic_signed_original"
              ? "Original assinado"
              : "Papel assinado"}
          </Badge>
          <Message muted>Confirmado por {currentConfirmed.confirmedByName}.</Message>
          {currentConfirmed.note ? <Message muted>{currentConfirmed.note}</Message> : null}
          {canWrite && !withdrawing ? (
            <Action
              label="Retirar confirmação de entrega"
              secondary
              disabled={mutation.isPending}
              onPress={() => {
                withdrawRequestIdRef.current = null;
                setWithdrawing(true);
              }}
            />
          ) : null}
          {canWrite && withdrawing ? (
            <>
              <Field
                label="Motivo da retirada"
                placeholder="Mínimo 3 caracteres"
                value={withdrawReason}
                onChangeText={setWithdrawReason}
              />
              <ActionRow>
                <Action
                  label={mutation.isPending ? "Retirando…" : "Confirmar retirada"}
                  loading={mutation.isPending}
                  disabled={mutation.isPending || withdrawReason.trim().length < 3}
                  onPress={() => {
                    const trimmedReason = withdrawReason.trim();
                    const intentKey = JSON.stringify({
                      patientId,
                      documentType,
                      documentId,
                      deliveryId: currentConfirmed.id,
                      expectedUpdatedAt: currentConfirmed.updatedAt,
                      reason: trimmedReason,
                    });
                    const requestId =
                      withdrawRequestIdRef.current?.key === intentKey
                        ? withdrawRequestIdRef.current.id
                        : hub.newRequestId();
                    withdrawRequestIdRef.current = { key: intentKey, id: requestId };
                    mutation.mutate({
                      action: "withdraw",
                      requestId,
                      patientId,
                      documentType,
                      documentId,
                      deliveryId: currentConfirmed.id,
                      expectedUpdatedAt: currentConfirmed.updatedAt,
                      reason: trimmedReason,
                    });
                  }}
                />
                <Action
                  label="Cancelar"
                  secondary
                  disabled={mutation.isPending}
                  onPress={() => {
                    setWithdrawing(false);
                    setWithdrawReason("");
                  }}
                />
              </ActionRow>
            </>
          ) : null}
        </>
      ) : issue.mode === "electronic_candidate" && !verifiedSigned ? (
        <Badge tone="amber">Aguardando PDF original assinado e verificado para entrega</Badge>
      ) : canWrite && sourceHead && issue.identity.kind === "complete" ? (
        <>
          <Field
            label="Observação da entrega (opcional)"
            placeholder="Ex.: entregue em mãos ao paciente"
            value={note}
            onChangeText={setNote}
          />
          <Action
            label={
              mutation.isPending
                ? "Confirmando entrega…"
                : issue.mode === "electronic_candidate"
                  ? "Confirmar entrega do original assinado"
                  : "Confirmar entrega em papel"
            }
            loading={mutation.isPending}
            disabled={mutation.isPending}
            onPress={() => {
              const trimmedNote = note.trim();
              const intentKey = JSON.stringify({
                patientId,
                documentType,
                documentId,
                expectedSourceHead: sourceHead,
                channel: issue.mode === "paper" ? "paper_handover" : "electronic_signed_original",
                signedOriginalId: verifiedSigned?.id ?? null,
                signedOriginalSha256: verifiedSigned?.signedPdf?.sha256 ?? null,
                detachedId: verifiedSigned?.signedPdf?.detachedSignature?.id ?? null,
                detachedSha256: verifiedSigned?.signedPdf?.detachedSignature?.sha256 ?? null,
                note: trimmedNote,
              });
              const requestId =
                confirmRequestIdRef.current?.key === intentKey
                  ? confirmRequestIdRef.current.id
                  : hub.newRequestId();
              confirmRequestIdRef.current = { key: intentKey, id: requestId };
              const payload: RecordDocumentDeliveryInput =
                issue.mode === "paper"
                  ? {
                      action: "confirm",
                      requestId,
                      patientId,
                      documentType,
                      documentId,
                      expectedSourceHead: sourceHead,
                      channel: "paper_handover",
                      ...(trimmedNote ? { note: trimmedNote } : {}),
                    }
                  : {
                      action: "confirm",
                      requestId,
                      patientId,
                      documentType,
                      documentId,
                      expectedSourceHead: sourceHead,
                      channel: "electronic_signed_original",
                      signedOriginal: {
                        documentId: verifiedSigned!.id,
                        sha256: verifiedSigned!.signedPdf!.sha256,
                        ...(verifiedSigned!.signedPdf!.detachedSignature
                          ? {
                              detachedSignatureDocumentId:
                                verifiedSigned!.signedPdf!.detachedSignature.id,
                              detachedSignatureSha256:
                                verifiedSigned!.signedPdf!.detachedSignature.sha256,
                            }
                          : {}),
                      },
                      ...(trimmedNote ? { note: trimmedNote } : {}),
                    };
              mutation.mutate(payload);
            }}
          />
        </>
      ) : (
        <Message muted>Entrega não confirmada.</Message>
      )}
      {!currentConfirmed && legacyDeliveredAt ? (
        <Message muted>
          Registro histórico anterior ({formatDate(legacyDeliveredAt)}) sem recibo estruturado.
        </Message>
      ) : null}
      {mutation.error ? <Message error>{formatUserError(mutation.error)}</Message> : null}
      {history.length > 0 ? (
        <Section subtle title={`Histórico de entregas (${history.length})`}>
          {history.map((entry) => (
            <Message key={entry.id} muted>
              {entry.channel === "electronic_signed_original"
                ? "Original assinado"
                : "Papel assinado"}{" "}
              · {formatDateTime(entry.confirmedAt)} · {entry.confirmedByName}
              {!entry.currentRevision ? " · revisão anterior" : ""}
              {entry.withdrawal
                ? ` · retirado em ${formatDateTime(entry.withdrawal.withdrawnAt)} por ${entry.withdrawal.withdrawnByName} (${entry.withdrawal.reason})`
                : ""}
            </Message>
          ))}
        </Section>
      ) : null}
    </Section>
  );
}
function ArchivedOriginal({
  hub,
  patientId,
  document,
  historical,
}: {
  hub: Hub;
  patientId: string;
  document: PatientDocument;
  historical: boolean;
}) {
  const showAlert = useClinicalAlert();
  const mounted = useRef(false),
    inFlight = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (inFlight.current) cancelPatientFiles();
    };
  }, []);
  const save = useMutation({
    mutationFn: async (resume: Extract<OriginalExportResult, object> | undefined) => {
      if (!document.signedPdf || !mounted.current)
        throw new Error("O original não está disponível.");
      inFlight.current = true;
      return saveArchivedSignedPdf(
        {
          documents: hub.documents,
          fileTransferDeadline: () => hub.fileTransferDeadline(),
          http: { accessEpoch: () => (mounted.current ? hub.http.accessEpoch() : null) },
        },
        patientId,
        document.id,
        document.signedPdf.sha256,
        !historical,
        resume,
      ).finally(() => {
        inFlight.current = false;
      });
    },
  });
  return (
    <Section title={historical ? "Original histórico" : "Original assinado"}>
      {historical && (
        <Message muted>Arquivo histórico. Não utilize como nova emissão revisada.</Message>
      )}
      <Message>
        {document.signedPdf?.detachedSignatureDocumentId
          ? "Assinatura destacada: entregue os dois arquivos PDF e P7S juntos."
          : "Envie somente o original para preservar a assinatura."}
      </Message>
      <Action
        label={
          typeof save.data === "object"
            ? "Salvar P7S faltante"
            : document.signedPdf?.detachedSignatureDocumentId
              ? "Salvar PDF e P7S"
              : historical
                ? "Salvar PDF histórico"
                : "Salvar PDF assinado para compartilhar"
        }
        loading={save.isPending}
        disabled={save.isPending}
        onPress={() =>
          showAlert("Salvar arquivo original?", "Confira o destino. O arquivo sairá do cofre.", [
            { text: "Cancelar", style: "cancel" },
            {
              text: "Salvar",
              onPress: () => save.mutate(typeof save.data === "object" ? save.data : undefined),
            },
          ])
        }
      />
      {typeof save.data === "object" && (
        <Message error>PDF salvo, P7S não salvo. O par está incompleto.</Message>
      )}
      {save.error && <Message error>{formatUserError(save.error)}</Message>}
    </Section>
  );
}
function ChartSummaryScreen({ hub, id, back }: ScreenProps & { id: string }) {
  const query = useQuery({
    queryKey: ["print", "chartSummary", id],
    queryFn: async () => {
      const [{ clinicalSummary }, { entries }, { patient }] = await Promise.all([
        hub.records.getClinicalSummary(id),
        hub.records.listPatientSafetyEntries(id),
        hub.patients.getPatient(id),
      ]);
      if (patient.id !== id) throw new Error("O resumo pertence a outro prontuário.");
      return [
        patient.fullName,
        "Nascimento: " + formatDate(patient.dateOfBirth),
        formatDateTime(clinicalSummary.updatedAt),
        ...summaryFields.map(
          ([field, label]) => clinicalSummary[field] && label + "\n" + clinicalSummary[field],
        ),
        ...entries
          .filter((entry) => entry.status === "active")
          .map(
            (entry) =>
              categoryLabels[entry.category] +
              ": " +
              entry.label +
              (entry.details ? "\n" + entry.details : ""),
          ),
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  });
  useEffect(() => () => nativeCapturePrint.cancelPrint(), []);
  const print = useMutation({
    mutationFn: (text: string) =>
      nativeCapturePrint.print(
        titles.chartSummary,
        "Registro clínico interno. Não constitui documento para dispensação.\n\n" + text,
      ),
  });
  return (
    <Screen title={titles.chartSummary} icon="printer">
      <Action variant="secondary" label="Voltar" icon="arrow-left" onPress={back} />
      {query.isPending && <Message activity="load">Preparando resumo…</Message>}
      {query.error && <Message error>{formatUserError(query.error)}</Message>}
      {query.data && (
        <Section title="Cópia interna do prontuário">
          <TextPreview text={query.data} />
          <Action
            label={print.isPending ? "Imprimindo…" : "Imprimir cópia interna do prontuário"}
            loading={print.isPending}
            disabled={print.isPending}
            onPress={() => print.mutate(query.data)}
          />
          {print.error && <Message error>{formatUserError(print.error)}</Message>}
        </Section>
      )}
    </Screen>
  );
}
