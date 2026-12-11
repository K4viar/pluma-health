import { useMemo, useState, type ReactNode, type Dispatch, type SetStateAction } from "react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorActionButton,
  CalculatorBadge,
  CalculatorCanvas,
  useAsyncClinicalEvaluation,
  useFormFieldErrors,
  CalculatorField,
  CalculatorGrid,
  CalculatorNote,
  CalculatorNumberInput,
  CalculatorPanel,
  CalculatorResult,
  CalculatorSegmentedControl,
  CalculatorStack,
  CalculatorFormStatus,
  CalculatorResultNavigation,
} from "../../../shared/components/calculator/index";

import { evaluateTraumaImagingRules } from "@pluma/medcalc-core/apps/emergency-trauma/trauma-imaging-rules/calculate";
import {
  parseTraumaImagingForm,
  confirmUnmarkedFindingsAbsent,
  getUnansweredFindingCount,
  INITIAL_TRAUMA_IMAGING_FORM,
  TRAUMA_CHECKS,
  type TraumaBooleanKey,
  type TraumaCheckDefinition,
  type TraumaFindingAnswer,
  type TraumaImagingFormInput,
} from "./form";
import CopyButton from "../../../shared/components/ui/CopyButton";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import { getTraumaFindingReview } from "./resultCopy";
import { CalculatorBooleanChoice } from "../../../shared/components/calculator/CalculatorBooleanChoice";

import PecarnApp from "./pecarn-head-trauma/App";
import { metadata as pecarnMetadata } from "@pluma/medcalc-core/apps/emergency-trauma/trauma-imaging-rules/pecarn-head-trauma/metadata";

const MODES = [
  { value: "canadian-ct-head", label: "CT Head" },
  { value: "canadian-c-spine", label: "C-Spine" },
  { value: "nexus-c-spine", label: "NEXUS" },
  { value: "ottawa-ankle", label: "Ottawa ankle" },
  { value: "ottawa-knee", label: "Ottawa knee" },
] as const;

const INSTRUMENTS = [...MODES, { value: pecarnMetadata.id, label: "PECARN" }];

function findingTone(kind: TraumaCheckDefinition["kind"]) {
  if (kind === "exclusion") return "danger" as const;
  if (kind === "applicability") return "success" as const;
  return "info" as const;
}

function FindingBadge({
  answer,
  kind,
}: {
  answer: TraumaFindingAnswer;
  kind: TraumaCheckDefinition["kind"];
}) {
  if (answer === null) return <CalculatorBadge tone="warning">Não avaliado</CalculatorBadge>;
  if (!answer) return <CalculatorBadge>Ausente</CalculatorBadge>;
  return <CalculatorBadge tone={findingTone(kind)}>Presente</CalculatorBadge>;
}

function NumericInputs({
  input,
  onChange,
  fieldErrors,
}: {
  fieldErrors: Record<string, string>;
  input: TraumaImagingFormInput;
  onChange: Dispatch<SetStateAction<TraumaImagingFormInput>>;
}) {
  const { fieldProps } = useFormFieldErrors(fieldErrors);
  const shouldShowAge =
    input.mode === "canadian-ct-head" ||
    input.mode === "canadian-c-spine" ||
    input.mode === "ottawa-ankle" ||
    input.mode === "ottawa-knee";
  const shouldShowInjuryAge = input.mode === "ottawa-ankle" || input.mode === "ottawa-knee";

  if (!shouldShowAge && !shouldShowInjuryAge) return null;

  return (
    <CalculatorPanel title="Dados numéricos">
      <CalculatorStack space="compact">
        {shouldShowAge ? (
          <CalculatorField label="Idade" htmlFor="trauma-age" {...fieldProps("ageYears")}>
            <CalculatorNumberInput
              id="trauma-age"
              inputMode="numeric"
              min={0}
              max={130}
              step={1}
              unit="anos"
              value={input.ageYears}
              onChange={(ageYears) => onChange((previous) => ({ ...previous, ageYears }))}
            />
          </CalculatorField>
        ) : null}

        {input.mode === "canadian-ct-head" ? (
          <>
            <CalculatorField
              label="GCS na apresentação"
              htmlFor="trauma-gcs"
              {...fieldProps("gcsAtPresentation")}
            >
              <CalculatorNumberInput
                id="trauma-gcs"
                inputMode="numeric"
                min={3}
                max={15}
                step={1}
                value={input.gcsAtPresentation}
                onChange={(gcsAtPresentation) =>
                  onChange((previous) => ({ ...previous, gcsAtPresentation }))
                }
              />
            </CalculatorField>
            <CalculatorField
              label="Vômitos"
              htmlFor="trauma-vomit"
              {...fieldProps("vomitingEpisodes")}
            >
              <CalculatorNumberInput
                id="trauma-vomit"
                inputMode="numeric"
                min={0}
                step={1}
                unit="episódios"
                value={input.vomitingEpisodes}
                onChange={(vomitingEpisodes) =>
                  onChange((previous) => ({ ...previous, vomitingEpisodes }))
                }
              />
            </CalculatorField>
            <CalculatorField
              label="Amnésia retrógrada"
              htmlFor="trauma-amnesia"
              {...fieldProps("retrogradeAmnesiaMinutes")}
            >
              <CalculatorNumberInput
                id="trauma-amnesia"
                inputMode="numeric"
                min={0}
                step={1}
                unit="min"
                value={input.retrogradeAmnesiaMinutes}
                onChange={(retrogradeAmnesiaMinutes) =>
                  onChange((previous) => ({ ...previous, retrogradeAmnesiaMinutes }))
                }
              />
            </CalculatorField>
          </>
        ) : null}

        {shouldShowInjuryAge ? (
          <CalculatorField
            label="Tempo desde a lesão"
            htmlFor="trauma-injury-age"
            {...fieldProps(
              input.mode === "ottawa-ankle" ? "ankleInjuryAgeDays" : "kneeInjuryAgeDays",
            )}
          >
            <CalculatorNumberInput
              id="trauma-injury-age"
              inputMode="decimal"
              min={0}
              step={0.5}
              unit="dias"
              value={
                input.mode === "ottawa-ankle" ? input.ankleInjuryAgeDays : input.kneeInjuryAgeDays
              }
              onChange={(injuryAgeDays) =>
                onChange((previous) =>
                  input.mode === "ottawa-ankle"
                    ? { ...previous, ankleInjuryAgeDays: injuryAgeDays }
                    : { ...previous, kneeInjuryAgeDays: injuryAgeDays },
                )
              }
            />
          </CalculatorField>
        ) : null}
      </CalculatorStack>
    </CalculatorPanel>
  );
}

