import { Struct } from "effect";
import * as React from "react";
import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  useFormFieldErrors,
  CalculatorField,
  CalculatorGrid,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorNumberInput,
  CalculatorOptionButton,
  CalculatorPanel,
  CalculatorResult,
  CalculatorScoreScale,
  CalculatorStack,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  useLeanScoreBands,
} from "../../../shared/components/calculator/index";

import {
  COMPONENT_LABELS,
  CONSISTENCY_OPTIONS,
  LIMITATIONS,
  POSITION_OPTIONS,
  STATION_OPTIONS,
} from "./content";
import { evaluateBishopScore } from "@pluma/medcalc-core/apps/obstetrics-fetal/bishop-score/calculate";
import { parseBishopScoreForm, INITIAL_BISHOP_FORM_INPUT, type BishopScoreFormInput } from "./form";
import {
  bishopResultSchema,
  type BishopScoreResult,
} from "@pluma/medcalc-core/apps/obstetrics-fetal/bishop-score/schema";
import { CalculatorClearSelectionButton } from "../../../shared/components/calculator/CalculatorClearSelectionButton";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import CopyButton from "../../../shared/components/ui/CopyButton";
import { getBishopReviewItems } from "./presentation";

const EMPTY_COMPONENTS = {
  dilation: null,
  effacement: null,
  station: null,
  consistency: null,
  position: null,
} satisfies Record<keyof BishopScoreResult["components"], number | null>;
const componentNames = Struct.keys(bishopResultSchema.fields.components.fields);

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const [input, setInput] = useState<BishopScoreFormInput>(INITIAL_BISHOP_FORM_INPUT);

  const parsed = useMemo(() => parseBishopScoreForm(input), [input]);
  const { fieldProps, showAllFieldErrors } = useFormFieldErrors(parsed.fieldErrors);

  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateBishopScore, parsed.input);
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;
  const reviewState = result
    ? "current"
    : failureReason || parsed.status === "invalid"
      ? "invalid"
      : parsed.input
        ? "calculating"
        : "incomplete";
  const scoreBands = useLeanScoreBands(meta.id);
  const maxScore = scoreBands.at(-1)?.max;

  const updateField = <TKey extends keyof BishopScoreFormInput>(
    field: TKey,
    value: BishopScoreFormInput[TKey],
  ) => {
    setInput((prev) => ({ ...prev, [field]: value }));
  };
  const resultTone = result
    ? result.interpretation.severity === "none"
      ? "success"
      : result.interpretation.severity === "low"
        ? "warning"
        : "danger"
    : "neutral";

  const reviewItems = getBishopReviewItems(input, parsed.fieldErrors);
  const copyText = result
    ? formatClinicalResultCopy({
        name: "Bishop Score",
        version: meta.version,
        results: [
          { label: "Escore", value: String(result.totalScore), unit: "pontos" },
          ...componentNames.map((key) => ({
            label: COMPONENT_LABELS[key],
            value: String(result.components[key]),
            unit: "pontos",
          })),
          ...LIMITATIONS.map((value) => ({ label: "Limitação", value })),
        ],
        inputs: [
          { label: "Dilatação", value: input.dilationCm, unit: "cm" },
          { label: "Apagamento", value: input.effacementPercent, unit: "%" },
          {
            label: "Estação",
            value:
              STATION_OPTIONS.find(
                (option) =>
                  (option.value === -1 && input.station === 0) || option.value === input.station,
              )?.label ?? String(input.station),
          },
          {
            label: "Consistência",
            value:
              CONSISTENCY_OPTIONS.find((option) => option.value === input.consistency)?.label ?? "",
          },
          {
            label: "Posição",
            value: POSITION_OPTIONS.find((option) => option.value === input.position)?.label ?? "",
          },
        ],
        interpretation: result.interpretation,
        references: meta.references,
      })
    : "";

  return (
    <CalculatorCanvas onValidate={showAllFieldErrors}>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorFormStatus state={reviewState} items={reviewItems} />
          <CalculatorResultNavigation state={reviewState} resultId="bishop-result" />
          <CalculatorPanel
            title="Critérios"
            subtitle="Avaliação cervical pré-indução do trabalho de parto."
          >
            <CalculatorStack space="comfortable">
              <CalculatorField
                label="Dilatação (cm)"
                htmlFor="bishop-dilation"
                {...fieldProps("dilationCm")}
              >
                <CalculatorNumberInput
                  id="bishop-dilation"
                  min="0"
                  max="10"
                  step="1"
                  inputMode="numeric"
                  unit="cm"
                  value={input.dilationCm}
                  onChange={(value) => updateField("dilationCm", value)}
                />
              </CalculatorField>

              <CalculatorField
                label="Apagamento (%)"
                htmlFor="bishop-effacement"
                {...fieldProps("effacementPercent")}
              >
                <CalculatorNumberInput
                  id="bishop-effacement"
                  min="0"
                  max="100"
                  step="10"
                  inputMode="numeric"
                  unit="%"
                  value={input.effacementPercent}
                  onChange={(value) => updateField("effacementPercent", value)}
                />
              </CalculatorField>

              <CalculatorField
                legend="Estação"
                as="fieldset"
                {...fieldProps("station")}
                action={
                  input.station !== null ? (
                    <CalculatorClearSelectionButton
                      label="Estação"
                      onClear={() => updateField("station", null)}
                    />
                  ) : undefined
                }
              >
                <div className="grid grid-cols-2 gap-2">
                  {STATION_OPTIONS.map((option) => {
                    const isSelected =
                      (option.value === -1 && (input.station === -1 || input.station === 0)) ||
                      (option.value === 1 && input.station !== null && input.station >= 1) ||
                      option.value === input.station;

                    return (
                      <CalculatorOptionButton
                        key={option.label}
                        id={option.value === -3 ? "bishop-station" : undefined}
                        title={option.label}
                        selected={isSelected}
                        tone="rose"
                        onClick={() => updateField("station", option.value)}
                      />
                    );
                  })}
                </div>
              </CalculatorField>

              <CalculatorField
                legend="Consistência"
                as="fieldset"
                {...fieldProps("consistency")}
                action={
                  input.consistency !== null ? (
                    <CalculatorClearSelectionButton
                      label="Consistência"
                      onClear={() => updateField("consistency", null)}
                    />
                  ) : undefined
                }
              >
                <div className="grid grid-cols-3 gap-2">
                  {CONSISTENCY_OPTIONS.map((option) => (
                    <CalculatorOptionButton
                      key={option.value}
                      title={option.label}
                      id={option.value === "firm" ? "bishop-consistency" : undefined}
                      selected={input.consistency === option.value}
                      tone="rose"
                      onClick={() => updateField("consistency", option.value)}
                    />
                  ))}
                </div>
              </CalculatorField>

              <CalculatorField
                legend="Posição"
                as="fieldset"
                {...fieldProps("position")}
                action={
                  input.position !== null ? (
                    <CalculatorClearSelectionButton
                      label="Posição"
                      onClear={() => updateField("position", null)}
                    />
                  ) : undefined
                }
              >
                <div className="grid grid-cols-3 gap-2">
                  {POSITION_OPTIONS.map((option) => (
                    <CalculatorOptionButton
                      key={option.value}
                      title={option.label}
                      id={option.value === "posterior" ? "bishop-position" : undefined}
                      selected={input.position === option.value}
                      tone="rose"
                      onClick={() => updateField("position", option.value)}
                    />
                  ))}
                </div>
              </CalculatorField>
            </CalculatorStack>
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack>
          <div id="bishop-result" tabIndex={-1}>
            <CalculatorResult
              actions={
                result ? (
                  <CopyButton text={copyText} feedbackKey={copyText} label="Copiar Bishop" />
                ) : undefined
              }
              title="Bishop Score"
              tone={resultTone}
              status={result ? "current" : "incomplete"}
              inputs={
                result
                  ? [
                      { label: COMPONENT_LABELS.dilation, value: input.dilationCm, unit: "cm" },
                      {
                        label: COMPONENT_LABELS.effacement,
                        value: input.effacementPercent,
                        unit: "%",
                      },
                      {
                        label: COMPONENT_LABELS.station,
                        value:
                          STATION_OPTIONS.find(
                            (option) =>
                              (option.value === -1 &&
                                (input.station === -1 || input.station === 0)) ||
                              option.value === input.station,
                          )?.label ?? "",
                      },
                      {
                        label: COMPONENT_LABELS.consistency,
                        value:
                          CONSISTENCY_OPTIONS.find((option) => option.value === input.consistency)
                            ?.label ?? "",
                      },
                      {
                        label: COMPONENT_LABELS.position,
                        value:
                          POSITION_OPTIONS.find((option) => option.value === input.position)
                            ?.label ?? "",
                      },
                    ]
                  : undefined
              }
              value={<span data-testid="bishop-total-score">{result?.totalScore ?? "—"}</span>}
              summary={
                result?.interpretation.summary ??
                (failureReason ? (
                  <span role="alert">{failureReason}</span>
                ) : isLoading ? (
                  "Calculando Bishop Score…"
                ) : parsed.input === null ? (
                  "Preencha todos os componentes do Bishop Score."
                ) : undefined)
              }
              aria-busy={isLoading || undefined}
              {...(result ? { recommendations: result.interpretation.recommendations } : {})}
              badge="Bishop Score"
            >
              {result && maxScore != null ? (
                <CalculatorScoreScale
                  ariaLabel="Escala visual do Bishop Score"
                  value={result.totalScore}
                  min={0}
                  max={maxScore}
                  bands={scoreBands}
                  valueLabel={`${result.totalScore}/${maxScore}`}
                  emptyLabel="Score indisponível"
                />
              ) : null}
            </CalculatorResult>
          </div>

          <CalculatorPanel title="Componentes" subtitle="Distribuição da pontuação por domínio.">
            <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
              {componentNames.map((key) => (
                <CalculatorMetricCard
                  key={key}
                  label={COMPONENT_LABELS[key]}
                  value={(result?.components ?? EMPTY_COMPONENTS)[key] ?? "—"}
                />
              ))}
            </div>
          </CalculatorPanel>

          <CalculatorNote title="Nota de limitação clínica" tone="warning">
            <ul className="list-inside list-disc space-y-1">
              {LIMITATIONS.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </CalculatorNote>
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;
