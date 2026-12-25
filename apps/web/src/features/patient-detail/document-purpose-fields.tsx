import { Schema } from "effect";
import {
  absentDiagnosisDisclosure,
  renewDiagnosisDisclosure,
  emptyCertificatePurpose,
  type CertificatePurpose,
  type DiagnosisDisclosure,
  type RichDocumentPurpose,
} from "@pluma/contracts/clinical/document-purpose-fields";
import { calendarDateSchema } from "@pluma/contracts/shared";
import { Field, Input, Select, Textarea } from "../../components/ui/primitives";

const dateOk = Schema.is(calendarDateSchema);
const isTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value);
export const certificatePurposeLabels = [
  ["attendance", "Comparecimento"],
  ["medical_leave", "Afastamento"],
  ["accompaniment", "Acompanhamento"],
  ["health_statement", "Atestado de saúde (não ocupacional)"],
] as const;
export function chooseCertificatePurpose(kind: string): CertificatePurpose {
  switch (kind) {
    case "attendance":
    case "medical_leave":
    case "accompaniment":
    case "health_statement":
      return emptyCertificatePurpose(kind);
    default:
      return { kind: "internal_legacy" };
  }
}
function PurposeCheck({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: string;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-1 size-4"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {children}
    </label>
  );
}
export function DiagnosisDisclosureFields({
  value,
  onChange,
  requestOnly = false,
}: {
  value: DiagnosisDisclosure;
  onChange: (value: DiagnosisDisclosure) => void;
  requestOnly?: boolean;
}) {
  const choose = (choice: string) => {
    if (choice === "requested")
      onChange({
        kind: "requested",
        requester: "patient",
        writtenConsentRecorded: false,
        diagnosisText: "",
        code: null,
      });
    else if (!requestOnly && (choice === "legal_duty" || choice === "just_cause"))
      onChange({ kind: choice, basis: "", diagnosisText: "", code: null });
    else onChange(absentDiagnosisDisclosure);
  };
  return (
    <fieldset className="grid gap-2 rounded-md border border-clinical-border p-3">
      <legend className="px-1 text-sm font-semibold">Divulgação de diagnóstico/CID</legend>
      <Field label="Base de divulgação">
        <Select value={value.kind} onChange={(event) => choose(event.target.value)}>
          <option value="absent">Não incluir diagnóstico ou CID</option>
          <option value="requested">Solicitação expressa autorizada</option>
          {!requestOnly && (
            <>
              <option value="legal_duty">Dever legal</option>
              <option value="just_cause">Justa causa</option>
            </>
          )}
        </Select>
      </Field>
      {value.kind !== "absent" && (
        <>
          {value.kind === "requested" ? (
            <>
              <Field label="Solicitante da inclusão">
                <Select
                  value={value.requester}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      requester:
                        event.target.value === "legal_representative"
                          ? "legal_representative"
                          : "patient",
                      writtenConsentRecorded: false,
                    })
                  }
                >
                  <option value="patient">Paciente</option>
                  <option value="legal_representative">Representante legal</option>
                </Select>
              </Field>
              <PurposeCheck
                checked={value.writtenConsentRecorded}
                onChange={(writtenConsentRecorded) =>
                  onChange({ ...value, writtenConsentRecorded })
                }
              >
                A solicitação expressa e a concordância escrita foram registradas no prontuário.
              </PurposeCheck>
            </>
          ) : (
            <Field label="Justificativa interna da divulgação">
              <Textarea
                value={value.basis}
                maxLength={2000}
                onChange={(event) => onChange({ ...value, basis: event.target.value })}
              />
            </Field>
          )}
          <Field label="Diagnóstico autorizado">
            <Textarea
              value={value.diagnosisText}
              maxLength={2000}
              onChange={(event) =>
                onChange(renewDiagnosisDisclosure({ ...value, diagnosisText: event.target.value }))
              }
            />
          </Field>
          <Field label="CID informado pelo médico (opcional)">
            <Input
              value={value.code ?? ""}
              maxLength={60}
              onChange={(event) =>
                onChange(renewDiagnosisDisclosure({ ...value, code: event.target.value || null }))
              }
            />
          </Field>
        </>
      )}
      <p className="text-xs text-clinical-muted">
        A escolha vale somente para este documento. O Pluma não deduz diagnósticos, códigos ou
        autorizações.
      </p>
    </fieldset>
  );
}
const minimumMessage =
  "Revisei o texto e incluí apenas os dados necessários para a finalidade informada.";
