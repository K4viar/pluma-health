import { useToolNavigation } from "../../../../../shared/components/calculator/useToolNavigation";
import * as React from "react";
import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorActionButton,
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
  calculatorSelectClassName,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
} from "../../../../../shared/components/calculator/index";

import { evaluateVteDiagnostic } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/vte-diagnostic/calculate";
import {
  parseVteDiagnosticForm,
  changeDimerUnit,
  createEmptyVteDiagnosticForm,
  getUnconfirmedVteFields,
  VTE_CHECK_FIELDS,
  type VteDiagnosticFormInput,
  type VteDiagnosticMode,
} from "./form";
import { buildVteReview } from "./review";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { formatVteResultCopy } from "./resultCopy";
import { vteReviewItems } from "./formStatus";
import { CalculatorBooleanChoice } from "../../../../../shared/components/calculator/CalculatorBooleanChoice";
import { prefillUnconfirmedBooleanDraft } from "../../../../../shared/components/calculator/booleanDraft";
import { useFocusAfterConfirmation } from "../../../../../shared/components/calculator/calculatorFocus";

const App: React.FC<CalculatorAppProps> = ({ meta, tool, onToolChange }) => {
  const { selectTool, navigationError } = useToolNavigation(onToolChange);
  const [hasConfirmedDefaults, setHasConfirmedDefaults] = useState(false);
  const [input, setInput] = useState<VteDiagnosticFormInput>(() =>
    createVteDraft(
      calculatorSegmentedControlItems.find((item) => item.value === tool?.selection)?.value ??
        "wells-pe",
    ),
  );
  const parsed = useMemo(() => parseVteDiagnosticForm(input), [input]);
  const { fieldProps, resetTouchedFields, showAllFieldErrors } = useFormFieldErrors(
    parsed.fieldErrors,
  );
  const unconfirmedFields = getUnconfirmedVteFields(input);
  const clinicalInput =
    hasConfirmedDefaults || VTE_CHECK_FIELDS[input.mode].length === 0 ? parsed.input : null;
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(
    evaluateVteDiagnostic,
    clinicalInput,
  );
  const focusAfterConfirmation = useFocusAfterConfirmation(clinicalInput, evaluation !== null);
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;
  const reviewItems = vteReviewItems(input);
  const reviewState = result
    ? "current"
    : failureReason || parsed.status === "invalid"
      ? "invalid"
      : clinicalInput
        ? "calculating"
        : input.ageYears && unconfirmedFields.length
          ? "awaiting-confirmation"
          : "incomplete";

  const primaryValue = result
    ? result.mode === "perc"
      ? !result.isApplicable
        ? "Não aplicável"
        : result.isPercNegative
          ? "PERC negativo"
          : "PERC positivo"
      : result.mode === "age-adjusted-d-dimer" || result.mode === "years"
        ? !result.isApplicable
          ? "Não aplicável"
          : result.isBelowThreshold
            ? "Abaixo"
            : "No corte ou acima"
        : result.score
    : "—";

  const resultName =
    tool?.name ?? meta.tools?.find((item) => item.selection === input.mode)?.name ?? meta.name;
  const copyText = result
    ? formatVteResultCopy({
        name: resultName,
        version: tool?.version ?? meta.version,
        references: tool?.references ?? meta.references,
        input,
        result,
        primaryValue: String(primaryValue),
      })
    : null;

  return (
    <CalculatorCanvas onValidate={showAllFieldErrors}>
      <output aria-live="polite">{navigationError}</output>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorFormStatus
            state={reviewState}
            items={reviewItems}
            message={failureReason ?? undefined}
          />
          <CalculatorResultNavigation
            state={reviewState}
            resultId="vte-result"
            onReview={() => document.getElementById("vte-age")?.focus()}
          />
          <CalculatorPanel
            title="Estratégia VTE"
            subtitle="Escolha uma regra e preencha apenas os dados necessários."
          >
            {!tool?.mode ? (
              <div data-calculator-instrument>
                <CalculatorSegmentedControl
                  aria-label="Modo VTE"
                  tone="info"
                  value={input.mode}
                  onChange={(mode) => {
                    if (onToolChange) void selectTool(mode);
                    else {
                      setInput(createVteDraft(mode));
                      setHasConfirmedDefaults(false);
                      resetTouchedFields();
                    }
                  }}
                  items={calculatorSegmentedControlItems}
                />
              </div>
            ) : null}
            <CalculatorField
              className="mt-3"
              label="Idade"
              htmlFor="vte-age"
              {...fieldProps("ageYears")}
              helper="Estas estratégias diagnósticas são validadas para adultos."
            >
              <CalculatorNumberInput
                id="vte-age"
                min={18}
                max={130}
                step={1}
                inputMode="numeric"
                unit="anos"
                value={input.ageYears}
                onChange={(value) => setInput((prev) => ({ ...prev, ageYears: value }))}
              />
            </CalculatorField>
          </CalculatorPanel>

          {input.mode === "age-adjusted-d-dimer" || input.mode === "years" ? (
            <CalculatorPanel
              title="D-dímero"
              subtitle="Confirme FEU vs DDU no laudo antes de aplicar cortes."
            >
              <CalculatorStack space="compact">
                <>
                  <CalculatorField
                    legend="Probabilidade pré-teste"
                    as="fieldset"
                    {...fieldProps("pretestProbability")}
                  >
                    <CalculatorSegmentedControl
                      id="vte-pretest"
                      aria-label="Probabilidade pré-teste de TEP"
                      tone="info"
                      value={input.pretestProbability}
                      onChange={(pretestProbability) =>
                        setInput((prev) => ({ ...prev, pretestProbability }))
                      }
                      items={calculatorSegmentedControlItems2}
                    />
                  </CalculatorField>
                </>
                <CalculatorField label="D-dímero" htmlFor="vte-ddimer" {...fieldProps("dDimer")}>
                  <CalculatorNumberInput
                    id="vte-ddimer"
                    inputMode="decimal"
                    step="any"
                    unit={input.dDimerUnit === "feu-ng-ml" ? "ng/mL FEU" : "ng/mL DDU"}
                    value={input.dDimer}
                    onChange={(value) => setInput((prev) => ({ ...prev, dDimer: value }))}
                  />
                </CalculatorField>
                <CalculatorField
                  label="Unidade"
                  htmlFor="vte-ddimer-unit"
                  {...fieldProps("dDimerUnit")}
                >
                  <select
                    id="vte-ddimer-unit"
                    className={calculatorSelectClassName}
                    value={input.dDimerUnit}
                    onChange={(event) => {
                      const dDimerUnit = event.target.value;
                      if (dDimerUnit !== "feu-ng-ml" && dDimerUnit !== "ddu-ng-ml") return;
                      resetTouchedFields(["dDimer"]);
                      setInput((prev) => changeDimerUnit(prev, dDimerUnit));
                    }}
                  >
                    <option value="feu-ng-ml">ng/mL FEU</option>
                    <option value="ddu-ng-ml">ng/mL DDU</option>
                  </select>
                </CalculatorField>
              </CalculatorStack>
            </CalculatorPanel>
          ) : null}

          {VTE_CHECK_FIELDS[input.mode].length > 0 ? (
            <CalculatorPanel
              title="Critérios"
              badge={
                !hasConfirmedDefaults
                  ? "Rascunho não confirmado"
                  : `${VTE_CHECK_FIELDS[input.mode].length - unconfirmedFields.length} de ${VTE_CHECK_FIELDS[input.mode].length} confirmados`
              }
              subtitle="Revise as respostas Sim e Não conforme os critérios da regra."
            >
              <CalculatorStack>
                {VTE_CHECK_FIELDS[input.mode].map(([field, label]) => (
                  <CalculatorBooleanChoice
                    key={field}
                    id={`vte-${field}`}
                    error={fieldProps(field).error}
                    value={input[field]}
                    onChange={(value) =>
                      setInput((previous) => ({ ...previous, [field]: value ?? undefined }))
                    }
                    label={label}
                    tone="info"
                  />
                ))}
                {!hasConfirmedDefaults ? (
                  <>
                    <CalculatorNote tone="neutral">
                      As respostas “Não” são um rascunho. Revise os critérios e confirme para ver o
                      resultado.
                    </CalculatorNote>
                    <CalculatorActionButton
                      fullWidth
                      disabled={parsed.input === null}
                      onClick={(event) => {
                        if (parsed.input !== null) {
                          focusAfterConfirmation(
                            event.currentTarget.closest<HTMLElement>("[data-calculator-instance]"),
                            parsed.input,
                          );
                          setHasConfirmedDefaults(true);
                        }
                      }}
                    >
                      Confirmar respostas
                    </CalculatorActionButton>
                  </>
                ) : null}
              </CalculatorStack>
            </CalculatorPanel>
          ) : null}
        </CalculatorStack>

        <CalculatorStack className="lg:sticky lg:top-4">
          <div id="vte-result" tabIndex={-1}>
            {result ? (
              <CalculatorResult
                actions={
                  copyText ? (
                    <CopyButton label="Copiar resultado" feedbackKey={copyText} text={copyText} />
                  ) : undefined
                }
                title={
                  tool?.name ??
                  meta.tools?.find((item) => item.selection === input.mode)?.name ??
                  meta.name
                }
                tone={
                  result.interpretation.severity === "low"
                    ? "info"
                    : result.interpretation.severity === "high"
                      ? "danger"
                      : "warning"
                }
                value={primaryValue}
                summary={result.interpretation.summary}
                recommendations={result.interpretation.recommendations}
                inputs={buildVteReview(
                  input,
                  tool?.name ??
                    meta.tools?.find((item) => item.selection === input.mode)?.name ??
                    meta.name,
                )}
              >
                {"threshold" in result && result.isApplicable ? (
                  <CalculatorMetricCard
                    label="Corte aplicado"
                    value={`${result.threshold} ${result.dDimerUnit === "feu-ng-ml" ? "ng/mL FEU" : "ng/mL DDU"}`}
                  />
                ) : null}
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
            ) : failureReason ? (
              <CalculatorNote tone="danger">{failureReason}</CalculatorNote>
            ) : isLoading ? (
              <CalculatorNote tone="neutral">
                <output>Calculando…</output>
              </CalculatorNote>
            ) : clinicalInput === null ? (
              <CalculatorNote tone="neutral">
                Preencha os dados e confirme todos os critérios antes de calcular.
              </CalculatorNote>
            ) : null}
          </div>
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;
function createVteDraft(mode: VteDiagnosticMode): VteDiagnosticFormInput {
  return prefillUnconfirmedBooleanDraft(
    createEmptyVteDiagnosticForm(mode),
    VTE_CHECK_FIELDS[mode].map(([field]) => field),
  );
}

const calculatorSegmentedControlItems = [
  { value: "wells-pe", label: "Wells PE" },
  { value: "perc", label: "PERC" },
  { value: "age-adjusted-d-dimer", label: "D-dímero" },
  { value: "years", label: "YEARS" },
  { value: "wells-dvt", label: "Wells DVT" },
] as const;
const calculatorSegmentedControlItems2 = [
  { value: "low", label: "Baixa" },
  { value: "intermediate", label: "Intermediária" },
  { value: "high", label: "Alta" },
] as const;
