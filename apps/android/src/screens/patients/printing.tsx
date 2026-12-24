import { activeSignedDocument } from "@pluma/client-runtime/operations";
import { saveArchivedSignedPdf } from "../../patient-files";
import { prescriptionDispensationNotice } from "@pluma/contracts/prescription";
import { useClinicalAlert } from "../../clinical-alert";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { formatUserError } from "@pluma/shared/errors";
import { formatDate, formatDateTime } from "@pluma/shared/patient-display";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Share, Text, View } from "react-native";
import { copyText } from "../../clipboard";
import type { Hub } from "../../hub";
import type { Route, ScreenProps } from "../../navigation";
import { Action, ActionRow, Message, Screen, Section } from "../../ui";
import { printColors } from "@pluma/design-tokens";
import { nativeCapturePrint } from "./capture";
import { ClinicalSigning } from "./signing";
import { categoryLabels } from "./overview";
import { summaryFields } from "@pluma/client-runtime/summary-draft";

type Kind = Extract<Route, { name: "print" }>["kind"];
const titles = {
  prescription: "Receita",
  examRequest: "Solicitação de exames",
  certificate: "Atestado",
  chartSummary: "Resumo do prontuário",
};
const date = (value: string) => formatDateTime(value);

async function documentContent(hub: Hub, kind: Kind, id: string) {
  if (kind === "prescription") {
    const { prescription: item } = await hub.prescriptions.getPrescription(id);
    return {
      patientId: item.patientId,
      date: item.createdAt,
      updatedAt: item.updatedAt,
      signature: item.signatureDigital,
      sections: [
        ...item.medications.map(
          (medication) =>
            `${medication.medicationName}\nDose: ${medication.dosage}\nVia: ${medication.route}\nFrequência: ${medication.frequency}\nDuração: ${medication.duration}\nQuantidade: ${medication.quantity}${medication.instructions ? `\n${medication.instructions}` : ""}`,
        ),
        item.notes && `Observações: ${item.notes}`,
      ],
    };
  }
  if (kind === "examRequest") {
    const { examRequest: item } = await hub.documents.getExamRequest(id);
    return {
      patientId: item.patientId,
      date: item.createdAt,
      updatedAt: item.updatedAt,
      signature: item.signatureDigital,
      sections: [
        item.requestedExams.join("\n"),
        `Indicação clínica: ${item.clinicalIndication}`,
        item.notes && `Observações: ${item.notes}`,
      ],
    };
  }
  if (kind === "certificate") {
    const { medicalCertificate: item } = await hub.documents.getCertificate(id);
    return {
      patientId: item.patientId,
      date: item.createdAt,
      updatedAt: item.updatedAt,
      signature: item.signatureDigital,
      sections: [
        item.body,
        item.startDate && `Início: ${formatDate(item.startDate)}`,
        item.durationDays !== null ? `Duração: ${item.durationDays} dias` : "",
      ],
    };
  }
  const [{ clinicalSummary }, { entries }] = await Promise.all([
    hub.records.getClinicalSummary(id),
    hub.records.listPatientSafetyEntries(id),
  ]);
  return {
    patientId: id,
    date: clinicalSummary.updatedAt,
    updatedAt: clinicalSummary.updatedAt,
    signature: "",
    sections: [
      ...summaryFields.map(
        ([field, label]) => clinicalSummary[field] && `${label}\n${clinicalSummary[field]}`,
      ),
      ...entries
        .filter((entry) => entry.status === "active")
        .map(
          (entry) =>
            `${categoryLabels[entry.category]}: ${entry.label}${entry.details ? `\n${entry.details}` : ""}`,
        ),
    ],
  };
}

