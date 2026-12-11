import * as React from "react";
import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorActionButton,
  CalculatorEmptyState,
  CalculatorField,
  CalculatorGrid,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorNumberInput,
  CalculatorPanel,
  CalculatorResult,
  CalculatorSegmentedControl,
  CalculatorStack,
  useFormFieldErrors,
  useAsyncClinicalEvaluation,
  type CalculatorSegmentedItem,
  CalculatorFormStatus,
  CalculatorResultNavigation,
} from "../../../../../shared/components/calculator/index";

import { usePatientTransfer } from "../../../../../shared/components/calculator/patientTransferContext";
import { PatientTransferActions } from "../../../../../shared/components/calculator/patientTransferUI";
import { evaluateRenalDrugDosing } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/renal-drug-dosing/calculate";
import {
  initialRenalDrugDosingFormInput,
  parseRenalDrugDosingForm,
  type RenalDrugDosingFormInput,
} from "./form";
import { NUMERIC_FIELDS, PATIENT_INPUT_FIELDS, SEX_ITEMS } from "./inputFields";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import CopyButton from "../../../../../shared/components/ui/CopyButton";

type ApplicabilityField =
  "isPregnant" | "hasUnstableCreatinine" | "isReceivingKidneyReplacementTherapy";
const YES_NO_ITEMS = [
  { value: "no", label: "Não" },
  { value: "yes", label: "Sim" },
] satisfies CalculatorSegmentedItem<"yes" | "no">[];

