import * as React from "react";
import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorGrid,
  CalculatorField,
  CalculatorNote,
  CalculatorOptionButton,
  CalculatorPanel,
  CalculatorResult,
  CalculatorScoreScale,
  CalculatorSegmentedControl,
  CalculatorStack,
  CalculatorTablePanel,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  useLeanScoreBands,
} from "../../../shared/components/calculator/index";

import {
  COMPONENTS,
  TIME_MINUTE_OPTIONS,
} from "@pluma/medcalc-presentation/instruments/apgar-score";
import { evaluateApgarScore } from "@pluma/medcalc-core/apps/neonatal-pediatrics/apgar-score/calculate";
import { buildApgarScoreInput, INITIAL_APGAR_SCORE_FORM, type ApgarScoreFormInput } from "./form";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import CopyButton from "../../../shared/components/ui/CopyButton";
import { getApgarReviewItems } from "./presentation";

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const [input, setInput] = useState<ApgarScoreFormInput>(INITIAL_APGAR_SCORE_FORM);

  const clinicalInput = useMemo(() => buildApgarScoreInput(input), [input]);
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateApgarScore, clinicalInput);
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;
  const reviewState = result
    ? "current"
    : failureReason
      ? "invalid"
      : clinicalInput
        ? "calculating"
        : "incomplete";
  const scoreBands = useLeanScoreBands(meta.id);
  const maxScore = scoreBands.at(-1)?.max;

  const updateField = <TKey extends keyof ApgarScoreFormInput>(
    field: TKey,
    value: ApgarScoreFormInput[TKey],
  ) => {
    setInput((prev) => ({ ...prev, [field]: value }));
  };

  const resultTone = result
    ? result.interpretation.severity === "none"
      ? "success"
      : result.interpretation.severity === "high"
        ? "danger"
        : "warning"
    : "neutral";

  const reviewItems = getApgarReviewItems(input);
  const reviewedInputs = result
    ? [
        { label: "Minuto da avaliação", value: input.timeMinute, unit: "min" },
        ...COMPONENTS.map((component) => ({
          label: component.title,
          value:
            component.options.find((option) => String(option.value) === input[component.key])
              ?.label ?? "",
        })),
      ]
    : [];
  const copyText = result
    ? formatClinicalResultCopy({
        name: "Escore de Apgar",
        version: meta.version,
        results: [
          { label: "Escore de Apgar", value: String(result.totalScore), unit: "pontos" },
          ...Object.entries(result.components).map(([key, value]) => ({
            label: getComponentTitle(key),
            value: String(value),
            unit: "pontos",
          })),
        ],
        inputs: reviewedInputs,
        interpretation: result.interpretation,
        references: meta.references,
      })
    : "";

  return (
    <CalculatorCanvas>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorFormStatus state={reviewState} items={reviewItems} />
          <CalculatorResultNavigation state={reviewState} resultId="apgar-result" />
          <CalculatorPanel
            title="Momento"
            subtitle="Registre 1 e 5 min para todos; repita em 10, 15 e 20 min apenas se o Apgar de 5 min for <7. O escore não orienta o início da reanimação."
          >
            <CalculatorField legend="Minuto da avaliação" as="fieldset">
              <CalculatorSegmentedControl
                id="apgar-minute"
                tone="success"
                value={input.timeMinute}
                onChange={(value) => updateField("timeMinute", value)}
                items={TIME_MINUTE_OPTIONS}
                aria-label="Minuto da avaliação de Apgar"
              />
            </CalculatorField>
          </CalculatorPanel>

          {COMPONENTS.map((component) => (
            <CalculatorPanel key={component.key} title={component.title}>
              <fieldset className="m-0 min-w-0 border-0 p-0">
                <legend className="sr-only">Opções de {component.title}</legend>
                <CalculatorStack space="tight">
                  {component.options.map((option) => (
                    <CalculatorOptionButton
                      key={option.value}
                      id={option.value === 0 ? `apgar-${component.key}` : undefined}
                      title={`${component.title} ${option.value}`}
                      description={option.label}
                      tone="success"
                      selected={input[component.key] === String(option.value)}
                      onClick={() => updateField(component.key, String(option.value))}
                    />
                  ))}
                </CalculatorStack>
              </fieldset>
            </CalculatorPanel>
          ))}
        </CalculatorStack>

        <CalculatorStack>
          {result ? (
            <div id="apgar-result" tabIndex={-1}>
              <CalculatorResult
                actions={<CopyButton text={copyText} feedbackKey={copyText} label="Copiar Apgar" />}
                title="Escore de Apgar"
                tone={resultTone}
                inputs={[
                  {
                    label: "Minuto da avaliação",
                    value: input.timeMinute,
                    unit: "min",
                  },
                  ...COMPONENTS.map((component) => ({
                    label: component.title,
                    value:
                      component.options.find(
                        (option) => option.value === Number(input[component.key]),
                      )?.label ?? "",
                  })),
                ]}
                value={<span data-testid="apgar-total-score">{result.totalScore}</span>}
                badge={maxScore != null ? `0–${maxScore}` : undefined}
                summary={result.interpretation.summary}
                recommendations={result.interpretation.recommendations}
              >
                {maxScore != null ? (
                  <CalculatorScoreScale
                    ariaLabel="Escala visual do Escore de Apgar"
                    value={result.totalScore}
                    min={0}
                    max={maxScore}
                    bands={scoreBands}
                    valueLabel={`${result.totalScore}/${maxScore}`}
                  />
                ) : null}
              </CalculatorResult>
            </div>
          ) : failureReason ? (
            <CalculatorNote title="Cálculo indisponível" tone="danger">
              <span role="alert">{failureReason}</span>
            </CalculatorNote>
          ) : isLoading ? (
            <output aria-label="Calculando Apgar" aria-busy="true">
              Calculando Apgar…
            </output>
          ) : clinicalInput === null ? (
            <CalculatorNote title="Entrada incompleta" tone="info">
              Selecione os cinco componentes do Apgar para calcular o escore.
            </CalculatorNote>
          ) : null}

          {result ? (
            <CalculatorTablePanel
              title="Detalhamento por componente"
              subtitle="Pontuação consolidada por critério."
            >
              <table className="min-w-full divide-y divide-clinical-border text-sm">
                <thead className="bg-clinical-bg">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold text-clinical-text">
                      Componente
                    </th>
                    <th className="px-3 py-2 text-left font-semibold text-clinical-text">Pontos</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-clinical-border bg-clinical-surface">
                  {Object.entries(result.components).map(([key, value]) => (
                    <tr key={key}>
                      <td className="px-3 py-2 text-clinical-text">{getComponentTitle(key)}</td>
                      <td className="px-3 py-2 font-semibold text-clinical-text">{value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CalculatorTablePanel>
          ) : null}

          {result ? (
            <CalculatorNote title="Nota de segurança" tone="warning">
              <ul className="list-inside list-disc space-y-1">
                {result.interpretation.warnings.map((warning) => (
                  <li key={warning.message}>{warning.message}</li>
                ))}
              </ul>
            </CalculatorNote>
          ) : null}
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;

const getComponentTitle = (key: string) =>
  COMPONENTS.find((component) => component.key === key)?.title ?? key;
