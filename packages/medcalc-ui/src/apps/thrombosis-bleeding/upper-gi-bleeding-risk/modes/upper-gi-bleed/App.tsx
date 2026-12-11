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

import { evaluateUpperGiBleed } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/upper-gi-bleed/calculate";
import {
  parseUpperGiBleedForm,
  INITIAL_UPPER_GI_BLEED_FORM,
  type UpperGiBleedCheckField,
  type UpperGiBleedFormInput,
} from "./form";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { getUpperGiBleedReview } from "./resultCopy";
import { CalculatorBooleanChoice } from "../../../../../shared/components/calculator/CalculatorBooleanChoice";
import { prefillUnconfirmedBooleanDraft } from "../../../../../shared/components/calculator/booleanDraft";
import { useFocusAfterConfirmation } from "../../../../../shared/components/calculator/calculatorFocus";

const CLINICAL_CHECKS: [UpperGiBleedCheckField, string][] = [
  ["melena", "Melena"],
  ["syncope", "Síncope"],
  ["hepaticDisease", "Doença hepática"],
  ["cardiacFailure", "Insuficiência cardíaca"],
];

const BUN_INPUT_CONFIG: Record<
  UpperGiBleedFormInput["bunUnit"],
  { label: string; unit: string; max: number; helper: string }
