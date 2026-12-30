import { useToolNavigation } from "../../../shared/components/calculator/useToolNavigation";
import { focusCalculatorInput } from "../../../shared/components/calculator/calculatorFocus";
import * as React from "react";
import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorEmptyState,
  CalculatorGrid,
  CalculatorNote,
  CalculatorPanel,
  CalculatorResult,
  CalculatorSegmentedControl,
  CalculatorStack,
  calculatorListClassName,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  useCalculatorCaseState,
} from "../../../shared/components/calculator/index";

import { CALCULATOR_MODES, LIMITATIONS, QSOFA_FIELDS } from "./content";
import {
  buildQSofaInput,
  buildSofaInput,
  createInitialQSofaFormState,
  createInitialSofaFormState,
  updateSofaFormField,
  type RawQSofaFormState,
  type RawSofaFormState,
} from "./formState";
import { buildSofaAppModel, evaluateSofaForm, type CalculatorMode } from "./model";
import { ClassicResultPanel, QSofaForm, QSofaResultPanel, SofaClassicForm } from "./panels";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import CopyButton from "../../../shared/components/ui/CopyButton";
import { getClassicInputReview, getQSofaInputReview } from "./inputReview";
import { getSofaResultRows } from "./resultCopy";
import { prefillUnconfirmedBooleanDraft } from "../../../shared/components/calculator/booleanDraft";
import { useFocusAfterConfirmation } from "../../../shared/components/calculator/calculatorFocus";

const unansweredQSofa = buildQSofaInput(createInitialQSofaFormState());

