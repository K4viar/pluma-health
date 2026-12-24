import { Action, ActionRow, Field, Message, Section, SwitchRow } from "../../ui";
import {
  absentDiagnosisDisclosure,
  renewDiagnosisDisclosure,
  type CertificatePurpose,
  type DiagnosisDisclosure,
  type TypedRichDocumentPurpose,
} from "@pluma/contracts/clinical/document-purpose-fields";

export function DiagnosisDisclosureFields({
  value,
  onChange,
  disabled,
  requestOnly = false,
}: {
  value: DiagnosisDisclosure;
  onChange: (value: DiagnosisDisclosure) => void;
  disabled: boolean;
  requestOnly?: boolean;
}) {
  const choose = (kind: DiagnosisDisclosure["kind"]) => {
    if (kind === "requested")
      onChange({
        kind,
        requester: "patient",
        writtenConsentRecorded: false,
        diagnosisText: "",
        code: null,
      });
    else if (!requestOnly && (kind === "legal_duty" || kind === "just_cause"))
      onChange({ kind, basis: "", diagnosisText: "", code: null });
    else onChange(absentDiagnosisDisclosure);
  };
  return (
    <Section title="Divulgação de diagnóstico/CID">
      <ActionRow>
        <Action
          label="Não incluir"
          secondary={value.kind !== "absent"}
          disabled={disabled}
          onPress={() => choose("absent")}
        />
        <Action
          label="Solicitação expressa"
          secondary={value.kind !== "requested"}
          disabled={disabled}
          onPress={() => choose("requested")}
        />
        {!requestOnly && (
          <>
            <Action
              label="Dever legal"
              secondary={value.kind !== "legal_duty"}
              disabled={disabled}
              onPress={() => choose("legal_duty")}
            />
            <Action
              label="Justa causa"
              secondary={value.kind !== "just_cause"}
              disabled={disabled}
              onPress={() => choose("just_cause")}
            />
          </>
        )}
      </ActionRow>
      {value.kind !== "absent" && (
        <>
          {value.kind === "requested" ? (
            <>
              <ActionRow>
                <Action
                  label="Paciente"
                  secondary={value.requester !== "patient"}
                  disabled={disabled}
                  onPress={() =>
                    onChange({ ...value, requester: "patient", writtenConsentRecorded: false })
                  }
                />
                <Action
                  label="Representante legal"
                  secondary={value.requester !== "legal_representative"}
                  disabled={disabled}
                  onPress={() =>
                    onChange({
                      ...value,
                      requester: "legal_representative",
                      writtenConsentRecorded: false,
                    })
                  }
                />
              </ActionRow>
              <SwitchRow
                label="Solicitação expressa e concordância escrita registradas"
                value={value.writtenConsentRecorded}
                onValueChange={(writtenConsentRecorded) => {
                  if (!disabled) onChange({ ...value, writtenConsentRecorded });
                }}
              />
            </>
          ) : (
            <Field
              label="Justificativa interna da divulgação"
              value={value.basis}
              maxLength={2000}
              multiline
              editable={!disabled}
              onChangeText={(basis) => onChange({ ...value, basis })}
            />
          )}
          <Field
            label="Diagnóstico autorizado"
            value={value.diagnosisText}
            maxLength={2000}
            multiline
            editable={!disabled}
            onChangeText={(diagnosisText) =>
              onChange(renewDiagnosisDisclosure({ ...value, diagnosisText }))
            }
          />
          <Field
            label="CID informado (opcional)"
            value={value.code ?? ""}
            maxLength={60}
            editable={!disabled}
            onChangeText={(code) =>
              onChange(renewDiagnosisDisclosure({ ...value, code: code || null }))
            }
          />
        </>
      )}
      <Message muted>
        O Pluma não deduz diagnóstico, código ou autorização. A decisão refere-se somente a este
        documento.
      </Message>
    </Section>
  );
}
export function MinimumNecessary({
  value,
  onChange,
  disabled,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
  disabled: boolean;
}) {
  return (
    <SwitchRow
      label="Revisei e incluí apenas os dados necessários"
      value={value}
      onValueChange={(next) => {
        if (!disabled) onChange(next);
      }}
    />
  );
}
export function CertificatePurposeFields({
  purpose,
  onChange,
  daysText,
  onDays,
  disabled,
}: {
  purpose: CertificatePurpose;
  onChange: (value: CertificatePurpose) => void;
  daysText: string;
  onDays: (value: string) => void;
  disabled: boolean;
}) {
  if (purpose.kind === "internal_legacy")
    return <Message>Atestado legado interno, sem finalidade estruturada de entrega.</Message>;
  return (
    <>
      {purpose.kind === "attendance" && (
        <>
          <Field
            label="Data de comparecimento (AAAA-MM-DD)"
            value={purpose.attendanceDate ?? ""}
            maxLength={10}
            editable={!disabled}
            onChangeText={(value) => onChange({ ...purpose, attendanceDate: value || null })}
          />
          <Field
            label="Entrada (HH:MM, opcional)"
            value={purpose.startTime ?? ""}
            maxLength={5}
            editable={!disabled}
            onChangeText={(value) => onChange({ ...purpose, startTime: value || null })}
          />
          <Field
            label="Saída (HH:MM, opcional)"
            value={purpose.endTime ?? ""}
            maxLength={5}
            editable={!disabled}
            onChangeText={(value) => onChange({ ...purpose, endTime: value || null })}
          />
          <Message muted>
            Declara somente comparecimento, sem afastamento laboral ou diagnóstico.
          </Message>
        </>
      )}
      {purpose.kind === "medical_leave" && (
        <>
          <Field
            label="Início (AAAA-MM-DD)"
            value={purpose.startDate ?? ""}
            maxLength={10}
            editable={!disabled}
            onChangeText={(startDate) =>
              onChange({
                ...purpose,
                startDate: startDate || null,
                diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
              })
            }
          />
          <Field
            label="Dias de afastamento"
            value={daysText}
            keyboardType="number-pad"
            maxLength={4}
            editable={!disabled}
            onChangeText={onDays}
          />
          <DiagnosisDisclosureFields
            value={purpose.diagnosisDisclosure}
            disabled={disabled}
            onChange={(diagnosisDisclosure) => onChange({ ...purpose, diagnosisDisclosure })}
          />
        </>
      )}
      {purpose.kind === "accompaniment" && (
        <>
          <Field
            label="Data de acompanhamento (AAAA-MM-DD)"
            value={purpose.attendanceDate ?? ""}
            maxLength={10}
            editable={!disabled}
            onChangeText={(value) => onChange({ ...purpose, attendanceDate: value || null })}
          />
          <Field
            label="Dias de acompanhamento"
            value={daysText}
            keyboardType="number-pad"
            maxLength={4}
            editable={!disabled}
            onChangeText={onDays}
          />
          <Message muted>O titular é o acompanhante conferido, não o paciente.</Message>
        </>
      )}
      {purpose.kind === "health_statement" && (
        <>
          <Field
            label="Data da avaliação (AAAA-MM-DD)"
            value={purpose.evaluationDate ?? ""}
            maxLength={10}
            editable={!disabled}
            onChangeText={(value) => onChange({ ...purpose, evaluationDate: value || null })}
          />
          <Field
            label="Finalidade concreta"
            value={purpose.finality}
            maxLength={500}
            multiline
            editable={!disabled}
            onChangeText={(finality) =>
              onChange({
                ...purpose,
                finality,
                ordinaryHealthStatementConfirmed: false,
                diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
                minimumNecessaryConfirmed: false,
              })
            }
          />
          <Field
            label="Condição de saúde avaliada"
            value={purpose.assessment}
            maxLength={2000}
            multiline
            editable={!disabled}
            onChangeText={(assessment) =>
              onChange({
                ...purpose,
                assessment,
                ordinaryHealthStatementConfirmed: false,
                minimumNecessaryConfirmed: false,
              })
            }
          />
          <SwitchRow
            label="Não é ASO nem avaliação ocupacional regulamentada"
            value={purpose.ordinaryHealthStatementConfirmed}
            onValueChange={(ordinaryHealthStatementConfirmed) => {
              if (!disabled) onChange({ ...purpose, ordinaryHealthStatementConfirmed });
            }}
          />
          <DiagnosisDisclosureFields
            value={purpose.diagnosisDisclosure}
            disabled={disabled}
            onChange={(diagnosisDisclosure) =>
              onChange({ ...purpose, diagnosisDisclosure, minimumNecessaryConfirmed: false })
            }
          />
          <MinimumNecessary
            value={purpose.minimumNecessaryConfirmed}
            disabled={disabled}
            onChange={(minimumNecessaryConfirmed) =>
              onChange({ ...purpose, minimumNecessaryConfirmed })
            }
          />
        </>
      )}
    </>
  );
}
export function RichPurposeFields({
  purpose,
  onChange,
  disabled,
}: {
  purpose: TypedRichDocumentPurpose;
  onChange: (purpose: TypedRichDocumentPurpose) => void;
  disabled: boolean;
}) {
  return (
    <>
      {purpose.kind === "referral" && (
        <>
          <Field
            label="Serviço de destino"
            value={purpose.destination}
            maxLength={500}
            multiline
            editable={!disabled}
            onChangeText={(destination) =>
              onChange({
                ...purpose,
                destination,
                minimumNecessaryConfirmed: false,
                diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
              })
            }
          />
          <Field
            label="Motivo e pergunta clínica"
            value={purpose.reason}
            maxLength={2000}
            multiline
            editable={!disabled}
            onChangeText={(reason) =>
              onChange({ ...purpose, reason, minimumNecessaryConfirmed: false })
            }
          />
          <Field
            label="Resumo pertinente"
            value={purpose.summary}
            maxLength={4000}
            multiline
            editable={!disabled}
            onChangeText={(summary) =>
              onChange({ ...purpose, summary, minimumNecessaryConfirmed: false })
            }
          />
          <ActionRow>
            {(
              [
                ["not_specified", "Não especificada"],
                ["routine", "Rotina"],
                ["urgent", "Urgente"],
              ] as const
            ).map(([priority, label]) => (
              <Action
                key={priority}
                label={label}
                secondary={purpose.priority !== priority}
                disabled={disabled}
                onPress={() => onChange({ ...purpose, priority })}
              />
            ))}
          </ActionRow>
          <DiagnosisDisclosureFields
            value={purpose.diagnosisDisclosure}
            disabled={disabled}
            onChange={(diagnosisDisclosure) =>
              onChange({ ...purpose, diagnosisDisclosure, minimumNecessaryConfirmed: false })
            }
          />
        </>
      )}
      {(purpose.kind === "circumstantial_report" || purpose.kind === "specialized_report") && (
        <>
          <Field
            label="Destinatário"
            value={purpose.addressee}
            maxLength={500}
            editable={!disabled}
            onChangeText={(addressee) =>
              onChange({
                ...purpose,
                addressee,
                minimumNecessaryConfirmed: false,
                diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
              })
            }
          />
          <Field
            label="Finalidade do relatório"
            value={purpose.finality}
            maxLength={500}
            multiline
            editable={!disabled}
            onChangeText={(finality) =>
              onChange({
                ...purpose,
                finality,
                notExpertAssessmentConfirmed: false,
                diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
                minimumNecessaryConfirmed: false,
              })
            }
          />
          <Field
            label="Início do acompanhamento (AAAA-MM-DD)"
            value={purpose.followUpStart ?? ""}
            maxLength={10}
            editable={!disabled}
            onChangeText={(followUpStart) =>
              onChange({ ...purpose, followUpStart: followUpStart || null })
            }
          />
          {(
            [
              ["course", "Evolução clínica", 4000],
              ["therapy", "Terapêutica", 4000],
              ["prognosis", "Prognóstico", 2000],
            ] as const
          ).map(([field, label, maxLength]) => (
            <Field
              key={field}
              label={label}
              value={purpose[field]}
              maxLength={maxLength}
              multiline
              editable={!disabled}
              onChangeText={(value) =>
                onChange({ ...purpose, [field]: value, minimumNecessaryConfirmed: false })
              }
            />
          ))}
          <DiagnosisDisclosureFields
            value={purpose.diagnosisDisclosure}
            disabled={disabled}
            requestOnly
            onChange={(diagnosisDisclosure) =>
              onChange({ ...purpose, diagnosisDisclosure, minimumNecessaryConfirmed: false })
            }
          />
          <SwitchRow
            label="Relatório assistencial, não perícia oficial ou fiscal"
            value={purpose.notExpertAssessmentConfirmed}
            onValueChange={(notExpertAssessmentConfirmed) => {
              if (!disabled) onChange({ ...purpose, notExpertAssessmentConfirmed });
            }}
          />
        </>
      )}
      {purpose.kind === "specialized_report" && (
        <>
          {(
            [
              ["results", "Exames e resultados", 4000],
              ["discussion", "Discussão técnica", 4000],
              ["references", "Referências verificadas", 4000],
              ["legalBasis", "Legislação aplicável ou justificativa de inaplicabilidade", 2000],
              ["conclusion", "Conclusão", 2000],
            ] as const
          ).map(([field, label, maxLength]) => (
            <Field
              key={field}
              label={label}
              value={purpose[field]}
              maxLength={maxLength}
              multiline
              editable={!disabled}
              onChangeText={(value) =>
                onChange({ ...purpose, [field]: value, minimumNecessaryConfirmed: false })
              }
            />
          ))}
        </>
      )}
      {purpose.kind === "guidance" && (
        <>
          <Field
            label="Orientações ao paciente"
            value={purpose.instructions}
            maxLength={4000}
            multiline
            editable={!disabled}
            onChangeText={(instructions) =>
              onChange({ ...purpose, instructions, minimumNecessaryConfirmed: false })
            }
          />
          <Field
            label="Retorno e sinais de alerta"
            value={purpose.returnAdvice}
            maxLength={2000}
            multiline
            editable={!disabled}
            onChangeText={(returnAdvice) =>
              onChange({ ...purpose, returnAdvice, minimumNecessaryConfirmed: false })
            }
          />
        </>
      )}
      <MinimumNecessary
        value={purpose.minimumNecessaryConfirmed}
        disabled={disabled}
        onChange={(minimumNecessaryConfirmed) =>
          onChange({ ...purpose, minimumNecessaryConfirmed })
        }
      />
    </>
  );
}