> = {
  "bun-mg-dl": {
    label: "Nitrogênio ureico (BUN)",
    unit: "mg/dL",
    max: 300,
    helper: "Conversão clínica usada pelo GBS: BUN mg/dL ÷ 2,8.",
  },
  "urea-mg-dl": {
    label: "Ureia",
    unit: "mg/dL",
    max: 900,
    helper: "Conversão clínica usada pelo GBS: ureia mg/dL ÷ 6.",
  },
  "urea-mmol-l": {
    label: "Ureia",
    unit: "mmol/L",
    max: 150,
    helper: "Unidade original da tabela Glasgow-Blatchford.",
  },
};

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const [hasConfirmedDefaults, setHasConfirmedDefaults] = useState(false);
  const [input, setInput] = useState<UpperGiBleedFormInput>(() =>
    prefillUnconfirmedBooleanDraft(
      INITIAL_UPPER_GI_BLEED_FORM,
      CLINICAL_CHECKS.map(([field]) => field),
    ),
  );
  const parsed = useMemo(() => parseUpperGiBleedForm(input), [input]);
  const { fieldProps, resetTouchedFields, showAllFieldErrors } = useFormFieldErrors(
    parsed.fieldErrors,
  );
  const unconfirmedChecks = CLINICAL_CHECKS.filter(
    ([field]) => typeof input[field] !== "boolean",
  ).map(([field]) => field);
  const clinicalInput = hasConfirmedDefaults ? parsed.input : null;
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateUpperGiBleed, clinicalInput);
  const focusAfterConfirmation = useFocusAfterConfirmation(clinicalInput, evaluation !== null);
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;
  const bunInputConfig = BUN_INPUT_CONFIG[input.bunUnit];

  const fields: [keyof UpperGiBleedFormInput, string, string][] = [
    ["ageYears", "Idade", "ugb-age"],
    ["bunValue", bunInputConfig.label, "ugb-bun"],
    ["hemoglobin", "Hemoglobina", "ugb-hb"],
    ["sex", "Sexo", "ugb-sex"],
    ["systolicBloodPressure", "PAS", "ugb-sbp"],
    ["pulse", "Pulso", "ugb-pulse"],
  ];
  const items: React.ComponentProps<typeof CalculatorFormStatus>["items"] = [
    ...fields.flatMap<React.ComponentProps<typeof CalculatorFormStatus>["items"][number]>(
      ([field, label, controlId]) =>
        !input[field]
          ? [{ controlId, label, kind: "missing" }]
          : parsed.fieldErrors[field]
            ? [{ controlId, label, kind: "invalid" }]
            : [],
    ),
    ...CLINICAL_CHECKS.filter(([field]) => typeof input[field] !== "boolean").map(
      ([field, label]) => ({
        controlId: `ugb-${field}`,
        label,
        kind: "missing" as const,
      }),
    ),
  ];
  const state = result
    ? "current"
    : failureReason || parsed.status === "invalid"
      ? "invalid"
      : clinicalInput
        ? "calculating"
        : !hasConfirmedDefaults || unconfirmedChecks.length
          ? "awaiting-confirmation"
          : "incomplete";
  const review = getUpperGiBleedReview(input);
  const copyText = result
    ? formatClinicalResultCopy({
        name: "Glasgow-Blatchford (pré-endoscópico)",
        version: meta.version,
        results: [
          { label: "Glasgow-Blatchford", value: String(result.score), unit: "pontos" },
          { label: "Ureia usada", value: String(result.bunUreaMmolL), unit: "mmol/L" },
          { label: "Faixa", value: result.riskBand === "very-low" ? "Muito baixo" : "Maior risco" },
        ],
        inputs: review,
        interpretation: result.interpretation,
        references: meta.references,
      })
    : "";

  return (
    <CalculatorCanvas onValidate={showAllFieldErrors}>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorFormStatus state={state} items={items} message={failureReason ?? undefined} />
          <CalculatorResultNavigation state={state} resultId="ugb-result" />
          <CalculatorPanel
            title="Entradas Glasgow-Blatchford"
            subtitle="Score pre-endoscópico; unidades de ureia/BUN são explícitas."
          >
            <CalculatorStack space="compact">
              <CalculatorField
                label="Idade"
                htmlFor="ugb-age"
                helper="Glasgow-Blatchford foi validado em adultos."
                {...fieldProps("ageYears")}
              >
                <CalculatorNumberInput
                  id="ugb-age"
                  min={18}
                  max={130}
                  step={1}
                  inputMode="numeric"
                  unit="anos"
                  value={input.ageYears}
                  onChange={(value) => setInput((prev) => ({ ...prev, ageYears: value }))}
                />
              </CalculatorField>
              <CalculatorField
                label={bunInputConfig.label}
                htmlFor="ugb-bun"
                helper={bunInputConfig.helper}
                {...fieldProps("bunValue")}
              >
                <CalculatorNumberInput
                  id="ugb-bun"
                  inputMode="decimal"
                  step="any"
                  min={0}
                  max={bunInputConfig.max}
                  unit={bunInputConfig.unit}
                  value={input.bunValue}
                  onChange={(value) => setInput((prev) => ({ ...prev, bunValue: value }))}
                />
              </CalculatorField>
              <CalculatorField label="Unidade" htmlFor="ugb-bun-unit" {...fieldProps("bunUnit")}>
                <select
                  id="ugb-bun-unit"
                  className={calculatorSelectClassName}
                  value={input.bunUnit}
                  onChange={(event) => {
                    const bunUnit = event.target.value;
                    if (
                      bunUnit !== "bun-mg-dl" &&
                      bunUnit !== "urea-mg-dl" &&
                      bunUnit !== "urea-mmol-l"
                    )
                      return;
                    resetTouchedFields(["bunValue"]);
                    setInput((prev) => ({
                      ...prev,
                      bunUnit,
                      bunValue: "",
                    }));
                  }}
                >
                  <option value="bun-mg-dl">BUN mg/dL</option>
                  <option value="urea-mg-dl">Ureia mg/dL</option>
                  <option value="urea-mmol-l">Ureia mmol/L</option>
                </select>
              </CalculatorField>
              <CalculatorField label="Hemoglobina" htmlFor="ugb-hb" {...fieldProps("hemoglobin")}>
                <CalculatorNumberInput
                  id="ugb-hb"
                  inputMode="decimal"
                  step="any"
                  min={1}
                  max={25}
                  unit="g/dL"
                  value={input.hemoglobin}
                  onChange={(value) => setInput((prev) => ({ ...prev, hemoglobin: value }))}
                />
              </CalculatorField>
              <CalculatorSegmentedControl
                id="ugb-sex"
                aria-label="Sexo para limiar de hemoglobina"
                {...fieldProps("sex")}
                tone="info"
                value={input.sex}
                onChange={(sex) => setInput((prev) => ({ ...prev, sex }))}
                items={calculatorSegmentedControlItems}
              />
              <CalculatorField
                label="PAS"
                htmlFor="ugb-sbp"
                {...fieldProps("systolicBloodPressure")}
              >
                <CalculatorNumberInput
                  id="ugb-sbp"
                  inputMode="numeric"
                  min={40}
                  max={300}
                  step={1}
                  unit="mmHg"
                  value={input.systolicBloodPressure}
                  onChange={(value) =>
                    setInput((prev) => ({ ...prev, systolicBloodPressure: value }))
                  }
                />
              </CalculatorField>
              <CalculatorField label="Pulso" htmlFor="ugb-pulse" {...fieldProps("pulse")}>
                <CalculatorNumberInput
                  id="ugb-pulse"
                  inputMode="numeric"
                  min={20}
                  max={250}
                  step={1}
                  unit="bpm"
                  value={input.pulse}
                  onChange={(value) => setInput((prev) => ({ ...prev, pulse: value }))}
                />
              </CalculatorField>
            </CalculatorStack>
          </CalculatorPanel>

          <CalculatorPanel
            title="Achados clínicos"
            badge={
              !hasConfirmedDefaults
                ? "Rascunho não confirmado"
                : `${CLINICAL_CHECKS.length - unconfirmedChecks.length} de ${CLINICAL_CHECKS.length} confirmados`
            }
          >
            <CalculatorStack>
              {CLINICAL_CHECKS.map(([field, label]) => (
                <CalculatorBooleanChoice
                  key={field}
                  id={`ugb-${field}`}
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
                      if (parsed.input === null) return;
                      focusAfterConfirmation(
                        event.currentTarget.closest<HTMLElement>("[data-calculator-instance]"),
                        parsed.input,
                      );
                      setHasConfirmedDefaults(true);
                    }}
                  >
                    Confirmar respostas
                  </CalculatorActionButton>
                </>
              ) : null}
            </CalculatorStack>
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack className="lg:sticky lg:top-4">
          {result ? (
            <CalculatorResult
              id="ugb-result"
              actions={
                <CopyButton text={copyText} feedbackKey={copyText} label="Copiar resultado" />
              }
              title="Glasgow-Blatchford"
              tone={result.riskBand === "very-low" ? "info" : "warning"}
              value={result.score}
              badge="GBS"
              summary={result.interpretation.summary}
              recommendations={result.interpretation.recommendations}
              inputs={review}
            >
              <div className="grid gap-2 sm:grid-cols-2">
                <CalculatorMetricCard label="Ureia usada" value={`${result.bunUreaMmolL} mmol/L`} />
                <CalculatorMetricCard
                  label="Faixa"
                  value={result.riskBand === "very-low" ? "Muito baixo" : "Maior risco"}
                />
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
          ) : failureReason ? (
            <CalculatorNote tone="danger">{failureReason}</CalculatorNote>
          ) : state === "calculating" ? (
            isLoading && (
              <CalculatorNote tone="neutral">
                <output aria-label="Calculando resultado" aria-busy="true">
                  Calculando no núcleo clínico local…
                </output>
              </CalculatorNote>
            )
          ) : (
            <CalculatorNote tone="neutral">
              Preencha os dados e confirme os achados ausentes para calcular.
            </CalculatorNote>
          )}
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;

const calculatorSegmentedControlItems = [
  { value: "male", label: "Homem" },
  { value: "female", label: "Mulher" },
] as const;
