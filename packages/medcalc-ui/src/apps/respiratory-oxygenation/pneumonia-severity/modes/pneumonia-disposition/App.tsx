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

import { evaluatePneumoniaDisposition } from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/pneumonia-disposition/calculate";
import {
  parsePneumoniaDispositionForm,
  type PneumoniaDispositionCheckField,
  type PneumoniaDispositionFormInput,
  type PneumoniaDispositionNumericField,
} from "./form";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { getPneumoniaDispositionReview } from "./resultCopy";
import { CalculatorBooleanChoice } from "../../../../../shared/components/calculator/CalculatorBooleanChoice";
import { prefillUnconfirmedBooleanDraft } from "../../../../../shared/components/calculator/booleanDraft";
import { useFocusAfterConfirmation } from "../../../../../shared/components/calculator/calculatorFocus";

const INITIAL_FORM: PneumoniaDispositionFormInput = {
  ageYears: "",
  sex: "",
  nursingHomeResident: undefined,
  neoplasticDisease: undefined,
  liverDisease: undefined,
  congestiveHeartFailure: undefined,
  cerebrovascularDisease: undefined,
  renalDisease: undefined,
  alteredMentalStatus: undefined,
  respiratoryRate: "",
  systolicBloodPressure: "",
  temperatureC: "",
  pulse: "",
  arterialPh: "",
  bunValue: "",
  bunUnit: "bun-mg-dl",
  sodium: "",
  glucose: "",
  hematocrit: "",
  oxygenationValue: "",
  oxygenationUnit: "spo2-percent",
  pleuralEffusion: undefined,
};

const CHECKS: [PneumoniaDispositionCheckField, string][] = [
  ["nursingHomeResident", "Residente de instituição"],
  ["neoplasticDisease", "Doença neoplásica"],
  ["liverDisease", "Doença hepática"],
  ["congestiveHeartFailure", "Insuficiência cardíaca"],
  ["cerebrovascularDisease", "Doença cerebrovascular"],
  ["renalDisease", "Doença renal"],
  ["alteredMentalStatus", "Estado mental alterado"],
  ["pleuralEffusion", "Derrame pleural"],
];

const NUMERIC_FIELDS: [PneumoniaDispositionNumericField, string, string][] = [
  ["respiratoryRate", "FR", "irpm"],
  ["systolicBloodPressure", "PAS", "mmHg"],
  ["temperatureC", "Temperatura", "°C"],
  ["pulse", "Pulso", "bpm"],
  ["arterialPh", "pH arterial", ""],
  ["sodium", "Sódio", "mEq/L"],
  ["glucose", "Glicose", "mg/dL"],
  ["hematocrit", "Hematócrito", "%"],
];

const BUN_UNIT_LABELS: Record<PneumoniaDispositionFormInput["bunUnit"], string> = {
  "bun-mg-dl": "BUN mg/dL",
  "urea-mg-dl": "Ureia mg/dL",
  "urea-mmol-l": "Ureia mmol/L",
};