const APPLICABILITY_FIELDS: Array<{
  field: ApplicabilityField;
  label: string;
  helper: string;
}> = [
  {
    field: "isPregnant",
    label: "Gestação em curso?",
    helper: "Equações de eTFG e Cockcroft–Gault não são válidas para dose renal na gestação.",
  },
  {
    field: "hasUnstableCreatinine",
    label: "Creatinina em mudança rápida ou suspeita de AKI?",
    helper: "Estimativas estáticas pressupõem creatinina em estado estável.",
  },
  {
    field: "isReceivingKidneyReplacementTherapy",
    label: "Em diálise ou outra terapia renal substitutiva?",
    helper: "A dose depende da modalidade, do fluxo e do momento da sessão.",
  },
];

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const [input, setInput] = useState<RenalDrugDosingFormInput>(initialRenalDrugDosingFormInput);
  usePatientTransfer(input, PATIENT_INPUT_FIELDS, (values) =>
    setInput((previous) => ({ ...previous, ...values })),
  );
  const parsed = useMemo(() => parseRenalDrugDosingForm(input), [input]);
  const { fieldProps, showAllFieldErrors } = useFormFieldErrors(parsed.fieldErrors);
  const { evaluation, isLoading, isRuntimeError, retry } = useAsyncClinicalEvaluation(
    evaluateRenalDrugDosing,
    parsed.input,
  );
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = !isRuntimeError && evaluation && !evaluation.ok ? evaluation.reason : null;
  const reviewState = result
    ? "current"
    : parsed.status === "invalid" || failureReason
      ? "invalid"
      : isLoading
        ? "calculating"
        : "incomplete";
  const controls: Record<string, { controlId: string; label: string }> = {
    ageYears: { controlId: "renal-age", label: "Idade" },
    sex: { controlId: "renal-sex", label: "Sexo" },
    ...Object.fromEntries(
      NUMERIC_FIELDS.map(([field, label]) => [field, { controlId: `renal-${field}`, label }]),
    ),
    ...Object.fromEntries(
      APPLICABILITY_FIELDS.map(({ field, label }) => [
        field,
        { controlId: `renal-${field}`, label },
      ]),
    ),
  };
  const items = Object.keys(parsed.fieldErrors).flatMap((name) => {
    const control = controls[name];
    if (!control) return [];
    const missing = (parsed.issues ?? []).some(
      (issue) => issue.path[0] === name && issue.code === "required",
    );
    return [{ ...control, kind: missing ? ("missing" as const) : ("invalid" as const) }];
  });
  if (failureReason)
    for (const { field } of APPLICABILITY_FIELDS) {
      const control = controls[field];
      if (input[field] === "yes" && control) items.push({ ...control, kind: "invalid" });
    }
  const resultInputs = [
    { label: "Idade", value: input.ageYears, unit: "anos" },
    { label: "Sexo", value: SEX_ITEMS.find((item) => item.value === input.sex)?.label ?? "" },
    ...NUMERIC_FIELDS.map(([field, label, unit]) => ({
      label,
      value: input[field] || "Não informada",
      unit: input[field] ? unit : "",
    })),
    ...APPLICABILITY_FIELDS.map(({ field, label }) => ({
      label,
      value: YES_NO_ITEMS.find((item) => item.value === input[field])?.label ?? "Não informado",
    })),
  ];
  const copyText = result
    ? formatClinicalResultCopy({
        name: meta.name,
        version: meta.version,
        inputs: resultInputs,
        results: [
          {
            label: "eTFG não indexada",
            value:
              result.nonIndexedEgfr === null ? "Não informada" : `${result.nonIndexedEgfr} mL/min`,
          },
          { label: "CG peso atual", value: `${result.cockcroftGault.actualBodyWeight} mL/min` },
          { label: "IBW", value: `${result.idealBodyWeightKg} kg` },
          {
            label: "AdjBW0,4",
            value:
              result.adjustedBodyWeightKg === null
                ? "Não aplicável"
                : `${result.adjustedBodyWeightKg} kg`,
          },
          { label: "IMC", value: `${result.bodyMassIndex} kg/m²` },
          { label: "BSA", value: `${result.bodySurfaceAreaM2} m²` },
          { label: "CG IBW", value: `${result.cockcroftGault.idealBodyWeight} mL/min` },
          {
            label: "CG AdjBW0,4",
            value:
              result.cockcroftGault.adjustedBodyWeight === null
                ? "Não aplicável"
                : `${result.cockcroftGault.adjustedBodyWeight} mL/min`,
          },
          {
            label: "Limitação",
            value: "Estimativas para bula/dose; não use como estadiamento de DRC.",
          },
        ],
        interpretation: result.interpretation,
        references: meta.references,
      })
    : null;

  return (
    <CalculatorCanvas onValidate={showAllFieldErrors}>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          {!isRuntimeError ? (
            <CalculatorFormStatus
              state={reviewState}
              items={items}
              message={failureReason ?? undefined}
            />
          ) : null}
          <CalculatorResultNavigation
            state={reviewState}
            resultId="renal-result"
            onReview={() => document.getElementById("renal-age")?.focus()}
          />
          <CalculatorPanel
            title="Prescrição renal"
            subtitle="Estimativas para bula/dose; não use como estadiamento de DRC."
          >
            <CalculatorStack space="compact">
              <CalculatorField label="Idade" htmlFor="renal-age" {...fieldProps("ageYears")}>
                <CalculatorNumberInput
                  id="renal-age"
                  inputMode="numeric"
                  min={18}
                  max={120}
                  step={1}
                  unit="anos"
                  value={input.ageYears}
                  onChange={(value) => setInput((prev) => ({ ...prev, ageYears: value }))}
                />
              </CalculatorField>
              <CalculatorSegmentedControl
                id="renal-sex"
                aria-label="Sexo"
                {...fieldProps("sex")}
                tone="info"
                value={input.sex}
                onChange={(sex) => setInput((prev) => ({ ...prev, sex }))}
                items={SEX_ITEMS}
              />
              {NUMERIC_FIELDS.map(([field, label, unit, min, max]) => (
                <CalculatorField
                  key={field}
                  label={label}
                  htmlFor={`renal-${field}`}
                  {...fieldProps(field)}
                >
                  <CalculatorNumberInput
                    id={`renal-${field}`}
                    inputMode="decimal"
                    min={min}
                    max={max}
                    step="any"
                    unit={unit}
                    value={input[field]}
                    onChange={(value) => setInput((prev) => ({ ...prev, [field]: value }))}
                  />
                </CalculatorField>
              ))}
              {APPLICABILITY_FIELDS.map(({ field, helper, label }) => {
                const labelId = `renal-${field}-label`;
                return (
                  <div key={field}>
                    <p id={labelId} className="mb-1 text-xs font-bold text-clinical-muted">
                      {label}
                    </p>
                    <CalculatorSegmentedControl
                      id={`renal-${field}`}
                      aria-labelledby={labelId}
                      {...fieldProps(field)}
                      tone="info"
                      allowDeselect
                      optionAlignment="center"
                      value={input[field] || null}
                      onChange={(value) =>
                        setInput((previous) => ({ ...previous, [field]: value ?? "" }))
                      }
                      items={YES_NO_ITEMS}
                    />
                    <p className="mt-1 text-[11px] leading-relaxed text-clinical-muted">{helper}</p>
                  </div>
                );
              })}
              <PatientTransferActions
                form={input}
                fields={PATIENT_INPUT_FIELDS}
                source={meta.name}
              />
            </CalculatorStack>
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack className="lg:sticky lg:top-4">
          {result ? (
            <CalculatorResult
              id="renal-result"
              actions={
                copyText ? (
                  <CopyButton
                    label="Copiar resultado e entradas"
                    text={copyText}
                    feedbackKey={copyText}
                  />
                ) : undefined
              }
              title="Cockcroft–Gault · peso atual"
              tone="info"
              value={result.cockcroftGault.actualBodyWeight}
              unit="mL/min"
              summary={result.interpretation.summary}
              recommendations={result.interpretation.recommendations}
              inputs={resultInputs}
            >
              <div className="grid gap-2 sm:grid-cols-2">
                <CalculatorMetricCard
                  label="eTFG não indexada"
                  value={
                    result.nonIndexedEgfr === null
                      ? "Não informada"
                      : `${result.nonIndexedEgfr} mL/min`
                  }
                />
                <CalculatorMetricCard
                  label="CG peso atual"
                  value={`${result.cockcroftGault.actualBodyWeight} mL/min`}
                />
                <CalculatorMetricCard label="IBW" value={`${result.idealBodyWeightKg} kg`} />
                <CalculatorMetricCard
                  label="AdjBW0,4"
                  value={
                    result.adjustedBodyWeightKg === null
                      ? "Não aplicável"
                      : `${result.adjustedBodyWeightKg} kg`
                  }
                />
                <CalculatorMetricCard label="IMC" value={`${result.bodyMassIndex} kg/m²`} />
                <CalculatorMetricCard label="BSA" value={`${result.bodySurfaceAreaM2} m²`} />
                <CalculatorMetricCard
                  label="CG IBW"
                  value={`${result.cockcroftGault.idealBodyWeight} mL/min`}
                />
                <CalculatorMetricCard
                  label="CG AdjBW0,4"
                  value={
                    result.cockcroftGault.adjustedBodyWeight === null
                      ? "Não aplicável"
                      : `${result.cockcroftGault.adjustedBodyWeight} mL/min`
                  }
                />
              </div>
              <div className="mt-3 space-y-2">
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
          ) : isLoading ? (
            <CalculatorNote tone="neutral">
              <output aria-busy="true">Calculando resultado…</output>
            </CalculatorNote>
          ) : isRuntimeError ? (
            <CalculatorNote title="Falha no motor de cálculo" tone="danger" role="alert">
              <p>Não foi possível executar o cálculo. Os dados preenchidos foram mantidos.</p>
              <CalculatorActionButton className="mt-2" size="sm" onClick={retry}>
                Tentar novamente
              </CalculatorActionButton>
            </CalculatorNote>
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
            <CalculatorEmptyState
              title="Preencha os dados para comparar os métodos"
              description="Idade, sexo, altura, peso, creatinina e os limites de aplicabilidade são obrigatórios."
            />
          )}
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;