export function PrintScreen({
  hub,
  user,
  back,
  kind,
  id,
}: ScreenProps & { kind: Kind; id: string }) {
  const showAlert = useClinicalAlert();
  const title = titles[kind];
  const allowed = roleHasPermission(user.role, "records:read");
  const model = useQuery({
    queryKey: ["print", kind, id],
    enabled: allowed,
    retry: false,
    queryFn: async () => {
      const content = await documentContent(hub, kind, id);
      const { patient } = await hub.patients.getPatient(content.patientId);
      if (patient.id !== content.patientId)
        throw new Error("O documento pertence a outro prontuário.");
      const text = [
        title,
        patient.fullName,
        `Nascimento: ${formatDate(patient.dateOfBirth)}`,
        date(content.date),
        ...content.sections,
        content.signature && `Assinatura simbólica: ${content.signature}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      return { text, updatedAt: content.updatedAt, patientId: content.patientId };
    },
  });
  const archives = useQuery({
    queryKey: ["chart", model.data?.patientId ?? "", "documents"],
    queryFn: () => hub.documents.listPatientDocuments(model.data?.patientId ?? ""),
    enabled: allowed && model.isSuccess && kind !== "chartSummary",
    refetchOnMount: "always",
  });
  const ready = kind === "chartSummary" || (archives.isSuccess && !archives.isFetching);
  const signed =
    model.data && kind !== "chartSummary"
      ? activeSignedDocument(
          archives.data?.patientDocuments ?? [],
          model.data.patientId,
          kind === "certificate" ? "medicalCertificate" : kind,
          id,
          model.data.updatedAt,
        )
      : undefined;
  const save = useMutation({
    mutationFn: async () => {
      if (!signed?.signedPdf) throw new Error("PDF assinado indisponível.");
      return saveArchivedSignedPdf(hub, signed.patientId, signed.id, signed.signedPdf.sha256, true);
    },
  });
  const confirmUnsigned = async () => {
    if (kind === "chartSummary") return;
    if (!model.data) throw new Error("Documento indisponível.");
    const current = await hub.documents.listPatientDocuments(model.data.patientId);
    if (
      activeSignedDocument(
        current.patientDocuments,
        model.data.patientId,
        kind === "certificate" ? "medicalCertificate" : kind,
        id,
        model.data.updatedAt,
      )
    ) {
      await archives.refetch();
      throw new Error("Há um PDF assinado. Utilize o arquivo original.");
    }
  };
  const print = useMutation({
    mutationFn: (text: string) =>
      nativeCapturePrint.print(title, "Cópia em papel sem validade digital ICP-Brasil.\n\n" + text),
  });
  const share = useMutation({
    mutationFn: async (text: string) => {
      await confirmUnsigned();
      return Share.share({ title, message: text });
    },
  });
  const copy = useMutation({
    mutationFn: async (text: string) => {
      await confirmUnsigned();
      return copyText(text);
    },
  });
  useEffect(() => () => nativeCapturePrint.cancelPrint(), []);
  return (
    <Screen title={title} icon="printer" subtitle="Conferência antes de imprimir ou salvar PDF.">
      <Action icon="arrow-left" label="Voltar" variant="ghost" onPress={back} />
      {!allowed && <Message error>Acesso indisponível.</Message>}
      {allowed && model.isPending && <Message activity="load">Carregando documento…</Message>}
      {model.error && (
        <>
          <Message error>{model.error.message}</Message>
          <Action
            label="Tentar novamente"
            onPress={() => {
              void model.refetch();
            }}
          />
        </>
      )}
      {allowed && model.isSuccess && (
        <Section title="Prévia para impressão" icon="file-text">
          {kind === "prescription" && <Message muted>{prescriptionDispensationNotice}</Message>}
          <View
            style={{
              backgroundColor: printColors.bg,
              borderColor: printColors.border,
              borderWidth: 1,
              padding: 20,
              minHeight: 450,
              gap: 12,
            }}
          >
            <Text selectable style={{ color: printColors.text, fontSize: 13, lineHeight: 20 }}>
              {model.data.text}
            </Text>
          </View>
          {!ready && <Message muted>Conferindo disponibilidade do PDF assinado…</Message>}
          {archives.error && <Message error>{archives.error.message}</Message>}
          {ready && signed?.signedPdf && (
            <>
              <Message>
                {signed.signedPdf.detachedSignatureDocumentId
                  ? "Assinatura destacada: entregue PDF e P7S juntos (disponíveis em Documentos)."
                  : "PDF assinado · envie o arquivo original para preservar a assinatura."}
              </Message>
              <Action
                label={
                  signed.signedPdf.detachedSignatureDocumentId
                    ? "Salvar PDF (entregar junto com P7S)"
                    : "Salvar PDF assinado para compartilhar"
                }
                disabled={save.isPending}
                onPress={() =>
                  showAlert("Salvar documento?", "Confira o destino. O arquivo sairá do cofre.", [
                    { text: "Cancelar", style: "cancel" },
                    { text: "Salvar", onPress: () => save.mutate() },
                  ])
                }
              />
            </>
          )}
          {save.error && <Message error>{save.error.message}</Message>}
          <ActionRow>
            {ready && !signed && (
              <Action
                icon="send"
                label="Compartilhar texto sem assinatura"
                disabled={share.isPending}
                onPress={() => {
                  showAlert(
                    "Compartilhar texto do documento?",
                    "O texto não contém assinatura digital ICP-Brasil. Confira o destinatário.",
                    [
                      { text: "Cancelar", style: "cancel" },
                      { text: "Compartilhar", onPress: () => share.mutate(model.data.text) },
                    ],
                  );
                }}
              />
            )}
            <Action
              icon="printer"
              variant="secondary"
              label="Imprimir cópia em papel (sem validade digital)"
              disabled={print.isPending}
              onPress={() => {
                showAlert(
                  "Imprimir documento clínico?",
                  "Esta cópia não contém assinatura digital ICP-Brasil. Confira o destino.",
                  [
                    { text: "Cancelar", style: "cancel" },
                    { text: "Continuar", onPress: () => print.mutate(model.data.text) },
                  ],
                );
              }}
            />
          </ActionRow>
          {ready && !signed && (
            <Action
              size="sm"
              variant="ghost"
              label={copy.isSuccess ? "Texto copiado" : "Copiar texto do documento"}
              disabled={copy.isPending}
              onPress={() => {
                showAlert(
                  "Copiar documento clínico?",
                  "O texto copiado ficará temporariamente na área de transferência deste aparelho.",
                  [
                    { text: "Cancelar", style: "cancel" },
                    { text: "Copiar", onPress: () => copy.mutate(model.data.text) },
                  ],
                );
              }}
            />
          )}
          {print.error && <Message error>{formatUserError(print.error)}</Message>}
          {share.error && <Message error>{formatUserError(share.error)}</Message>}
          {copy.error && <Message error>{formatUserError(copy.error)}</Message>}
        </Section>
      )}
      {allowed &&
        model.isSuccess &&
        kind !== "chartSummary" &&
        ready &&
        !signed &&
        roleHasPermission(user.role, "clinical:write") && (
          <ClinicalSigning
            key={id + model.data.updatedAt}
            hub={hub}
            kind={kind === "certificate" ? "medicalCertificate" : kind}
            id={id}
            updatedAt={model.data.updatedAt}
            patientId={model.data.patientId}
          />
        )}
    </Screen>
  );
}
