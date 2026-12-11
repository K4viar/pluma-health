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

import { evaluateQtc } from "@pluma/medcalc-core/apps/cardiovascular/qtc-arrhythmia-risk/modes/qtc/calculate";
import { parseQtcForm, INITIAL_QTC_FORM, type QtcFormInput } from "./form";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { formulaLabels, formulaNames, qtcCopy, qtcReview } from "./presentation";

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const [input, setInput] = useState<QtcFormInput>(INITIAL_QTC_FORM);
  const parsed = useMemo(() => parseQtcForm(input), [input]);
  const { fieldProps, showAllFieldErrors } = useFormFieldErrors(parsed.fieldErrors);
  const clinicalInput = parsed.input;
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateQtc, clinicalInput);
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;
  const resultTone =
    result?.category === "marked-prolongation"
      ? "danger"
      : result?.category === "at-or-below-brazilian-upper-limit"
        ? "info"
        : "warning";

  const reviewItems = qtcReview(input);
  const reviewState = result
    ? "current"
    : failureReason || parsed.status === "invalid"
      ? "invalid"
      : clinicalInput
        ? "calculating"
        : "incomplete";
  const copyText = result ? qtcCopy(meta, input, result) : "";

  return (
    <CalculatorCanvas onValidate={showAllFieldErrors}>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorPanel
            title="Medidas do ECG"
            subtitle="QT em milissegundos; informe FC ou RR medido."
          >
            <CalculatorStack space="compact">
              <CalculatorField
                label="Idade"
                htmlFor="qtc-age"
                {...fieldProps("ageYears")}
                helper="Esta interpretação usa limites de adultos."
              >
                <CalculatorNumberInput
                  id="qtc-age"
                  inputMode="numeric"
                  unit="anos"
                  min={18}
                  max={120}
                  value={input.ageYears}
                  onChange={(value) => setInput((prev) => ({ ...prev, ageYears: value }))}
                />
              </CalculatorField>
              <CalculatorField label="QT medido" htmlFor="qtc-qt" {...fieldProps("qtMs")}>
                <CalculatorNumberInput
                  id="qtc-qt"
                  inputMode="decimal"
                  unit="ms"
                  min={100}
                  max={800}
                  step={0.1}
                  value={input.qtMs}
                  onChange={(value) => setInput((prev) => ({ ...prev, qtMs: value }))}
                />
              </CalculatorField>
              <CalculatorField
                label="Duração do QRS"
                htmlFor="qtc-qrs"
                {...fieldProps("qrsDurationMs")}
                helper="QRS ≥120 ms requer abordagem específica (por exemplo, JT/JTc)."
              >
                <CalculatorNumberInput
                  id="qtc-qrs"
                  inputMode="decimal"
                  unit="ms"
                  min={40}
                  max={300}
                  value={input.qrsDurationMs}
                  onChange={(value) => setInput((prev) => ({ ...prev, qrsDurationMs: value }))}
                />
              </CalculatorField>
              <CalculatorSegmentedControl
                id="qtc-rhythm"
                aria-label="Contexto do ritmo"
                {...fieldProps("rhythmContext")}
                tone="info"
                value={input.rhythmContext}
                onChange={(rhythmContext) => setInput((prev) => ({ ...prev, rhythmContext }))}
                items={calculatorSegmentedControlItems}
              />
              <CalculatorSegmentedControl
                id="qtc-sex"
                aria-label="Sexo"
                {...fieldProps("sex")}
                tone="info"
                value={input.sex}
                onChange={(sex) => setInput((prev) => ({ ...prev, sex }))}
                items={calculatorSegmentedControlItems2}
              />
              <CalculatorSegmentedControl
                aria-label="Entrada de ritmo"
                tone="info"
                value={input.rateMode}
                onChange={(rateMode) =>
                  setInput((prev) =>
                    prev.rateMode === rateMode
                      ? prev
                      : { ...prev, rateMode, heartRate: "", rrMs: "" },
                  )
                }
                items={calculatorSegmentedControlItems3}
              />
              {input.rateMode === "heart-rate" ? (
                <CalculatorField
                  label="Frequência cardíaca"
                  htmlFor="qtc-hr"
                  {...fieldProps("heartRate")}
                >
                  <CalculatorNumberInput
                    id="qtc-hr"
                    inputMode="decimal"
                    unit="bpm"
                    min={20}
                    max={250}
                    step={0.1}
                    value={input.heartRate}
                    onChange={(value) => setInput((prev) => ({ ...prev, heartRate: value }))}
                  />
                </CalculatorField>
              ) : (
                <CalculatorField label="Intervalo RR" htmlFor="qtc-rr" {...fieldProps("rrMs")}>
                  <CalculatorNumberInput
                    id="qtc-rr"
                    inputMode="decimal"
                    unit="ms"
                    min={240}
                    max={3000}
                    step={0.1}
                    value={input.rrMs}
                    onChange={(value) => setInput((prev) => ({ ...prev, rrMs: value }))}
                  />
                </CalculatorField>
              )}
            </CalculatorStack>
          </CalculatorPanel>
          <CalculatorFormStatus
            state={reviewState}
            items={reviewItems}
            message={failureReason ?? parsed.formErrors?.[0]}
          />
          <CalculatorResultNavigation state={reviewState} resultId="qtc-result" />
        </CalculatorStack>

        <CalculatorStack className="lg:sticky lg:top-4">
          {result ? (
            <div id="qtc-result" tabIndex={-1}>
              <CalculatorResult
                actions={
                  <CopyButton text={copyText} feedbackKey={copyText} label="Copiar resultado" />
                }
                title={`QTc por ${formulaLabels[result.primaryFormula]}`}
                tone={resultTone}
                value={result.primaryQtc}
                unit="ms"
                summary={result.interpretation.summary}
                recommendations={result.interpretation.recommendations}
                inputs={[
                  { label: "Idade", value: input.ageYears, unit: "anos" },
                  { label: "QT medido", value: input.qtMs, unit: "ms" },
                  { label: "Duração do QRS", value: input.qrsDurationMs, unit: "ms" },
                  {
                    label: "Contexto do ritmo",
                    value:
                      input.rhythmContext === "regular-unpaced"
                        ? "Regular, sem estimulação"
                        : "Irregular ou estimulado",
                  },
                  { label: "Sexo", value: input.sex === "male" ? "Homem" : "Mulher" },
                  ...(input.rateMode === "heart-rate"
                    ? [{ label: "Frequência cardíaca", value: input.heartRate, unit: "bpm" }]
                    : [{ label: "Intervalo RR", value: input.rrMs, unit: "ms" }]),
                ]}
              >
                <div className="grid gap-2 sm:grid-cols-2">
                  {formulaNames.map((formula) => (
                    <CalculatorMetricCard
                      key={formula}
                      label={`${formulaLabels[formula]}${formula === result.primaryFormula ? " · principal" : ""}`}
                      value={`${result.formulas[formula]} ms`}
                    />
                  ))}
                </div>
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
              </CalculatorResult>
            </div>
          ) : evaluation ? (
            <CalculatorNote aria-label="Entradas inválidas" tone="warning">
              <span role="alert">{failureReason}</span>
            </CalculatorNote>
          ) : isLoading ? (
            <output aria-busy="true" aria-label="Calculando QTc">
              Calculando QTc…
            </output>
          ) : clinicalInput === null ? (
            <CalculatorNote
              aria-label={parsed.status === "invalid" ? "Entradas inválidas" : "Dados incompletos"}
              tone="neutral"
            >
              Informe idade, QT, QRS, contexto do ritmo, sexo e frequência cardíaca ou RR.
            </CalculatorNote>
          ) : null}
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;

const calculatorSegmentedControlItems = [
  { value: "regular-unpaced", label: "Regular, sem estimulação" },
  { value: "irregular-or-ventricular-paced", label: "Irregular ou estimulado" },
] as const;
const calculatorSegmentedControlItems2 = [
  { value: "male", label: "Homem" },
  { value: "female", label: "Mulher" },
] as const;
const calculatorSegmentedControlItems3 = [
  { value: "heart-rate", label: "FC" },
  { value: "rr", label: "RR" },
] as const;
