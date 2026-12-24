import { useQuery } from "@tanstack/react-query";
import type { Hub } from "../../hub";
import { documentLayoutListSchema } from "@pluma/contracts/clinical/document-review";
import { Action, ActionRow, Field, Message, Section, SelectField } from "../../ui";
import {
  canonicalReviewSections,
  documentModeLabels,
  type DocumentReviewSubject,
  type ReviewOptions,
} from "@pluma/client-runtime/document-review-ui";
import type { DocumentMode, DocumentReviewResult } from "@pluma/contracts/clinical/document-review";
import { keyedContent } from "../../list-content";

const modes: readonly DocumentMode[] = ["clinical_record", "paper", "electronic_candidate"];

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
  return (
    <Section title="Modalidade da emissão">
      <Message>{documentModeLabels[options.mode]}</Message>
      <ActionRow>
        {modes.map((mode) => (
          <Action
            key={mode}
            label={documentModeLabels[mode]}
            secondary={mode !== options.mode}
            disabled={disabled}
            onPress={() =>
              update({
                mode,
                layout: null,
                checkedDemographicsHead: null,
                requesterChecked: false,
                companionChecked: false,
              })
            }
          />
        ))}
      </ActionRow>
      {options.mode !== "clinical_record" && (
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
                update({ layout: available.find((item) => item.letterheadId === value) ?? null });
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
          <Message>{`Paciente: ${subject.name} · CPF ${subject.cpf ?? "Não informado"}`}</Message>
          <Action
            secondary
            disabled={disabled || !subject.sourceHead}
            label={
              checked
                ? "Desmarcar conferência do paciente"
                : "Conferi documento com foto e CPF do paciente"
            }
            onPress={() => update({ checkedDemographicsHead: checked ? null : subject.sourceHead })}
          />
          <ActionRow>
            <Action
              label="O próprio paciente"
              secondary={options.requesterKind !== "self"}
              disabled={disabled}
              onPress={() => update({ requesterKind: "self", requesterChecked: false })}
            />
            <Action
              label="Representante legal"
              secondary={options.requesterKind !== "legal_representative"}
              disabled={disabled}
              onPress={() =>
                update({ requesterKind: "legal_representative", requesterChecked: false })
              }
            />
          </ActionRow>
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
              <Action
                secondary
                disabled={disabled}
                label={
                  options.requesterChecked
                    ? "Desmarcar conferência do representante"
                    : "Conferi documento com foto, CPF e representação legal"
                }
                onPress={() => update({ requesterChecked: !options.requesterChecked })}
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
              <Action
                secondary
                disabled={disabled}
                label={
                  options.companionChecked
                    ? "Desmarcar conferência do acompanhante"
                    : "Conferi documento com foto e CPF do acompanhante"
                }
                onPress={() => update({ companionChecked: !options.companionChecked })}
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
