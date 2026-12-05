import { Option, Schema, Struct } from "effect";
import { useToolNavigation } from "../../../../../shared/components/calculator/useToolNavigation";
import { curb65InputSchema } from "@medsuite/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/curb-65/schema";
import { useProposalInputs } from "../../../../../shared/components/calculator/proposalInputContext";
import { focusCalculatorInput } from "../../../../../shared/components/calculator/calculatorFocus";
import * as React from "react";
import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorField,
  CalculatorGrid,
  CalculatorNote,
  CalculatorNumberInput,
  CalculatorPanel,
  CalculatorResult,
  CalculatorScoreScale,
  CalculatorSegmentedControl,
  CalculatorStack,
  calculatorSelectClassName,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  useCalculatorCaseState,
} from "../../../../../shared/components/calculator/index";

import { evaluateCurb65 } from "@medsuite/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/curb-65/calculate";
import { parseCurb65Form, createCurb65Form, type Curb65FormInput } from "./form";
import { formatClinicalResultCopy } from "@medsuite/medcalc-presentation";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { getCurb65Review } from "./resultCopy";
import { CalculatorBooleanChoice } from "../../../../../shared/components/calculator/CalculatorBooleanChoice";
import { useFocusAfterConfirmation } from "../../../../../shared/components/calculator/calculatorFocus";

const REQUIRED_INPUT_MESSAGE =
  "Preencha confusão, frequência respiratória, pressão arterial e idade. No modo CURB-65, informe também a ureia.";
