import { useMutation, useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import { useState } from "react";
import {
  chartExportRecipientLabels,
  chartExportRecipientSummaries,
  exportPatientBundle,
} from "@pluma/client-runtime/operations/exports";
import type { ChartExportRecipient } from "@pluma/contracts/chart-export";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { savePatientFile } from "../../patient-files";
import { Action, Banner, Dialog, Field, Message, SelectField, SwitchRow } from "../../ui";
import type { PatientPanelProps } from "./types";

const exportKinds = [
  ["chart", "Prontuário completo"],
  ["case", "Resumo do caso"],
] as const;

const exportFormats = [
  ["bundle", "Pacote completo ZIP (JSON v2 + HTML + anexos)"],
  ["json", "Apenas JSON v2"],
] as const;

const confirmationText = "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA";

const base64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = i + 1 < bytes.length ? (bytes[i + 1] ?? 0) : 0;
    const c = i + 2 < bytes.length ? (bytes[i + 2] ?? 0) : 0;
    const triple = (a << 16) | (b << 8) | c;
    chunks.push(
      base64Alphabet[(triple >> 18) & 0x3f] ?? "",
      base64Alphabet[(triple >> 12) & 0x3f] ?? "",
      i + 1 < bytes.length ? (base64Alphabet[(triple >> 6) & 0x3f] ?? "") : "=",
      i + 2 < bytes.length ? (base64Alphabet[triple & 0x3f] ?? "") : "=",
    );
  }
  return chunks.join("");
}