export function MinimumNecessary({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <PurposeCheck checked={value} onChange={onChange}>
      {minimumMessage}
    </PurposeCheck>
  );
}
function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  return (
    <Field label={label}>
      <Input
        type="date"
        lang="pt-BR"
        value={value ?? ""}
        required
        onChange={(event) => onChange(dateOk(event.target.value) ? event.target.value : null)}
      />
      {value && !dateOk(value) && (
        <p role="alert" className="text-xs text-clinical-danger-ink">
          A data parcial recuperada exige correção antes de revisar.
        </p>
      )}
    </Field>
  );
}
function DaysField({
  value,
  label,
  onChange,
}: {
  value: number | null;
  label: string;
  onChange: (value: number | null) => void;
}) {
  return (
    <Field label={label}>
      <Input
        type="number"
        min={1}
        max={3650}
        value={value ?? ""}
        required
        onChange={(event) => {
          const parsed = Number(event.target.value);
          onChange(Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 3650 ? parsed : null);
        }}
      />
    </Field>
  );
}
function TextField({
  label,
  value,
  onChange,
  maxLength = 2000,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
}) {
  return (
    <Field label={label}>
      <Textarea
        value={value}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
export function CertificatePurposeFields({
  purpose,
  onChange,
}: {
  purpose: CertificatePurpose;
  onChange: (value: CertificatePurpose) => void;
}) {
  if (purpose.kind === "internal_legacy")
    return (
      <p className="text-sm text-clinical-muted">
        Registro legado sem finalidade estruturada. Não pode ser entregue como documento médico.
      </p>
    );
  return (
    <>
      {purpose.kind === "attendance" && (
        <>
          <DateField
            label="Data de comparecimento"
            value={purpose.attendanceDate}
            onChange={(attendanceDate) => onChange({ ...purpose, attendanceDate })}
          />
          <div className="grid grid-cols-2 gap-2">
            <Field label="Entrada (opcional)">
              <Input
                type="time"
                value={purpose.startTime ?? ""}
                onChange={(event) =>
                  onChange({
                    ...purpose,
                    startTime: isTime(event.target.value) ? event.target.value : null,
                  })
                }
              />
            </Field>
            <Field label="Saída (opcional)">
              <Input
                type="time"
                value={purpose.endTime ?? ""}
                onChange={(event) =>
                  onChange({
                    ...purpose,
                    endTime: isTime(event.target.value) ? event.target.value : null,
                  })
                }
              />
            </Field>
          </div>
          <p className="text-xs text-clinical-muted">
            Declara somente comparecimento, sem diagnóstico ou afastamento laboral.
          </p>
        </>
      )}
      {purpose.kind === "medical_leave" && (
        <>
          <DateField
            label="Data inicial"
            value={purpose.startDate}
            onChange={(startDate) =>
              onChange({
                ...purpose,
                startDate,
                diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
              })
            }
          />
          <DaysField
            value={purpose.durationDays}
            label="Dias"
            onChange={(durationDays) =>
              onChange({
                ...purpose,
                durationDays,
                diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
              })
            }
          />
          <DiagnosisDisclosureFields
            value={purpose.diagnosisDisclosure}
            onChange={(diagnosisDisclosure) => onChange({ ...purpose, diagnosisDisclosure })}
          />
        </>
      )}
      {purpose.kind === "accompaniment" && (
        <>
          <DateField
            label="Data de acompanhamento"
            value={purpose.attendanceDate}
            onChange={(attendanceDate) => onChange({ ...purpose, attendanceDate })}
          />
          <DaysField
            value={purpose.durationDays}
            label="Dias de acompanhamento"
            onChange={(durationDays) => onChange({ ...purpose, durationDays })}
          />
          <p className="text-xs text-clinical-muted">
            O titular é o acompanhante conferido na modalidade de emissão, não o paciente.
          </p>
        </>
      )}
      {purpose.kind === "health_statement" && (
        <>
          <DateField
            label="Data da avaliação"
            value={purpose.evaluationDate}
            onChange={(evaluationDate) => onChange({ ...purpose, evaluationDate })}
          />
          <TextField
            label="Finalidade concreta"
            maxLength={500}
            value={purpose.finality}
            onChange={(finality) =>
              onChange({
                ...purpose,
                finality,
                minimumNecessaryConfirmed: false,
                ordinaryHealthStatementConfirmed: false,
              })
            }
          />
          <TextField
            label="Condição de saúde avaliada"
            value={purpose.assessment}
            onChange={(assessment) =>
              onChange({
                ...purpose,
                assessment,
                minimumNecessaryConfirmed: false,
                ordinaryHealthStatementConfirmed: false,
              })
            }
          />
          <PurposeCheck
            checked={purpose.ordinaryHealthStatementConfirmed}
            onChange={(ordinaryHealthStatementConfirmed) =>
              onChange({ ...purpose, ordinaryHealthStatementConfirmed })
            }
          >
            Confirmo que não é ASO ou avaliação ocupacional regulamentada.
          </PurposeCheck>
          <DiagnosisDisclosureFields
            value={purpose.diagnosisDisclosure}
            onChange={(diagnosisDisclosure) =>
              onChange({ ...purpose, diagnosisDisclosure, minimumNecessaryConfirmed: false })
            }
          />
          <MinimumNecessary
            value={purpose.minimumNecessaryConfirmed}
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
}: {
  purpose: Exclude<RichDocumentPurpose, { kind: "internal_record" }>;
  onChange: (value: Exclude<RichDocumentPurpose, { kind: "internal_record" }>) => void;
}) {
  return (
    <div className="grid gap-3">
      {purpose.kind === "referral" && (
        <>
          <TextField
            label="Serviço de destino"
            maxLength={500}
            value={purpose.destination}
            onChange={(destination) =>
              onChange({
                ...purpose,
                destination,
                minimumNecessaryConfirmed: false,
                diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
              })
            }
          />
          <TextField
            label="Motivo e pergunta clínica"
            value={purpose.reason}
            onChange={(reason) =>
              onChange({ ...purpose, reason, minimumNecessaryConfirmed: false })
            }
          />
          <TextField
            label="Resumo pertinente"
            maxLength={4000}
            value={purpose.summary}
            onChange={(summary) =>
              onChange({ ...purpose, summary, minimumNecessaryConfirmed: false })
            }
          />
          <Field label="Prioridade">
            <Select
              value={purpose.priority}
              onChange={(event) =>
                onChange({
                  ...purpose,
                  priority:
                    event.target.value === "urgent"
                      ? "urgent"
                      : event.target.value === "routine"
                        ? "routine"
                        : "not_specified",
                })
              }
            >
              <option value="not_specified">Não especificada</option>
              <option value="routine">Rotina</option>
              <option value="urgent">Urgente</option>
            </Select>
          </Field>
          <DiagnosisDisclosureFields
            value={purpose.diagnosisDisclosure}
            onChange={(diagnosisDisclosure) =>
              onChange({ ...purpose, diagnosisDisclosure, minimumNecessaryConfirmed: false })
            }
          />
        </>
      )}
      {(purpose.kind === "circumstantial_report" || purpose.kind === "specialized_report") && (
        <>
          <TextField
            label="Destinatário"
            maxLength={500}
            value={purpose.addressee}
            onChange={(addressee) =>
              onChange({
                ...purpose,
                addressee,
                minimumNecessaryConfirmed: false,
                diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
              })
            }
          />
          <TextField
            label="Finalidade do relatório"
            maxLength={500}
            value={purpose.finality}
            onChange={(finality) =>
              onChange({
                ...purpose,
                finality,
                minimumNecessaryConfirmed: false,
                notExpertAssessmentConfirmed: false,
                diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
              })
            }
          />
          <DateField
            label="Início do acompanhamento"
            value={purpose.followUpStart}
            onChange={(followUpStart) => onChange({ ...purpose, followUpStart })}
          />
          <TextField
            label="Evolução clínica"
            maxLength={4000}
            value={purpose.course}
            onChange={(course) =>
              onChange({ ...purpose, course, minimumNecessaryConfirmed: false })
            }
          />
          <TextField
            label="Terapêutica"
            maxLength={4000}
            value={purpose.therapy}
            onChange={(therapy) =>
              onChange({ ...purpose, therapy, minimumNecessaryConfirmed: false })
            }
          />
          <TextField
            label="Prognóstico"
            value={purpose.prognosis}
            onChange={(prognosis) =>
              onChange({ ...purpose, prognosis, minimumNecessaryConfirmed: false })
            }
          />
          <DiagnosisDisclosureFields
            requestOnly
            value={purpose.diagnosisDisclosure}
            onChange={(diagnosisDisclosure) =>
              onChange({ ...purpose, diagnosisDisclosure, minimumNecessaryConfirmed: false })
            }
          />
          <PurposeCheck
            checked={purpose.notExpertAssessmentConfirmed}
            onChange={(notExpertAssessmentConfirmed) =>
              onChange({ ...purpose, notExpertAssessmentConfirmed })
            }
          >
            Confirmo que é relatório assistencial, não laudo pericial ou perícia fiscal oficial.
          </PurposeCheck>
        </>
      )}
      {purpose.kind === "specialized_report" && (
        <>
          {(
            [
              ["results", "Exames e resultados"],
              ["discussion", "Discussão técnica"],
              ["references", "Referências verificadas"],
              ["legalBasis", "Legislação aplicável ou justificativa de inaplicabilidade"],
              ["conclusion", "Conclusão"],
            ] as const
          ).map(([field, label]) => (
            <TextField
              key={field}
              label={label}
              maxLength={field === "legalBasis" || field === "conclusion" ? 2000 : 4000}
              value={purpose[field]}
              onChange={(value) =>
                onChange({ ...purpose, [field]: value, minimumNecessaryConfirmed: false })
              }
            />
          ))}
        </>
      )}
      {purpose.kind === "guidance" && (
        <>
          <TextField
            label="Orientações ao paciente"
            maxLength={4000}
            value={purpose.instructions}
            onChange={(instructions) =>
              onChange({ ...purpose, instructions, minimumNecessaryConfirmed: false })
            }
          />
          <TextField
            label="Retorno e sinais de alerta"
            value={purpose.returnAdvice}
            onChange={(returnAdvice) =>
              onChange({ ...purpose, returnAdvice, minimumNecessaryConfirmed: false })
            }
          />
        </>
      )}
      <MinimumNecessary
        value={purpose.minimumNecessaryConfirmed}
        onChange={(minimumNecessaryConfirmed) =>
          onChange({ ...purpose, minimumNecessaryConfirmed })
        }
      />
    </div>
  );
}
