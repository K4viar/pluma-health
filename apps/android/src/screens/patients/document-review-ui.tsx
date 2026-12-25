import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { Hub } from "../../hub";
import { documentLayoutListSchema } from "@pluma/contracts/clinical/document-review";
import {
  Action,
  Field,
  Message,
  Section,
  SegmentedControl,
  SelectField,
  SwitchRow,
} from "../../ui";
import {
  canonicalReviewSections,
  documentModeLabels,
  type DocumentReviewSubject,
  type ReviewOptions,
} from "@pluma/client-runtime/document-review-ui";
import type { DocumentMode, DocumentReviewResult } from "@pluma/contracts/clinical/document-review";
import { keyedContent } from "../../list-content";

const modeOptions: ReadonlyArray<readonly [DocumentMode, string]> = [
  ["clinical_record", "Registro interno"],
  ["paper", "Papel"],
  ["electronic_candidate", "Eletrônico"],
];

export function DocumentReviewOptions({
  hub,
  options,
  subject,
  onChange,
  needsCompanion = false,
  amendment = false,
  disabled = false,
}: {
  hub: Hub;
  options: ReviewOptions;
  subject: DocumentReviewSubject;
  onChange: (value: ReviewOptions) => void;
  needsCompanion?: boolean;
  amendment?: boolean;
  disabled?: boolean;
}) {
  const update = (patch: Partial<ReviewOptions>) => onChange({ ...options, ...patch });
  const layouts = useQuery({
    queryKey: ["letterheads", "review-options", hub.origin],
    queryFn: () => hub.request("/api/letterheads?view=review", documentLayoutListSchema),
    enabled: options.mode !== "clinical_record",
  });
  const available = layouts.data?.letterheads ?? [];
  const staleLayout =
    !!options.layout &&
    layouts.isSuccess &&
    !available.some(
      (item) =>
        item.letterheadId === options.layout?.letterheadId &&
        item.sourceHead === options.layout.sourceHead,
    );
  const checked = !!subject.sourceHead && options.checkedDemographicsHead === subject.sourceHead;
  const [moreOpen, setMoreOpen] = useState(false);
  return (
    <Section title="Modalidade da emissão">
      <SegmentedControl
        label="Modalidade da emissão"
        options={modeOptions}
        value={options.mode}
        disabled={disabled}
        onChange={(mode) =>
          update({
            mode,
            layout: null,
            checkedDemographicsHead: null,
            requesterChecked: false,
            companionChecked: false,
          })
        }
      />
      <Message>{documentModeLabels[options.mode]}</Message>
      {options.mode !== "clinical_record" && (
        <>
          <Action
            secondary
            disabled={disabled}
            label={moreOpen ? "Recolher mais opções" : "Mais opções"}
            onPress={() => setMoreOpen(!moreOpen)}
          />
          {(moreOpen || options.layout || staleLayout) && (
            <>
              <SelectField
                label="Timbrado decorativo (opcional)"
                options={[
                  ["", "Sem timbrado adicional"] as const,
                  ...(staleLayout
                    ? [["__stale", "Timbrado alterado; escolha novamente"] as const]
                    : []),
                  ...available.map(
                    (item) => [item.letterheadId, item.name + " · " + item.clinicName] as const,
                  ),
                ]}
                value={staleLayout ? "__stale" : (options.layout?.letterheadId ?? "")}
                disabled={disabled}
                onChange={(value) => {
                  if (value !== "__stale")
                    update({
                      layout: available.find((item) => item.letterheadId === value) ?? null,
                    });
                }}
              />
              {options.layout && (
                <Message muted>
                  {(options.layout.hasLogo ? "Com logomarca" : "Sem logomarca") +
                    " · margem " +
                    options.layout.marginMm +
                    " mm. Identidade médica vem do perfil conferido, não do timbrado."}
                </Message>
              )}
              {staleLayout && (
                <Message error>
                  O timbrado selecionado mudou. Escolha novamente antes de revisar.
                </Message>
              )}
              {layouts.error && (
                <>
                  <Message error>
                    Não foi possível consultar timbrados. Você pode usar o documento sem decoração.
                  </Message>
                  <Action
                    label="Tentar novamente"
                    secondary
                    disabled={disabled}
                    onPress={() => void layouts.refetch()}
                  />
                </>
              )}
            </>
          )}
          <Message>{`Paciente: ${subject.name} · CPF ${subject.cpf ?? "Não informado"}`}</Message>
          <SwitchRow
            label="Conferi documento com foto e CPF do paciente"
            value={checked}
            disabled={disabled || !subject.sourceHead}
            onValueChange={(value) =>
              update({ checkedDemographicsHead: value ? subject.sourceHead : null })
            }
          />
          <SegmentedControl
            label="Quem solicita o documento"
            options={
              [
                ["self", "O próprio paciente"],
                ["legal_representative", "Representante legal"],
              ] as const
            }
            value={options.requesterKind}
            disabled={disabled}
            onChange={(requesterKind) => update({ requesterKind, requesterChecked: false })}
          />
          {options.requesterKind === "legal_representative" && (
            <>
              <Field
                label="Nome do representante legal"
                value={options.requesterName}
                editable={!disabled}
                onChangeText={(requesterName) => update({ requesterName, requesterChecked: false })}
              />
              <Field
                label="CPF do representante legal"
                value={options.requesterCpf}
                editable={!disabled}
                onChangeText={(requesterCpf) => update({ requesterCpf, requesterChecked: false })}
              />
              <SwitchRow
                label="Conferi documento com foto, CPF e representação legal"
                value={options.requesterChecked}
                disabled={disabled}
                onValueChange={(requesterChecked) => update({ requesterChecked })}
              />
            </>
          )}
          {needsCompanion && (
            <>
              <Field
                label="Nome do acompanhante"
                value={options.companionName}
                editable={!disabled}
                onChangeText={(companionName) => update({ companionName, companionChecked: false })}
              />
              <Field
                label="CPF do acompanhante"
                value={options.companionCpf}
                editable={!disabled}
                onChangeText={(companionCpf) => update({ companionCpf, companionChecked: false })}
              />
              <SwitchRow
                label="Conferi documento com foto e CPF do acompanhante"
                value={options.companionChecked}
                disabled={disabled}
                onValueChange={(companionChecked) => update({ companionChecked })}
              />
            </>
          )}
        </>
      )}
      {amendment && (
        <Field
          label="Motivo da alteração"
          multiline
          value={options.amendmentReason}
          editable={!disabled}
          onChangeText={(amendmentReason) => update({ amendmentReason })}
        />
      )}
    </Section>
  );
}