const App: React.FC<CalculatorAppProps> = ({ meta, tool, onToolChange }) => {
  const { selectTool, navigationError } = useToolNavigation(onToolChange);
  const caseState = useCalculatorCaseState();
  const [hasConfirmedQSofa, setHasConfirmedQSofa] = useState(false);
  const [localMode, setLocalMode] = useState<CalculatorMode>("sofa");
  const mode: CalculatorMode =
    tool?.selection === "qsofa" ? "qsofa" : tool?.selection === "sofa" ? "sofa" : localMode;
  const setMode = (value: CalculatorMode) => {
    if (onToolChange) void selectTool(value);
    else setLocalMode(value);
  };
  const [sofaForm, setSofaForm] = useState<RawSofaFormState>(createInitialSofaFormState);
  const [qsofaForm, setQSofaForm] = useState<RawQSofaFormState>(() =>
    prefillUnconfirmedBooleanDraft(
      createInitialQSofaFormState(),
      QSOFA_FIELDS.map((field) => field.key),
    ),
  );

  const parsedSofa = useMemo(() => buildSofaInput(sofaForm), [sofaForm]);
  const parsedQSofa = useMemo(() => buildQSofaInput(qsofaForm), [qsofaForm]);
  const { input, errors } =
    mode === "sofa" ? parsedSofa : hasConfirmedQSofa ? parsedQSofa : unansweredQSofa;
  const { evaluation, isLoading, isRuntimeError, retry } = useAsyncClinicalEvaluation(
    evaluateSofaForm,
    input,
  );
  const focusAfterConfirmation = useFocusAfterConfirmation(input, evaluation !== null);
  const {
    classicReadiness,
    classicResult,
    isReady,
    result,
    resultTone,
    requiresRespiratorySupportAnswer,
  } = buildSofaAppModel(errors, evaluation);
  const failureReason = evaluation?.ok === false ? evaluation.reason : null;

  const setSofaField = (path: string, value: string | boolean) => {
    setSofaForm((prev) => updateSofaFormField(prev, path, value));
  };

  const resetCurrentMode = () => {
    caseState?.clearEdited();
    if (mode === "sofa") {
      setSofaForm(createInitialSofaFormState());
      return;
    }

    setQSofaForm(createInitialQSofaFormState());
    setHasConfirmedQSofa(true);
  };

  const state =
    failureReason || Object.keys(errors).some((key) => key !== "qsofa")
      ? "invalid"
      : isReady && result && (result.mode === "qsofa" || classicReadiness === "complete")
        ? "current"
        : isLoading
          ? "calculating"
          : "incomplete";
  const reviewedInputs =
    mode === "qsofa" ? getQSofaInputReview(qsofaForm) : getClassicInputReview(sofaForm, errors);
  const classicControls = [
    {
      path: "respiratory.pao2",
      controlId: "sofa-pao2",
      label: "PaO₂",
      missing: !sofaForm.respiratory.pao2.trim(),
    },
    {
      path: "respiratory.fio2",
      controlId: "sofa-fio2",
      label: "FiO₂",
      missing: !sofaForm.respiratory.fio2.trim(),
    },
    {
      path: "respiratory.respiratorySupport",
      controlId: "sofa-respiratory-support",
      label: "Suporte respiratório",
      missing: requiresRespiratorySupportAnswer,
    },
    {
      path: "coagulation.platelets",
      controlId: "sofa-platelets",
      label: "Plaquetas",
      missing: !sofaForm.coagulation.platelets.trim(),
    },
    {
      path: "hepatic.bilirubin",
      controlId: "sofa-bilirubin",
      label: "Bilirrubina",
      missing: !sofaForm.hepatic.bilirubin.trim(),
    },
    {
      path: "cardiovascular.map",
      controlId: "sofa-map",
      label: "PAM",
      missing:
        sofaForm.cardiovascular.vasoactiveStatus === "none" && !sofaForm.cardiovascular.map.trim(),
    },
    {
      path: "cardiovascular.vasoactiveStatus",
      controlId:
        sofaForm.cardiovascular.vasoactiveStatus === "present"
          ? "sofa-agent-selection"
          : "sofa-vasoactive",
      label:
        sofaForm.cardiovascular.vasoactiveStatus === "present"
          ? "Agente em uso"
          : "Agentes vasoativos",
      missing: sofaForm.cardiovascular.vasoactiveStatus === "",
    },
    {
      path: "cardiovascular.dopamineDose",
      controlId: "sofa-dose-dopamina",
      label: "Dose de dopamina",
      dose: true,
      missing:
        sofaForm.cardiovascular.vasoactiveStatus === "present" &&
        sofaForm.cardiovascular.dopamineInUse &&
        !sofaForm.cardiovascular.dopamineDose.trim(),
    },
    {
      path: "cardiovascular.epinephrineDose",
      controlId: "sofa-dose-adrenalina",
      label: "Dose de adrenalina",
      dose: true,
      missing:
        sofaForm.cardiovascular.vasoactiveStatus === "present" &&
        sofaForm.cardiovascular.epinephrineInUse &&
        !sofaForm.cardiovascular.epinephrineDose.trim(),
    },
    {
      path: "cardiovascular.norepinephrineDose",
      controlId: "sofa-dose-noradrenalina",
      label: "Dose de noradrenalina",
      dose: true,
      missing:
        sofaForm.cardiovascular.vasoactiveStatus === "present" &&
        sofaForm.cardiovascular.norepinephrineInUse &&
        !sofaForm.cardiovascular.norepinephrineDose.trim(),
    },
    {
      path: "neurologic.glasgow",
      controlId: "sofa-glasgow",
      label: "Glasgow",
      missing: !sofaForm.neurologic.glasgow.trim(),
    },
    {
      path: "renal.creatinine",
      controlId: "sofa-creatinine",
      label:
        !sofaForm.renal.creatinine.trim() && !sofaForm.renal.urineOutput.trim()
          ? "Creatinina ou diurese"
          : "Creatinina",
      missing: !sofaForm.renal.creatinine.trim() && !sofaForm.renal.urineOutput.trim(),
    },
    { path: "renal.urineOutput", controlId: "sofa-urine", label: "Diurese", missing: false },
  ];
  const items =
    mode === "qsofa"
      ? QSOFA_FIELDS.filter((field) => qsofaForm[field.key] === null).map((field) => ({
          controlId: "qsofa-" + field.key,
          label: field.label,
          kind: "missing" as const,
          onReview: () =>
            document.querySelector<HTMLElement>('[aria-label="' + field.label + ': Não"]')?.focus(),
        }))
      : classicControls
          .filter((field) => errors[field.path] || field.missing)
          .map((field) => ({
            controlId: field.controlId,
            label: field.label,
            kind: errors[field.path] ? ("invalid" as const) : ("missing" as const),
            onReview: () => {
              const target =
                "dose" in field
                  ? document.querySelector<HTMLElement>('[id^="' + field.controlId + '-"]')
                  : document.getElementById(field.controlId);
              if (target?.matches("input, select, button")) target.focus();
              else
                target
                  ?.querySelector<HTMLElement>(
                    "input:not(:disabled), select:not(:disabled), button:not(:disabled)",
                  )
                  ?.focus();
            },
          }));
  const copyText =
    state === "current" && result
      ? formatClinicalResultCopy({
          name: result.mode === "qsofa" ? "qSOFA" : "SOFA-1",
          version: meta.version,
          results: getSofaResultRows(result),
          inputs: reviewedInputs,
          ...(result.interpretation ? { interpretation: result.interpretation } : {}),
          references: meta.references,
        }) + `\n\nAvisos e limitações:\n${LIMITATIONS.join("\n")}`
      : "";

  return (
    <CalculatorCanvas data-local-calculator density="compact">
      <output aria-live="polite">{navigationError}</output>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorFormStatus
            state={state}
            items={items}
            message={
              mode === "sofa" && state !== "current"
                ? state === "invalid"
                  ? // A runtime failure is reported once, with retry, in the
                    // result panel; repeating it here only duplicates it.
                    isRuntimeError
                    ? "Revise os campos sinalizados nos sistemas abaixo."
                    : (failureReason ?? "Revise os campos sinalizados nos sistemas abaixo.")
                  : "Avalie os seis sistemas para obter o total SOFA-1; sistemas individuais podem ser exibidos antes disso."
                : undefined
            }
          />
          <CalculatorResultNavigation
            state={state}
            resultId="sofa-result"
            onReview={() => document.getElementById("sofa-inputs")?.focus()}
          />
          <div id="sofa-inputs" tabIndex={-1}>
            <CalculatorPanel
              title="Entradas clínicas"
              subtitle="Para adultos: escolha entre SOFA clássico (SOFA-1) e qSOFA complementar. A interpretação depende do contexto clínico."
            >
              <div data-calculator-instrument>
                <CalculatorSegmentedControl
                  aria-label="Modo de avaliação SOFA"
                  value={mode}
                  onChange={(value) => setMode(value)}
                  tone="sage"
                  items={CALCULATOR_MODES.map((calculatorMode) => ({
                    value: calculatorMode.id,
                    label: calculatorMode.label,
                  }))}
                />
              </div>
              <p className="mt-2 text-sm text-clinical-muted">
                {CALCULATOR_MODES.find((calculatorMode) => calculatorMode.id === mode)?.description}
              </p>
            </CalculatorPanel>

            {mode === "sofa" ? (
              <SofaClassicForm
                errors={errors}
                form={sofaForm}
                result={classicResult}
                onFieldChange={setSofaField}
              />
            ) : (
              <QSofaForm
                form={qsofaForm}
                onCriterionChange={(key, value) =>
                  setQSofaForm((prev) => ({ ...prev, [key]: value }))
                }
              />
            )}
          </div>
          <CalculatorPanel title="Ações" eyebrow="Fluxo" padding="compact">
            {mode === "qsofa" && !hasConfirmedQSofa ? (
              <>
                <CalculatorNote tone="neutral">
                  As respostas “Não” são um rascunho. Revise os critérios e confirme para ver o
                  resultado.
                </CalculatorNote>
                <CalculatorActionButton
                  fullWidth
                  disabled={!parsedQSofa.input}
                  onClick={(event) => {
                    if (!parsedQSofa.input) return;
                    focusAfterConfirmation(
                      event.currentTarget.closest<HTMLElement>("[data-calculator-instance]"),
                      parsedQSofa.input,
                    );
                    setHasConfirmedQSofa(true);
                  }}
                >
                  Confirmar respostas
                </CalculatorActionButton>
              </>
            ) : null}
            <CalculatorActionButton
              fullWidth
              onClick={(event) => {
                resetCurrentMode();
                const canvas = event.currentTarget.closest<HTMLElement>("[data-local-calculator]");
                requestAnimationFrame(() => focusCalculatorInput(canvas));
              }}
            >
              Limpar
            </CalculatorActionButton>
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack>
          {isReady && result ? (
            <>
              <div id="sofa-result" tabIndex={-1}>
                <CalculatorResult
                  actions={
                    state === "current" ? (
                      <CopyButton text={copyText} feedbackKey={copyText} label="Copiar resultado" />
                    ) : undefined
                  }
                  status={
                    result.mode === "qsofa" || classicReadiness === "complete"
                      ? "current"
                      : "incomplete"
                  }
                  title={result.mode === "qsofa" ? "Resultado qSOFA" : "Avaliação SOFA-1"}
                  subtitle={
                    result.mode === "qsofa"
                      ? "Estratificação complementar; não usar como rastreio único preferencial."
                      : classicReadiness === "complete"
                        ? "SOFA clássico completo: 6 de 6 sistemas avaliados."
                        : "Avaliação incompleta: somente pontos por domínio, sem total ou classificação clínica."
                  }
                  tone={resultTone}
                  inputs={reviewedInputs}
                >
                  {result.mode === "qsofa" ? (
                    <QSofaResultPanel result={result} />
                  ) : (
                    <ClassicResultPanel result={result} />
                  )}
                </CalculatorResult>
              </div>

              {result.interpretation ? (
                <>
                  <CalculatorNote tone="info">
                    <ul className="list-inside list-disc space-y-1">
                      {result.interpretation.recommendations.map((recommendation) => (
                        <li key={recommendation}>{recommendation}</li>
                      ))}
                    </ul>
                  </CalculatorNote>

                  <CalculatorNote tone="warning">
                    <strong>Atenção</strong>
                    <ul className="mt-2 list-disc pl-4">
                      {result.interpretation.warnings.map((warning) => (
                        <li key={warning.message}>{warning.message}</li>
                      ))}
                    </ul>
                  </CalculatorNote>
                </>
              ) : null}
            </>
          ) : state === "calculating" ? (
            <CalculatorEmptyState title="Calculando…" density="compact" />
          ) : (
            <CalculatorEmptyState
              title={
                isRuntimeError
                  ? "Erro ao calcular"
                  : mode === "sofa"
                    ? "Nenhum sistema SOFA-1 avaliado"
                    : "qSOFA incompleto"
              }
              description={
                failureReason ??
                (mode === "sofa"
                  ? "Informe dados de pelo menos um sistema. O total e a interpretação clínica aparecem somente com 6 de 6 sistemas avaliados."
                  : errors["qsofa"])
              }
              action={
                isRuntimeError ? (
                  <CalculatorActionButton size="sm" onClick={retry}>
                    Tentar novamente
                  </CalculatorActionButton>
                ) : undefined
              }
              density="compact"
            />
          )}

          <CalculatorPanel title="Limitações" tone="danger" padding="compact">
            <details>
              <summary className="min-h-10 cursor-pointer py-1 text-sm font-medium">
                Ver limitações ({LIMITATIONS.length})
              </summary>
              <ul className={calculatorListClassName}>
                {LIMITATIONS.map((limitation) => (
                  <li key={limitation}>{limitation}</li>
                ))}
              </ul>
            </details>
          </CalculatorPanel>
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;
