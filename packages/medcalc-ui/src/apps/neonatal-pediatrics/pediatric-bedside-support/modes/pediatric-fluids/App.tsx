import * as React from "react";
import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  useFormFieldErrors,
  CalculatorField,
  CalculatorGrid,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorNumberInput,
  CalculatorPanel,
  CalculatorResult,
  CalculatorSegmentedControl,
  CalculatorStack,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
} from "../../../../../shared/components/calculator/index";

import { evaluatePediatricFluids } from "@pluma/medcalc-core/apps/neonatal-pediatrics/pediatric-bedside-support/modes/pediatric-fluids/calculate";
import { parsePediatricFluidsForm, type PediatricFluidsFormInput } from "./form";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { formatFluidsResultCopy } from "./resultCopy";

const INITIAL_FORM: PediatricFluidsFormInput = {
  ageMonths: "",
  weightKg: "",
  bolusMlPerKg: "",
  bolusIndicated: "",
  dehydrationPercent: "",
  highRiskContext: "",
};

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const [input, setInput] = useState<PediatricFluidsFormInput>(INITIAL_FORM);
  const parsed = useMemo(() => parsePediatricFluidsForm(input), [input]);
  const { fieldProps, showAllFieldErrors } = useFormFieldErrors(parsed.fieldErrors);
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(
    evaluatePediatricFluids,
    parsed.input,
  );
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;

  const resultInputs = [
    { label: "Idade cronológica", value: input.ageMonths, unit: "meses" },
    { label: "Peso de cálculo", value: input.weightKg, unit: "kg" },
    { label: "Indicação de bolus", value: input.bolusIndicated === "yes" ? "Sim" : "Não" },
    ...(input.bolusIndicated === "yes"
      ? [{ label: "Bolus selecionado", value: input.bolusMlPerKg, unit: "mL/kg" }]
      : []),
    ...(input.dehydrationPercent !== ""
      ? [
          {
            label: "Perda de peso estimada por desidratação",
            value: input.dehydrationPercent,
            unit: "%",
          },
        ]
      : []),
    { label: "Contexto de alto risco", value: input.highRiskContext === "yes" ? "Sim" : "Não" },
  ];
  const copyText = result ? formatFluidsResultCopy(meta, result, resultInputs) : null;
  const reviewState = result
    ? "current"
    : isLoading
      ? "calculating"
      : parsed.status === "invalid" || failureReason
        ? "invalid"
        : "incomplete";
  const controls: Record<string, { controlId: string; label: string }> = {
    ageMonths: { controlId: "fluids-age", label: "Idade cronológica" },
    weightKg: { controlId: "fluids-weight", label: "Peso de cálculo" },
    bolusIndicated: {
      controlId: "fluids-bolus-indication",
      label: "Indicação de bolus/ressuscitação",
    },
    bolusMlPerKg: { controlId: "fluids-bolus-dose", label: "Alíquota de bolus" },
    dehydrationPercent: {
      controlId: "fluids-deficit",
      label: "Perda de peso estimada por desidratação",
    },
    highRiskContext: { controlId: "fluids-risk-context", label: "Risco de restrição de fluidos" },
  };
  const items = Object.keys(parsed.fieldErrors).flatMap((name) => {
    const control = controls[name];
    if (!control) return [];
    const isMissing = (parsed.issues ?? []).some(
      (issue) => issue.path[0] === name && issue.code === "required",
    );
    return [{ ...control, kind: isMissing ? ("missing" as const) : ("invalid" as const) }];
  });

  return (
    <CalculatorCanvas onValidate={showAllFieldErrors}>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorFormStatus
            state={reviewState}
            items={items}
            {...(failureReason ? { message: failureReason } : {})}
          />
          <CalculatorResultNavigation state={reviewState} resultId="fluids-result" />
          <CalculatorPanel
            title="Fluidos por peso"
            subtitle="Estimativas iniciais; ajuste por diagnóstico, eletrólitos e protocolo local."
          >
            <CalculatorStack space="compact">
              <CalculatorField
                label="Idade cronológica"
                htmlFor="fluids-age"
                {...fieldProps("ageMonths")}
                helper="De 1 mês completo a 18 anos; neonatos usam protocolo próprio."
              >
                <CalculatorNumberInput
                  id="fluids-age"
                  inputMode="numeric"
                  min={1}
                  max={216}
                  step={1}
                  unit="meses"
                  value={input.ageMonths}
                  onChange={(value) => setInput((prev) => ({ ...prev, ageMonths: value }))}
                />
              </CalculatorField>
              <CalculatorField
                label="Peso de cálculo"
                htmlFor="fluids-weight"
                {...fieldProps("weightKg")}
                helper="Use o peso de cálculo indicado pelo protocolo. Para estimar a perda percentual, prefira o peso anterior à doença, quando conhecido."
              >
                <CalculatorNumberInput
                  id="fluids-weight"
                  inputMode="decimal"
                  min={0.5}
                  max={120}
                  step={0.1}
                  unit="kg"
                  value={input.weightKg}
                  onChange={(value) => setInput((prev) => ({ ...prev, weightKg: value }))}
                />
              </CalculatorField>
              <div>
                <p
                  id="fluids-bolus-indication-label"
                  className="mb-1 text-xs font-bold text-clinical-muted"
                >
                  Há indicação clínica de bolus/ressuscitação?
                </p>
                <CalculatorSegmentedControl
                  id="fluids-bolus-indication"
                  aria-labelledby="fluids-bolus-indication-label"
                  {...fieldProps("bolusIndicated")}
                  tone="warning"
                  allowDeselect
                  optionAlignment="center"
                  value={input.bolusIndicated}
                  onChange={(bolusIndicated) =>
                    setInput((prev) => ({
                      ...prev,
                      bolusIndicated: bolusIndicated ?? "",
                      bolusMlPerKg: bolusIndicated === "no" ? "" : prev.bolusMlPerKg,
                    }))
                  }
                  items={calculatorSegmentedControlItems}
                />
              </div>
              {input.bolusIndicated === "yes" ? (
                <CalculatorStack space="compact">
                  <div>
                    <p
                      id="fluids-bolus-dose-label"
                      className="mb-1 text-xs font-bold text-clinical-muted"
                    >
                      Alíquota definida pelo protocolo
                    </p>
                    <CalculatorSegmentedControl
                      id="fluids-bolus-dose"
                      aria-labelledby="fluids-bolus-dose-label"
                      {...fieldProps("bolusMlPerKg")}
                      tone="warning"
                      value={input.bolusMlPerKg}
                      onChange={(bolusMlPerKg) => setInput((prev) => ({ ...prev, bolusMlPerKg }))}
                      items={calculatorSegmentedControlItems2}
                    />
                  </div>
                  <CalculatorNote tone="warning">
                    As diretrizes divergem por diagnóstico: selecione apenas a alíquota já indicada
                    pelo protocolo aplicável; o cálculo não estabelece indicação nem repetição.
                  </CalculatorNote>
                </CalculatorStack>
              ) : null}
              <CalculatorField
                label="Perda de peso estimada por desidratação"
                htmlFor="fluids-deficit"
                {...fieldProps("dehydrationPercent")}
                helper="Opcional, de 0% a 15%; 10–15% corresponde a desidratação grave na SBP 2025."
              >
                <CalculatorNumberInput
                  id="fluids-deficit"
                  inputMode="decimal"
                  min={0}
                  max={15}
                  step={0.1}
                  unit="%"
                  value={input.dehydrationPercent}
                  onChange={(value) => setInput((prev) => ({ ...prev, dehydrationPercent: value }))}
                />
              </CalculatorField>
              <div>
                <p
                  id="fluids-risk-context-label"
                  className="mb-1 text-xs font-bold text-clinical-muted"
                >
                  Há risco de SIADH, hiponatremia, edema ou necessidade de restrição?
                </p>
                <CalculatorSegmentedControl
                  id="fluids-risk-context"
                  aria-labelledby="fluids-risk-context-label"
                  {...fieldProps("highRiskContext")}
                  tone="warning"
                  allowDeselect
                  optionAlignment="center"
                  value={input.highRiskContext}
                  onChange={(highRiskContext) =>
                    setInput((prev) => ({ ...prev, highRiskContext: highRiskContext ?? "" }))
                  }
                  items={calculatorSegmentedControlItems}
                />
              </div>
            </CalculatorStack>
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack className="lg:sticky lg:top-4">
          {result ? (
            <CalculatorResult
              id="fluids-result"
              actions={
                copyText ? (
                  <CopyButton
                    label="Copiar resultado e entradas"
                    text={copyText}
                    feedbackKey={copyText}
                  />
                ) : undefined
              }
              title="Estimativas de manutenção"
              tone={result.interpretation.severity === "moderate" ? "warning" : "info"}
              value={result.hourlyMaintenanceMl}
              unit="mL/h"
              summary={result.interpretation.summary}
              recommendations={result.interpretation.recommendations}
              inputs={resultInputs}
            >
              <div className="grid gap-2 sm:grid-cols-2">
                <CalculatorMetricCard
                  label="Holliday-Segar diário"
                  value={`${result.dailyMaintenanceMl} mL/24 h`}
                />
                <CalculatorMetricCard
                  label="Bolus"
                  value={result.bolusMl === null ? "Não calculado" : `${result.bolusMl} mL`}
                />
                <CalculatorMetricCard
                  label="Déficit"
                  value={result.fluidDeficitMl === null ? "—" : `${result.fluidDeficitMl} mL`}
                />
                <CalculatorMetricCard
                  label="Segmentos"
                  value={result.maintenanceSegments.length}
                  helper={result.maintenanceSegments.join(" + ")}
                />
              </div>
              <div className="space-y-2">
                {result.interpretation.warnings.map((warning) => (
                  <CalculatorNote
                    key={warning.message}
                    tone={
                      warning.level === "danger"
                        ? "danger"
                        : warning.level === "caution"
                          ? "warning"
                          : "info"
                    }
                  >
                    {warning.message}
                  </CalculatorNote>
                ))}
              </div>
            </CalculatorResult>
          ) : evaluation ? (
            <CalculatorNote
              aria-atomic="true"
              aria-label="Entradas inválidas"
              aria-live="assertive"
              role="alert"
              tone="danger"
            >
              {failureReason}
            </CalculatorNote>
          ) : (
            <CalculatorNote
              aria-label={parsed.status === "invalid" ? "Entradas inválidas" : "Dados incompletos"}
              tone="neutral"
            >
              {isLoading
                ? "Aguarde o cálculo das estimativas."
                : "Preencha idade, peso e as duas confirmações clínicas para calcular. O déficit é opcional."}
            </CalculatorNote>
          )}
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;

const calculatorSegmentedControlItems = [
  { value: "yes", label: "Sim" },
  { value: "no", label: "Não" },
] as const;
const calculatorSegmentedControlItems2 = [
  { value: "10", label: "10 mL/kg" },
  { value: "20", label: "20 mL/kg" },
] as const;