const DISPOSITION_LABELS = {
  outpatient: "Ambulatorial",
  observation: "Observação/decisão individualizada",
  inpatient: "Hospitalar",
} as const;

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const [hasConfirmedDefaults, setHasConfirmedDefaults] = useState(false);
  const [input, setInput] = useState<PneumoniaDispositionFormInput>(() =>
    prefillUnconfirmedBooleanDraft(
      INITIAL_FORM,
      CHECKS.map(([field]) => field),
    ),
  );
  const parsed = useMemo(() => parsePneumoniaDispositionForm(input), [input]);
  const { fieldProps, resetTouchedFields, showAllFieldErrors } = useFormFieldErrors(
    parsed.fieldErrors,
  );
  const unconfirmedChecks = CHECKS.filter(([field]) => typeof input[field] !== "boolean").map(
    ([field]) => field,
  );
  const confirmedInput = hasConfirmedDefaults ? parsed.input : null;
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(
    evaluatePneumoniaDisposition,
    confirmedInput,
  );
  const focusAfterConfirmation = useFocusAfterConfirmation(confirmedInput, evaluation !== null);
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;

  const fields: [keyof PneumoniaDispositionFormInput, string, string][] = [
    ["ageYears", "Idade", "psi-age"],
    ["sex", "Sexo", "psi-sex"],
    ...NUMERIC_FIELDS.map(
      ([field, label]) =>
        [field, label, `psi-${field}`] as [keyof PneumoniaDispositionFormInput, string, string],
    ),
    ["bunValue", "BUN ou ureia", "psi-bun"],
    ["oxygenationValue", "Oxigenação", "psi-oxygen"],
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
    ...CHECKS.filter(([field]) => typeof input[field] !== "boolean").map(([field, label]) => ({
      controlId: `psi-${field}`,
      label,
      kind: "missing" as const,
    })),
  ];
  const state = result
    ? "current"
    : failureReason || parsed.status === "invalid"
      ? "invalid"
      : isLoading
        ? "calculating"
        : !hasConfirmedDefaults || unconfirmedChecks.length
          ? "awaiting-confirmation"
          : "incomplete";
  const review = getPneumoniaDispositionReview(input);
  const copyText = result
    ? formatClinicalResultCopy({
        name: "PSI/PORT",
        version: meta.version,
        results: [
          { label: "Classe", value: result.riskClass },
          { label: "PSI/PORT", value: String(result.score), unit: "pontos" },
          { label: "Disposição", value: DISPOSITION_LABELS[result.disposition] },
          { label: "BUN usado", value: String(result.bunMgDl), unit: "mg/dL" },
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
          <CalculatorResultNavigation state={state} resultId="psi-result" />
          <CalculatorPanel
            title="PSI/PORT"
            subtitle="Adultos imunocompetentes com PAC confirmada. Preencha o conjunto completo; ausências não são tratadas como normais."
          >
            <CalculatorStack space="compact">
              <CalculatorField label="Idade" htmlFor="psi-age" {...fieldProps("ageYears")}>
                <CalculatorNumberInput
                  id="psi-age"
                  inputMode="numeric"
                  unit="anos"
                  value={input.ageYears}
                  onChange={(value) => setInput((prev) => ({ ...prev, ageYears: value }))}
                />
              </CalculatorField>
              <CalculatorSegmentedControl
                id="psi-sex"
                aria-label="Sexo"
                {...fieldProps("sex")}
                tone="info"
                value={input.sex}
                onChange={(sex) => setInput((prev) => ({ ...prev, sex }))}
                items={calculatorSegmentedControlItems}
              />
              {NUMERIC_FIELDS.map(([field, label, unit]) => (
                <CalculatorField
                  key={field}
                  label={label}
                  htmlFor={`psi-${field}`}
                  {...fieldProps(field)}
                >
                  <CalculatorNumberInput
                    id={`psi-${field}`}
                    inputMode="decimal"
                    step="any"
                    unit={unit || undefined}
                    value={input[field]}
                    onChange={(value) => setInput((prev) => ({ ...prev, [field]: value }))}
                  />
                </CalculatorField>
              ))}
              <CalculatorField label="BUN ou ureia" htmlFor="psi-bun" {...fieldProps("bunValue")}>
                <CalculatorNumberInput
                  id="psi-bun"
                  inputMode="decimal"
                  step="any"
                  unit={BUN_UNIT_LABELS[input.bunUnit]}
                  value={input.bunValue}
                  onChange={(value) => setInput((prev) => ({ ...prev, bunValue: value }))}
                />
              </CalculatorField>
              <CalculatorField
                label="Unidade BUN/ureia"
                htmlFor="psi-bun-unit"
                {...fieldProps("bunUnit")}
              >
                <select
                  id="psi-bun-unit"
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
              <CalculatorField
                label="Oxigenação"
                htmlFor="psi-oxygen"
                {...fieldProps("oxygenationValue")}
              >
                <CalculatorNumberInput
                  id="psi-oxygen"
                  inputMode="decimal"
                  step="any"
                  unit={input.oxygenationUnit === "spo2-percent" ? "SpO2 %" : "PaO2 mmHg"}
                  value={input.oxygenationValue}
                  onChange={(value) => setInput((prev) => ({ ...prev, oxygenationValue: value }))}
                />
              </CalculatorField>
              <CalculatorField
                label="Tipo de oxigenação"
                htmlFor="psi-oxygen-unit"
                {...fieldProps("oxygenationUnit")}
              >
                <select
                  id="psi-oxygen-unit"
                  className={calculatorSelectClassName}
                  value={input.oxygenationUnit}
                  onChange={(event) => {
                    const oxygenationUnit = event.target.value;
                    if (oxygenationUnit !== "pao2-mm-hg" && oxygenationUnit !== "spo2-percent")
                      return;
                    resetTouchedFields(["oxygenationValue"]);
                    setInput((prev) => ({
                      ...prev,
                      oxygenationUnit,
                      oxygenationValue: "",
                    }));
                  }}
                >
                  <option value="spo2-percent">SpO2 %</option>
                  <option value="pao2-mm-hg">PaO2 mmHg</option>
                </select>
              </CalculatorField>
            </CalculatorStack>
          </CalculatorPanel>

          <CalculatorPanel
            title="Comorbidades e achados"
            badge={
              !hasConfirmedDefaults
                ? "Rascunho não confirmado"
                : `${CHECKS.length - unconfirmedChecks.length} de ${CHECKS.length} confirmados`
            }
          >
            <CalculatorStack>
              {CHECKS.map(([field, label]) => (
                <CalculatorBooleanChoice
                  key={field}
                  id={`psi-${field}`}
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
                        event.currentTarget.closest("[data-calculator-instance]"),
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
              id="psi-result"
              actions={
                <CopyButton text={copyText} feedbackKey={copyText} label="Copiar resultado" />
              }
              title="PSI/PORT"
              tone={
                result.disposition === "outpatient"
                  ? "info"
                  : result.disposition === "observation"
                    ? "warning"
                    : "danger"
              }
              value={result.riskClass}
              unit={`${result.score} pts`}
              summary={result.interpretation.summary}
              recommendations={result.interpretation.recommendations}
              inputs={review}
            >
              <CalculatorStack space="compact">
                <div className="grid gap-2 sm:grid-cols-2">
                  <CalculatorMetricCard
                    label="Disposição"
                    value={DISPOSITION_LABELS[result.disposition]}
                  />
                  <CalculatorMetricCard label="BUN usado" value={`${result.bunMgDl} mg/dL`} />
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
              </CalculatorStack>
            </CalculatorResult>
          ) : isLoading ? (
            <CalculatorNote tone="neutral">
              <output aria-busy="true">Calculando resultado…</output>
            </CalculatorNote>
          ) : (
            <CalculatorNote
              tone={failureReason || parsed.status === "invalid" ? "danger" : "neutral"}
            >
              {failureReason ??
                "Preencha todos os dados e confirme os achados antes de calcular PSI/PORT."}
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