export function CanonicalDocumentReview({ review }: { review: DocumentReviewResult }) {
  return (
    <>
      {keyedContent(canonicalReviewSections(review)).map(({ key, value }) => (
        <Section key={key} title={value.title}>
          {keyedContent(value.lines).map(({ key: lineKey, value: line }) => (
            <Message key={lineKey}>{line}</Message>
          ))}
        </Section>
      ))}
      {keyedContent(review.issues).map(({ key, value: { severity, message, reference } }) => (
        <Message
          key={key}
          error={severity === "blocking"}
        >{`${severity === "blocking" ? "Emissão bloqueada: " : severity === "warning" ? "Atenção: " : ""}${message}${reference ? ` · ${reference}` : ""}`}</Message>
      ))}
    </>
  );
}

/**
 * Single inline review step for every emission (prescription, exam request,
 * certificate, document, Rx proposal): canonical content, warning
 * acknowledgement with clinical reason, then explicit confirm or back.
 */
export function EmissionReviewStep({
  review,
  warnings,
  ack,
  onAck,
  reason,
  onReason,
  reasonLabel = "Motivo da decisão clínica",
  confirmLabel,
  confirmDisabled = false,
  pending = false,
  error,
  notice,
  onConfirm,
  onBack,
}: {
  review: DocumentReviewResult;
  warnings: readonly string[];
  ack: boolean;
  onAck: (value: boolean) => void;
  reason: string;
  onReason: (value: string) => void;
  reasonLabel?: string;
  /** Null hides the confirm action (blocked review). */
  confirmLabel: string | null;
  confirmDisabled?: boolean;
  pending?: boolean;
  error?: string | null;
  notice?: string | null;
  onConfirm: () => void;
  onBack: () => void;
}) {
  return (
    <Section title="Revisar conteúdo e emissão">
      <CanonicalDocumentReview review={review} />
      {warnings.length > 0 && (
        <>
          <SwitchRow
            label="Revisei os alertas e assumo a decisão clínica"
            value={ack}
            disabled={pending}
            onValueChange={onAck}
          />
          <Field
            label={reasonLabel}
            value={reason}
            multiline
            editable={!pending}
            onChangeText={onReason}
          />
        </>
      )}
      {notice && <Message error>{notice}</Message>}
      {error && <Message error>{error}</Message>}
      {confirmLabel && (
        <Action
          label={confirmLabel}
          loading={pending}
          disabled={
            pending ||
            confirmDisabled ||
            (warnings.length > 0 && (!ack || reason.trim().length < 5))
          }
          onPress={onConfirm}
        />
      )}
      <Action label="Voltar e corrigir" secondary disabled={pending} onPress={onBack} />
    </Section>
  );
}