export function PatientExportDialog({
  hub,
  patient,
  canAuditRead: canAuditReadProp,
  close,
}: Pick<PatientPanelProps, "hub" | "patient"> & {
  canAuditRead?: boolean;
  close: () => void;
}) {
  const session = useQuery({
    queryKey: ["profile"],
    enabled: canAuditReadProp === undefined,
    queryFn: hub.session.getSession,
  });
  const canAuditRead =
    canAuditReadProp ?? roleHasPermission(session.data?.user?.role ?? "viewer", "audit:read");

  const [kind, setKind] = useState<"chart" | "case">("chart");
  const [recipient, setRecipient] = useState<ChartExportRecipient>("patient");
  const [format, setFormat] = useState<"bundle" | "json">("bundle");
  const [purpose, setPurpose] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [feedback, setFeedback] = useState("");

  const effectiveRecipient: ChartExportRecipient =
    recipient === "internal_full" && !canAuditRead ? "patient" : recipient;
  const recipientOptions: ReadonlyArray<readonly [ChartExportRecipient, string]> = canAuditRead
    ? [
        ["patient", chartExportRecipientLabels.patient],
        ["referral", chartExportRecipientLabels.referral],
        ["legal_archive", chartExportRecipientLabels.legal_archive],
        ["internal_full", chartExportRecipientLabels.internal_full],
      ]
    : [
        ["patient", chartExportRecipientLabels.patient],
        ["referral", chartExportRecipientLabels.referral],
        ["legal_archive", chartExportRecipientLabels.legal_archive],
      ];
  const summary = chartExportRecipientSummaries[effectiveRecipient];

  const exporting = useMutation({
    mutationFn: async () => {
      setFeedback("");
      const epoch = hub.http.accessEpoch();
      if (kind === "case") {
        const data = await hub.request(
          `/api/exports/patients/${encodeURIComponent(patient.id)}/anonymized-case`,
          Schema.Record(Schema.String, Schema.Unknown),
          {
            method: "POST",
            body: { confirmation: confirmationText },
            timeoutMs: 135_000,
            disconnectOnTimeout: false,
          },
        );
        return savePatientFile(
          hub,
          {
            fileName: "resumo-do-caso.json",
            mimeType: "application/json",
            content: JSON.stringify(data, null, 2),
          },
          epoch,
        );
      }

      if (format === "bundle") {
        const bundle = await exportPatientBundle(hub.origin, hub.http, patient.id, {
          purpose: purpose.trim(),
          recipient: effectiveRecipient,
        });
        return savePatientFile(
          hub,
          {
            fileName: bundle.fileName,
            mimeType: "application/zip",
            content: bytesToBase64(bundle.bytes),
            base64: true,
          },
          epoch,
        );
      }

      const data = await hub.exports.exportPatientChart(
        patient.id,
        purpose.trim(),
        effectiveRecipient,
      );
      return savePatientFile(
        hub,
        {
          fileName: `prontuario-${patient.id}-${effectiveRecipient}.json`,
          mimeType: "application/json",
          content: JSON.stringify(data, null, 2),
        },
        epoch,
      );
    },
    onSuccess: (saved) => {
      setFeedback(
        saved
          ? "Arquivo salvo no destino escolhido."
          : "Seleção de destino cancelada. Nenhum arquivo foi salvo.",
      );
      if (saved) {
        setConfirmation("");
        setAcknowledged(false);
      }
    },
  });
  const valid =
    acknowledged &&
    confirmation === confirmationText &&
    (kind === "case" || purpose.trim().length >= 5);
  return (
    <Dialog
      title="Exportar dados do paciente"
      subtitle={patient.fullName}
      onClose={() => {
        if (!exporting.isPending) close();
      }}
    >
      <SelectField
        label="Conteúdo do arquivo"
        options={exportKinds}
        value={kind}
        disabled={exporting.isPending}
        onChange={(value) => {
          setKind(value);
          setAcknowledged(false);
          setConfirmation("");
          setFeedback("");
        }}
      />
      {kind === "chart" ? (
        <>
          <SelectField
            label="Destinatário da exportação"
            options={recipientOptions}
            value={effectiveRecipient}
            disabled={exporting.isPending}
            onChange={(value) => {
              setRecipient(value);
              setFeedback("");
            }}
          />
          <SelectField
            label="Formato do arquivo"
            options={exportFormats}
            value={format}
            disabled={exporting.isPending}
            onChange={(value) => {
              setFormat(value);
              setFeedback("");
            }}
          />
          <Message muted>{`Incluído: ${summary.includes.join("; ")}.`}</Message>
          <Message muted>{`Omitido nesta finalidade: ${summary.excludes.join("; ")}.`}</Message>
        </>
      ) : null}
      <Banner tone="warning">
        {kind === "chart"
          ? format === "bundle"
            ? "O pacote ZIP inclui JSON v2, HTML legível, manifesto SHA-256 e anexos originais assinados sem criptografia. A minimização por destinatário não anonimiza o prontuário; escolha um destino controlado."
            : "O JSON v2 inclui dados clínicos identificados, documentos e histórico sem criptografia. A minimização por destinatário não anonimiza o prontuário; escolha um destino controlado."
          : "O resumo omite identificadores diretos, mas o texto livre pode identificar o paciente. O arquivo será salvo sem criptografia; revise-o antes de compartilhar."}
      </Banner>
      {kind === "chart" && (
        <Field
          label="Finalidade auditável da exportação"
          multiline
          value={purpose}
          maxLength={500}
          editable={!exporting.isPending}
          onChangeText={setPurpose}
        />
      )}
      <SwitchRow
        label="Conferi a identidade, o destinatário e o destino"
        description="Estou ciente de que o arquivo ficará sem criptografia fora do cofre."
        value={acknowledged}
        disabled={exporting.isPending}
        onValueChange={setAcknowledged}
      />
      <Field
        label={`Digite ${confirmationText}`}
        value={confirmation}
        editable={!exporting.isPending}
        autoCapitalize="characters"
        autoCorrect={false}
        onChangeText={setConfirmation}
      />
      {exporting.error && <Message error>{exporting.error.message}</Message>}
      {feedback && <Message>{feedback}</Message>}
      <Action
        label={exporting.isPending ? "Preparando exportação…" : "Escolher destino e exportar"}
        loading={exporting.isPending}
        disabled={!valid || exporting.isPending}
        onPress={() => exporting.mutate()}
      />
      <Action secondary label="Fechar" disabled={exporting.isPending} onPress={close} />
    </Dialog>
  );
}