const MISSING_UREA_MESSAGE = "Informe a ureia para calcular CURB-65 ou alterne para CRB-65.";
const UREA_REQUIRED_REASON = "CURB-65 requer ureia ou BUN informado.";
const App: React.FC<CalculatorAppProps> = ({ meta, tool, onToolChange }) => {
  const { selectTool, navigationError } = useToolNavigation(onToolChange);
  const caseState = useCalculatorCaseState();
  const proposalInputs = useProposalInputs(meta.id);
  const [hasConfirmedDefaults, setHasConfirmedDefaults] = useState(false);
  const [input, setInput] = useState<Curb65FormInput>(() => {
    const form = createCurb65Form(tool?.selection === "crb-65" ? "crb-65" : "curb-65");
    if (!proposalInputs) return { ...form, confusion: "no" };
    const parsed = Schema.decodeUnknownOption(
      curb65InputSchema.mapFields(Struct.map(Schema.optional)),
    )(proposalInputs);
    if (!Option.isSome(parsed)) return form;
    const {
      confusion,
      respiratoryRate,
      systolicBloodPressure,
      diastolicBloodPressure,
      ageYears,
      urea,
    } = parsed.value;
    return {
      ...form,
      confusion: confusion === undefined ? "" : confusion ? "yes" : "no",
      respiratoryRate: String(respiratoryRate ?? ""),
      systolicBloodPressure: String(systolicBloodPressure ?? ""),
      diastolicBloodPressure: String(diastolicBloodPressure ?? ""),
      ageYears: String(ageYears ?? ""),
      ureaValue: String(urea?.value ?? ""),
      ureaUnit: urea?.unit ?? form.ureaUnit,
    };
  });
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const parsed = useMemo(() => parseCurb65Form(input), [input]);
  const fieldError = (name: string) => (touched[name] ? parsed.fieldErrors[name] : undefined);
  const touch = (name: string) => setTouched((previous) => ({ ...previous, [name]: true }));

  const confirmedInput = hasConfirmedDefaults ? parsed.input : null;
  const { evaluation: engineEvaluation, isLoading } = useAsyncClinicalEvaluation(
    evaluateCurb65,
    confirmedInput,
  );
  const focusAfterConfirmation = useFocusAfterConfirmation(
    confirmedInput,
    engineEvaluation !== null,
  );
  const evaluation = engineEvaluation ?? {
    ok: false as const,
    reason: !parsed.input
      ? parsed.status === "invalid"
        ? "Revise os valores informados nos campos."
        : REQUIRED_INPUT_MESSAGE
      : !hasConfirmedDefaults
        ? "Revise o rascunho e confirme as respostas."
        : "",
  };

  const score = evaluation.ok ? evaluation.value.score : null;
  const resultSummary = evaluation.ok
    ? evaluation.value.interpretation.summary
    : evaluation.reason === UREA_REQUIRED_REASON
      ? MISSING_UREA_MESSAGE
      : evaluation.reason;
  const scoreScaleBands = evaluation.ok ? evaluation.value.scoreBands : undefined;
  const resultTone = evaluation.ok
    ? evaluation.value.interpretation.severity === "low"
      ? "info"
      : evaluation.value.interpretation.severity === "high"
        ? "danger"
        : "warning"
    : evaluation.reason === REQUIRED_INPUT_MESSAGE || evaluation.reason === UREA_REQUIRED_REASON
      ? "neutral"
      : "warning";
  const maxScore = scoreScaleBands?.at(-1)?.max;

  const fields: [keyof Curb65FormInput, string, string][] = [
    ["confusion", "Confusão", "curb-confusion"],
    ["respiratoryRate", "Frequência respiratória", "curb-respiratory-rate"],
    ["systolicBloodPressure", "PAS", "curb-sbp"],
    ["diastolicBloodPressure", "PAD", "curb-dbp"],
    ["ageYears", "Idade", "curb-age"],
    ...(input.mode === "curb-65"
      ? [["ureaValue", "Ureia ou BUN", "curb-urea"] as [keyof Curb65FormInput, string, string]]
      : []),
  ];
  const items: React.ComponentProps<typeof CalculatorFormStatus>["items"] = fields.flatMap<
    React.ComponentProps<typeof CalculatorFormStatus>["items"][number]
  >(([field, label, controlId]) => {
    const value = input[field];
    if (!value) return [{ controlId, label, kind: "missing" as const }];
    if (parsed.fieldErrors[field]) return [{ controlId, label, kind: "invalid" as const }];
    return [];
  });
  const state = evaluation.ok
    ? "current"
    : engineEvaluation || parsed.status === "invalid"
      ? "invalid"
      : isLoading
        ? "calculating"
        : parsed.input && !hasConfirmedDefaults
          ? "awaiting-confirmation"
          : "incomplete";
  const reviewedInputs = getCurb65Review(input);
  const copyText = evaluation.ok
    ? formatClinicalResultCopy({
        name: input.mode.toUpperCase(),
        version: meta.version,
        results: [
          {
            label: input.mode.toUpperCase(),
            value: String(evaluation.value.score),
            unit: "pontos",
          },
        ],
        inputs: reviewedInputs,
        interpretation: evaluation.value.interpretation,
        references: meta.references,
      })
    : "";

  return (
    <CalculatorCanvas
      data-local-calculator
      onValidate={() =>
        setTouched(Object.fromEntries(Object.keys(parsed.fieldErrors).map((name) => [name, true])))
      }
    >
      <output aria-live="polite">{navigationError}</output>
      <CalculatorGrid variant="aside-main-balanced">
        <CalculatorStack>
          <CalculatorFormStatus
            state={state}
            items={items}
            message={!evaluation.ok && items.length === 0 ? resultSummary : undefined}
          />
          <CalculatorResultNavigation state={state} resultId="curb-result" />
          <CalculatorPanel
            title="Entradas"
            subtitle="Escolha o modo e informe os critérios clínicos disponíveis."
          >
            {!tool?.mode ? (
              <div data-calculator-instrument>
                <CalculatorSegmentedControl
                  aria-label="Modo do escore"
                  tone="info"
                  value={input.mode}
                  onChange={(mode) => {
                    if (onToolChange) void selectTool(mode);
                    else {
                      setInput(createCurb65Form(mode));
                      setTouched({});
                    }
                  }}
                  items={calculatorSegmentedControlItems}
                />
              </div>
            ) : null}

            <CalculatorStack className="mt-3" space="comfortable">
              <CalculatorBooleanChoice
                id="curb-confusion"
                label="Confusão"
                description={
                  hasConfirmedDefaults
                    ? "AMTS ≤8 ou nova desorientação em pessoa, lugar ou tempo."
                    : "AMTS ≤8 ou nova desorientação em pessoa, lugar ou tempo. A resposta pré-selecionada é um rascunho até a confirmação."
                }
                error={fieldError("confusion")}
                value={input.confusion === "" ? null : input.confusion === "yes"}
                onChange={(value) =>
                  setInput((previous) => ({
                    ...previous,
                    confusion: value === null ? "" : value ? "yes" : "no",
                  }))
                }
              />

              <CalculatorField
                label="Frequência respiratória (irpm)"
                htmlFor="curb-respiratory-rate"
                error={fieldError("respiratoryRate")}
              >
                <CalculatorNumberInput
                  id="curb-respiratory-rate"
                  onBlur={() => touch("respiratoryRate")}
                  min={4}
                  max={80}
                  step={1}
                  inputMode="numeric"
                  unit="irpm"
                  value={input.respiratoryRate}
                  onChange={(value) => setInput((prev) => ({ ...prev, respiratoryRate: value }))}
                />
              </CalculatorField>

              <CalculatorField
                label="PAS (mmHg)"
                htmlFor="curb-sbp"
                error={fieldError("systolicBloodPressure")}
              >
                <CalculatorNumberInput
                  id="curb-sbp"
                  onBlur={() => touch("systolicBloodPressure")}
                  min={40}
                  max={300}
                  step={1}
                  inputMode="numeric"
                  unit="mmHg"
                  value={input.systolicBloodPressure}
                  onChange={(value) =>
                    setInput((prev) => ({
                      ...prev,
                      systolicBloodPressure: value,
                    }))
                  }
                />
              </CalculatorField>

              <CalculatorField
                label="PAD (mmHg)"
                htmlFor="curb-dbp"
                error={fieldError("diastolicBloodPressure")}
              >
                <CalculatorNumberInput
                  id="curb-dbp"
                  onBlur={() => touch("diastolicBloodPressure")}
                  min={20}
                  max={200}
                  step={1}
                  inputMode="numeric"
                  unit="mmHg"
                  value={input.diastolicBloodPressure}
                  onChange={(value) =>
                    setInput((prev) => ({
                      ...prev,
                      diastolicBloodPressure: value,
                    }))
                  }
                />
              </CalculatorField>

              <CalculatorField
                label="Idade (anos)"
                htmlFor="curb-age"
                error={fieldError("ageYears")}
              >
                <CalculatorNumberInput
                  id="curb-age"
                  onBlur={() => touch("ageYears")}
                  min={18}
                  max={130}
                  step={1}
                  inputMode="numeric"
                  unit="anos"
                  value={input.ageYears}
                  onChange={(value) => setInput((prev) => ({ ...prev, ageYears: value }))}
                />
              </CalculatorField>

              {input.mode === "curb-65" ? (
                <>
                  <CalculatorField
                    label="Ureia ou BUN"
                    htmlFor="curb-urea"
                    error={fieldError("ureaValue")}
                  >
                    <CalculatorNumberInput
                      id="curb-urea"
                      onBlur={() => touch("ureaValue")}
                      min={0}
                      step="any"
                      inputMode="decimal"
                      unit={
                        input.ureaUnit === "mmol-l"
                          ? "mmol/L"
                          : input.ureaUnit === "mg-dl"
                            ? "mg/dL"
                            : "BUN mg/dL"
                      }
                      value={input.ureaValue}
                      onChange={(value) =>
                        setInput((prev) => ({
                          ...prev,
                          ureaValue: value,
                        }))
                      }
                    />
                  </CalculatorField>

                  <CalculatorField
                    label="Unidade da ureia"
                    htmlFor="curb-urea-unit"
                    error={fieldError("ureaUnit")}
                  >
                    <select
                      id="curb-urea-unit"
                      onBlur={() => touch("ureaUnit")}
                      value={input.ureaUnit}
                      onChange={(event) => {
                        const ureaUnit = event.target.value;
                        if (
                          ureaUnit !== "mmol-l" &&
                          ureaUnit !== "mg-dl" &&
                          ureaUnit !== "bun-mg-dl"
                        )
                          return;
                        setInput((prev) => ({
                          ...prev,
                          ureaUnit,
                          ureaValue: "",
                        }));
                        setTouched((previous) => ({ ...previous, ureaValue: false }));
                      }}
                      className={calculatorSelectClassName}
                    >
                      <option value="mmol-l">mmol/L</option>
                      <option value="mg-dl">mg/dL</option>
                      <option value="bun-mg-dl">BUN mg/dL</option>
                    </select>
                  </CalculatorField>
                </>
              ) : null}
              {!hasConfirmedDefaults ? (
                <>
                  <CalculatorNote tone="neutral">
                    A resposta “Não” é um rascunho. Revise os critérios e confirme para ver o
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
              <CalculatorActionButton
                fullWidth
                onClick={(event) => {
                  setInput(createCurb65Form(input.mode));
                  setHasConfirmedDefaults(true);
                  setTouched({});
                  caseState?.clearEdited();
                  const canvas =
                    event.currentTarget.closest<HTMLElement>("[data-local-calculator]");
                  requestAnimationFrame(() => focusCalculatorInput(canvas));
                }}
              >
                Limpar
              </CalculatorActionButton>
            </CalculatorStack>
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack>
          <div id="curb-result" tabIndex={-1}>
            <CalculatorResult
              aria-busy={isLoading || undefined}
              actions={
                evaluation.ok ? (
                  <CopyButton text={copyText} feedbackKey={copyText} label="Copiar resultado" />
                ) : undefined
              }
              title={input.mode.toUpperCase()}
              tone={resultTone}
              value={isLoading ? "…" : <span data-testid="curb65-score">{score ?? "—"}</span>}
              summary={isLoading ? "Calculando resultado…" : resultSummary}
              badge="Score"
              {...(evaluation.ok
                ? { recommendations: evaluation.value.interpretation.recommendations }
                : {})}
              status={evaluation.ok ? "current" : "incomplete"}
              inputs={evaluation.ok ? reviewedInputs : undefined}
            >
              {score !== null && scoreScaleBands && maxScore !== undefined ? (
                <CalculatorScoreScale
                  ariaLabel={`Escala visual do ${input.mode.toUpperCase()}`}
                  value={score}
                  min={0}
                  max={maxScore}
                  bands={scoreScaleBands}
                  valueLabel={`${score}/${maxScore}`}
                  emptyLabel="Score indisponível"
                />
              ) : null}
              {evaluation.ok
                ? evaluation.value.interpretation.warnings.map((warning) => (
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
                  ))
                : null}
            </CalculatorResult>
          </div>
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;

const calculatorSegmentedControlItems = [
  { value: "curb-65", label: "CURB-65" },
  { value: "crb-65", label: "CRB-65" },
] as const;