export default function App({ meta, tool, onToolChange }: CalculatorAppProps) {
  const [localSelection, setLocalSelection] = useState<string>(INITIAL_TRAUMA_IMAGING_FORM.mode);
  const selection = tool?.selection ?? localSelection;
  const selector = (
    <CalculatorPanel
      title="Regra de imagem"
      subtitle="Use apenas em pacientes que se enquadram na população da regra selecionada."
    >
      <div data-calculator-instrument>
        <CalculatorSegmentedControl
          aria-label="Regra de imagem no trauma"
          tone="info"
          value={selection}
          onChange={onToolChange ?? setLocalSelection}
          items={INSTRUMENTS}
        />
      </div>
    </CalculatorPanel>
  );

  if (selection === pecarnMetadata.id) {
    return (
      <CalculatorStack>
        {selector}
        <PecarnApp meta={pecarnMetadata} />
      </CalculatorStack>
    );
  }

  const mode =
    MODES.find(({ value }) => value === selection)?.value ?? INITIAL_TRAUMA_IMAGING_FORM.mode;
  return (
    <TraumaImagingForm
      key={onToolChange ? undefined : mode}
      meta={meta}
      tool={tool}
      mode={mode}
      selector={selector}
    />
  );
}

function TraumaImagingForm({
  meta,
  tool,
  mode,
  selector,
}: CalculatorAppProps & { mode: TraumaImagingFormInput["mode"]; selector: ReactNode }) {
  const [draft, setInput] = useState<TraumaImagingFormInput>(() => ({
    ...INITIAL_TRAUMA_IMAGING_FORM,
  }));
  const input = useMemo(() => ({ ...draft, mode }), [draft, mode]);
  const parsed = useMemo(() => parseTraumaImagingForm(input), [input]);
  const { fieldProps, showAllFieldErrors } = useFormFieldErrors(parsed.fieldErrors);
  const clinicalInput = parsed.input;
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(
    evaluateTraumaImagingRules,
    clinicalInput,
  );
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;
  const unansweredCount = getUnansweredFindingCount(input);
  const numericReview = [
    ...(clinicalInput && "ageYears" in clinicalInput
      ? [{ label: "Idade", value: String(clinicalInput.ageYears), unit: "anos" }]
      : []),
    ...(clinicalInput && "gcsAtPresentation" in clinicalInput
      ? [{ label: "GCS na apresentação", value: String(clinicalInput.gcsAtPresentation) }]
      : []),
    ...(clinicalInput && "vomitingEpisodes" in clinicalInput
      ? [{ label: "Episódios de vômitos", value: String(clinicalInput.vomitingEpisodes) }]
      : []),
    ...(clinicalInput && "retrogradeAmnesiaMinutes" in clinicalInput
      ? [
          {
            label: "Amnésia retrógrada",
            value: String(clinicalInput.retrogradeAmnesiaMinutes),
            unit: "min",
          },
        ]
      : []),
    ...(clinicalInput && "injuryAgeDays" in clinicalInput
      ? [{ label: "Tempo desde a lesão", value: String(clinicalInput.injuryAgeDays), unit: "dias" }]
      : []),
  ];

  const numericFields: {
    key:
      | "ageYears"
      | "gcsAtPresentation"
      | "vomitingEpisodes"
      | "retrogradeAmnesiaMinutes"
      | "ankleInjuryAgeDays"
      | "kneeInjuryAgeDays";
    id: string;
    label: string;
  }[] = [
    ...(input.mode !== "nexus-c-spine"
      ? [{ key: "ageYears" as const, id: "trauma-age", label: "Idade" }]
      : []),
    ...(input.mode === "canadian-ct-head"
      ? [
          { key: "gcsAtPresentation" as const, id: "trauma-gcs", label: "GCS na apresentação" },
          { key: "vomitingEpisodes" as const, id: "trauma-vomit", label: "Vômitos" },
          {
            key: "retrogradeAmnesiaMinutes" as const,
            id: "trauma-amnesia",
            label: "Amnésia retrógrada",
          },
        ]
      : []),
    ...(input.mode === "ottawa-ankle" || input.mode === "ottawa-knee"
      ? [
          {
            key:
              input.mode === "ottawa-ankle"
                ? ("ankleInjuryAgeDays" as const)
                : ("kneeInjuryAgeDays" as const),
            id: "trauma-injury-age",
            label: "Tempo desde a lesão",
          },
        ]
      : []),
  ];

  const reviewItems = [
    ...numericFields
      .filter((field) => parsed.fieldErrors[field.key] || !input[field.key].trim())
      .map((field) => ({
        controlId: field.id,
        label: field.label,
        kind: input[field.key].trim() ? ("invalid" as const) : ("missing" as const),
      })),
    ...TRAUMA_CHECKS[input.mode]
      .filter((check) => input[check.field] === null)
      .map((check) => ({
        controlId: `trauma-${check.field}`,
        label: check.label,
        kind: "missing" as const,
      })),
  ];

  const reviewState = result
    ? ("current" as const)
    : reviewItems.some((item) => item.kind === "invalid") || failureReason
      ? ("invalid" as const)
      : clinicalInput
        ? ("calculating" as const)
        : unansweredCount
          ? ("awaiting-confirmation" as const)
          : ("incomplete" as const);

  const updateFinding = (field: TraumaBooleanKey, checked: boolean) => {
    setInput((previous) => ({ ...previous, [field]: checked }));
  };

  return (
    <CalculatorCanvas onValidate={showAllFieldErrors}>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          {selector}

          <CalculatorFormStatus state={reviewState} items={reviewItems} />
          <CalculatorResultNavigation state={reviewState} resultId="trauma-result" />
          <NumericInputs
            key={input.mode}
            input={input}
            onChange={setInput}
            fieldErrors={parsed.fieldErrors}
          />

          <CalculatorPanel title="Achados e critérios">
            <CalculatorStack>
              <CalculatorNote tone="info">
                Selecione Sim ou Não para cada achado. Tocar novamente na resposta selecionada deixa
                o achado sem resposta. O botão abaixo confirma explicitamente a ausência dos achados
                ainda não avaliados.
              </CalculatorNote>
              {input.mode === "canadian-c-spine" || input.mode === "nexus-c-spine" ? (
                <CalculatorNote tone="info">
                  Divergência de contexto: o protocolo brasileiro de trauma da SESA/ES (2026)
                  orienta manter suspeita e considerar TC cervical em dor, parestesias ou alteração
                  da consciência. Uma regra negativa não substitui estabilização, exame clínico,
                  protocolo local ou avaliação médica.
                </CalculatorNote>
              ) : null}
              {TRAUMA_CHECKS[input.mode].map((check) => (
                <CalculatorBooleanChoice
                  key={check.field}
                  id={`trauma-${check.field}`}
                  error={fieldProps(check.field).error}
                  value={input[check.field]}
                  onChange={(value) =>
                    value === null
                      ? setInput((previous) => ({ ...previous, [check.field]: null }))
                      : updateFinding(check.field, value)
                  }
                  label={check.label}
                  description={"description" in check ? check.description : undefined}
                  tone={findingTone(check.kind)}
                  badge={<FindingBadge answer={input[check.field]} kind={check.kind} />}
                />
              ))}
              <CalculatorActionButton
                fullWidth
                disabled={unansweredCount === 0}
                onClick={() =>
                  setInput((previous) => confirmUnmarkedFindingsAbsent(previous, input.mode))
                }
              >
                {unansweredCount === 0
                  ? "Todos os achados foram avaliados"
                  : `Confirmar ${unansweredCount} ${unansweredCount === 1 ? "achado sem resposta" : "achados sem resposta"} como ${unansweredCount === 1 ? "ausente" : "ausentes"}`}
              </CalculatorActionButton>
            </CalculatorStack>
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack className="lg:sticky lg:top-4">
          {result ? (
            <CalculatorResult
              id="trauma-result"
              actions={
                <CopyButton
                  feedbackKey={JSON.stringify({ result, input })}
                  getText={() =>
                    formatClinicalResultCopy({
                      name:
                        tool?.name ??
                        MODES.find((modeLocal) => modeLocal.value === input.mode)?.label ??
                        meta.name,
                      version: tool?.version ?? meta.version,
                      results: [
                        {
                          label: "Recomendação",
                          value:
                            result.recommendation === "image"
                              ? "Imagem"
                              : result.recommendation === "no-image"
                                ? "Sem imagem"
                                : "Não aplicável",
                        },
                        ...result.inapplicabilityReasons.map((value) => ({
                          label: "Motivo de não aplicabilidade",
                          value,
                        })),
                        ...result.triggeredCriteria.map((value) => ({
                          label: "Critério presente",
                          value,
                        })),
                        ...result.limitations.map((value) => ({ label: "Limitação", value })),
                        ...(input.mode === "canadian-c-spine" || input.mode === "nexus-c-spine"
                          ? [
                              {
                                label: "Divergência de contexto",
                                value:
                                  "O protocolo brasileiro de trauma da SESA/ES (2026) orienta manter suspeita e considerar TC cervical em dor, parestesias ou alteração da consciência. Uma regra negativa não substitui estabilização, exame clínico, protocolo local ou avaliação médica.",
                              },
                            ]
                          : []),
                      ],

                      inputs: [...numericReview, ...getTraumaFindingReview(input)],
                      interpretation: result.interpretation,
                      references: tool?.references ?? meta.references,
                    })
                  }
                />
              }
              title={
                tool?.name ??
                MODES.find((modeLocal2) => modeLocal2.value === input.mode)?.label ??
                meta.name
              }
              tone={
                result.recommendation === "image"
                  ? "danger"
                  : result.recommendation === "no-image"
                    ? "success"
                    : "warning"
              }
              value={
                result.recommendation === "image"
                  ? "Imagem"
                  : result.recommendation === "no-image"
                    ? "Sem imagem"
                    : "Não aplicável"
              }
              inputs={[
                ...(clinicalInput && "ageYears" in clinicalInput
                  ? [{ label: "Idade", value: String(clinicalInput.ageYears), unit: "anos" }]
                  : []),
                ...(clinicalInput && "gcsAtPresentation" in clinicalInput
                  ? [
                      {
                        label: "GCS na apresentação",
                        value: String(clinicalInput.gcsAtPresentation),
                      },
                    ]
                  : []),
                ...(clinicalInput && "vomitingEpisodes" in clinicalInput
                  ? [
                      {
                        label: "Episódios de vômitos",
                        value: String(clinicalInput.vomitingEpisodes),
                      },
                    ]
                  : []),
                ...(clinicalInput && "retrogradeAmnesiaMinutes" in clinicalInput
                  ? [
                      {
                        label: "Amnésia retrógrada",
                        value: String(clinicalInput.retrogradeAmnesiaMinutes),
                        unit: "min",
                      },
                    ]
                  : []),
                ...(clinicalInput && "injuryAgeDays" in clinicalInput
                  ? [
                      {
                        label: "Tempo desde a lesão",
                        value: String(clinicalInput.injuryAgeDays),
                        unit: "dias",
                      },
                    ]
                  : []),
                ...TRAUMA_CHECKS[input.mode].map((finding) => ({
                  label: finding.label,
                  value:
                    input[finding.field] === true
                      ? "Presente"
                      : input[finding.field] === false
                        ? "Ausente"
                        : "Não avaliado",
                })),
              ]}
              summary={result.interpretation.summary}
              recommendations={result.interpretation.recommendations}
            >
              <ul className="list-inside list-disc space-y-1 text-sm text-clinical-muted">
                {result.limitations.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </CalculatorResult>
          ) : failureReason ? (
            <CalculatorNote aria-label="Entradas inválidas" tone="danger">
              {failureReason}
            </CalculatorNote>
          ) : clinicalInput ? (
            isLoading ? (
              <CalculatorNote tone="neutral">
                <output>Calculando…</output>
              </CalculatorNote>
            ) : null
          ) : (
            <CalculatorNote aria-label="Dados incompletos" tone="neutral">
              Preencha os dados numéricos e confirme explicitamente todos os achados relevantes
              antes de exibir um resultado.
            </CalculatorNote>
          )}
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
}
