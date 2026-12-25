import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  type ClinicalEvaluateOptions,
  type ClinicalEvaluation,
  type SimpleCalculatorResult,
} from "@pluma/medcalc-core/shared/clinical/index";

import {
  buildInitialState,
  groupFields,
  parseScoreScaleValue,
  readFormString,
  reviewSimpleForm,
  reviewSimpleFormInputs,
  usesChecklistDraft,
  type SimpleCalculatorField,
} from "@pluma/medcalc-presentation";

import CopyButton from "../ui/CopyButton";
import { CalculatorActionButton } from "./CalculatorActionButton";
import { CalculatorField } from "./CalculatorField";
import { focusCalculatorInput, useFocusAfterConfirmation } from "./calculatorFocus";
import { CalculatorFormStatus } from "./CalculatorFormStatus";
import { CalculatorGrid } from "./CalculatorGrid";
import { CalculatorMetricCard } from "./CalculatorMetricCard";
import { CalculatorNote } from "./CalculatorNote";
import { CalculatorNumberInput } from "./CalculatorNumberInput";
import { CalculatorPanel } from "./CalculatorPanel";
import { CalculatorResult } from "./CalculatorResult";
import { CalculatorResultNavigation } from "./CalculatorResultNavigation";
import { CalculatorScoreScale } from "./CalculatorScoreScale";
import { CalculatorStack } from "./CalculatorStack";
import type { FormInputResult } from "@pluma/medcalc-presentation";
import { type CalculatorReviewState, getFormStatusItems } from "./formStatus";
import {
  useCalculatorCaseState,
  useCancelPatientTransfer,
  useClearPatientTransferReceipt,
  usePatientTransfer,
} from "./patientTransferContext";
import { PatientTransferActions } from "./patientTransferUI";
import {
  changeSelectedFormField,
  getEmptySelectOptionLabel,
  shouldRenderEmptySelectOption,
  type SimpleFormState,
} from "@pluma/medcalc-presentation";
import { formatSimpleResultCopy, formatSimpleResultShortCopy } from "@pluma/medcalc-presentation";
import { calculatorSelectClassName } from "./styles";
import { CalculatorBooleanChoice } from "./CalculatorBooleanChoice";
import { useAsyncClinicalEvaluation } from "./useAsyncClinicalEvaluation";
import { useOptionalLeanScoreBands } from "./useLeanScoreBands";

type SimpleCalculatorAppProps<TInput> = CalculatorAppProps & {
  evaluateAsync: (
    input: TInput,
    options?: ClinicalEvaluateOptions,
  ) => Promise<ClinicalEvaluation<SimpleCalculatorResult>>;
  fields: SimpleCalculatorField[];
  formState?: { values: SimpleFormState; setValues: Dispatch<SetStateAction<SimpleFormState>> };
  parseInput: (form: SimpleFormState) => FormInputResult<TInput>;
  inputActions?: ReactNode;
  inputTitle?: string;
  inputSubtitle?: string;
  invalidReason?: string;
  yesNoPresentation?: "select" | "buttons";
  requiresDefaultConfirmation?: boolean;
};

const DEFAULT_INVALID_REASON = "Revise as entradas para calcular.";

export function SimpleCalculatorApp<TInput>({
  meta,
  parseInput,
  evaluateAsync,
  fields,
  formState,
  inputSubtitle,
  inputTitle = "Entradas",
  inputActions,
  yesNoPresentation = "buttons",
  requiresDefaultConfirmation: defaultConfirmation,
  invalidReason = DEFAULT_INVALID_REASON,
}: SimpleCalculatorAppProps<TInput>) {
  const requiresDefaultConfirmation = defaultConfirmation ?? fields.some(usesChecklistDraft);
  const cancelTransfer = useCancelPatientTransfer();
  const clearTransferReceipt = useClearPatientTransferReceipt();
  const caseState = useCalculatorCaseState();
  const [localForm, setLocalForm] = useState<SimpleFormState>(() => buildInitialState(fields));
  const form = formState?.values ?? localForm;
  const setForm = formState?.setValues ?? setLocalForm;
  usePatientTransfer(form, fields, (inputs) => setForm((previous) => ({ ...previous, ...inputs })));
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [confirmingClear, setConfirmingClear] = useState(false);
  const cancelClearRef = useRef<HTMLButtonElement>(null);
  const clearButtonRef = useRef<HTMLButtonElement>(null);
  const clearPromptRef = useRef<HTMLDivElement>(null);
  const returnClearFocus = useRef(false);
  const [hasConfirmedDefaults, setHasConfirmedDefaults] = useState(!requiresDefaultConfirmation);
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const candidate = useMemo(() => parseInput(form), [parseInput, form]);
  const { activeFieldNames } = candidate;
  const activeFields = useMemo(
    () =>
      activeFieldNames ? fields.filter((field) => activeFieldNames.includes(field.name)) : fields,
    [activeFieldNames, fields],
  );
  const { parsed, missingRequiredAnswers, firstDraftField, hasUnconfirmedDefaults, input } =
    reviewSimpleForm(activeFields, form, candidate, {
      requiresDefaultConfirmation,
      hasConfirmedDefaults,
    });

  const {
    evaluation,
    isLoading,
    isRuntimeError: isEvaluationRuntimeError,
    retry: retryEvaluation,
  } = useAsyncClinicalEvaluation(evaluateAsync, input);
  const focusAfterConfirmation = useFocusAfterConfirmation(input, evaluation !== null);

  const result = evaluation?.ok && parsed.status === "valid" ? evaluation.value : null;
  const failureReason = evaluation?.ok === false ? evaluation.reason : null;
  const evaluationErrors = evaluation?.ok === false ? evaluation.fieldErrors : undefined;
  const fieldErrors = evaluationErrors
    ? { ...parsed.fieldErrors, ...evaluationErrors }
    : parsed.fieldErrors;
  const hasBreakdownPoints = result?.breakdown?.some((item) => item.points !== undefined) ?? false;
  const resultInputs = result ? reviewSimpleFormInputs(activeFields, form) : [];
  const shortCopyText = result ? formatSimpleResultShortCopy(meta, result, resultInputs) : "";
  const copyText = result ? formatSimpleResultCopy(meta, result, resultInputs) : "";
  const scoreBands = useOptionalLeanScoreBands(meta.id);
  const scaleMin = scoreBands[0]?.min;
  const scaleMax = scoreBands.at(-1)?.max;
  const numericScoreValue = parseScoreScaleValue(result?.value) ?? result?.score ?? null;
  const statusItems = getFormStatusItems(
    activeFields,
    formId,
    parsed.issues ?? [],
    missingRequiredAnswers.map((field) => field.name),
    fieldErrors,
  );
  const reviewState: CalculatorReviewState = result
    ? "current"
    : evaluation?.ok === false || parsed.status === "invalid"
      ? "invalid"
      : isLoading
        ? "calculating"
        : hasUnconfirmedDefaults && parsed.input !== null
          ? "awaiting-confirmation"
          : "incomplete";
  const hasCustomInvalidReason = invalidReason !== DEFAULT_INVALID_REASON;
  const formStatusMessage =
    failureReason ??
    (reviewState === "incomplete" && hasCustomInvalidReason ? invalidReason : undefined);
  const resultId = `${formId}-result`;
  const firstDanger = evaluation?.ok
    ? evaluation.value.interpretation.warnings.findIndex((warning) => warning.level === "danger")
    : -1;
  const hasCriticalWarning = firstDanger !== -1;
  const dangerNoteId = `${formId}-danger`;
  const mobileResultTarget = hasCriticalWarning ? dangerNoteId : resultId;
  const hasMobileResultBar = activeFields.length >= 8 && (result !== null || hasCriticalWarning);

  useEffect(() => {
    if (!hasMobileResultBar) return undefined;
    document.documentElement.style.setProperty(
      "--medcalc-bottom-bar-offset",
      "calc(4rem + env(safe-area-inset-bottom, 0px))",
    );
    return () => {
      document.documentElement.style.removeProperty("--medcalc-bottom-bar-offset");
    };
  }, [hasMobileResultBar]);

  useEffect(() => {
    if (confirmingClear) {
      cancelClearRef.current?.focus();
      const prompt = clearPromptRef.current;
      if (!prompt) return undefined;
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        returnClearFocus.current = true;
        setConfirmingClear(false);
      };
      prompt.addEventListener("keydown", handleKeyDown);
      return () => prompt.removeEventListener("keydown", handleKeyDown);
    }
    if (returnClearFocus.current) {
      returnClearFocus.current = false;
      clearButtonRef.current?.focus();
    }
    return undefined;
  }, [confirmingClear]);

  const hasEntries =
    JSON.stringify(form) !==
      JSON.stringify(requiresDefaultConfirmation ? {} : buildInitialState(fields)) ||
    Object.values(touched).some(Boolean);
  const clearEntries = () => {
    setConfirmingClear(false);
    setForm(requiresDefaultConfirmation ? {} : buildInitialState(fields));
    setHasConfirmedDefaults(true);
    setTouched({});
    cancelTransfer?.();
    clearTransferReceipt?.();
    caseState?.clearEdited();
    focusCalculatorInput(formRef.current);
  };
  const updateField = (
    name: string,
    value: string | undefined,
    clearNames: readonly string[] = [],
  ) => {
    setConfirmingClear(false);
    setForm((previous) => changeSelectedFormField(previous, name, value, clearNames));
    if (clearNames.length && form[name] !== value) {
      setTouched((previous) => ({
        ...previous,
        ...Object.fromEntries(clearNames.map((fieldName) => [fieldName, false])),
      }));
    }
  };

  return (
    <form
      className={activeFields.length >= 8 ? "pb-14 lg:pb-0 print:pb-0" : undefined}
      ref={formRef}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(Object.fromEntries(activeFields.map((field) => [field.name, true])));
        if (hasUnconfirmedDefaults && parsed.input !== null) {
          focusAfterConfirmation(event.currentTarget, parsed.input);
          setHasConfirmedDefaults(true);
          return;
        }
        if (result) {
          formRef.current?.querySelector<HTMLElement>("[data-calculator-result]")?.focus();
        } else {
          const invalidIds = new Set(
            activeFields
              .filter((field) => fieldErrors[field.name])
              .map((field) => `${formId}-${field.name}`),
          );
          if (!focusCalculatorInput(formRef.current, invalidIds))
            focusCalculatorInput(formRef.current);
        }
      }}
    >
      <CalculatorGrid variant="aside-main-balanced">
        <CalculatorStack>
          <CalculatorPanel title={inputTitle} subtitle={inputSubtitle}>
            <CalculatorStack space="compact">
              {activeFields.length >= 5 ? (
                <>
                  <CalculatorFormStatus
                    state={reviewState}
                    items={statusItems}
                    message={formStatusMessage}
                  />
                  <CalculatorResultNavigation
                    state={reviewState}
                    resultId={resultId}
                    onReview={() => focusCalculatorInput(formRef.current)}
                  />
                </>
              ) : null}
              {groupFields(activeFields).flatMap(({ section, fields: groupedFields }) => {
                const sectionId = `${formId}-section-${groupedFields[0]?.name}`;
                const controls = groupedFields.map((field) => {
                  const id = `${formId}-${field.name}`;
                  const raw = form[field.name];
                  const error = touched[field.name] ? fieldErrors[field.name] : undefined;
                  const onBlur = () =>
                    setTouched((previous) => ({ ...previous, [field.name]: true }));
                  let control;
                  if (
                    field.kind === "checkbox" ||
                    (field.kind === "yes-no" &&
                      (yesNoPresentation === "buttons" || !usesChecklistDraft(field)))
                  ) {
                    const value =
                      field.kind === "checkbox"
                        ? typeof raw === "boolean"
                          ? raw
                          : null
                        : raw === "yes"
                          ? true
                          : raw === "no"
                            ? false
                            : null;
                    control = (
                      <CalculatorBooleanChoice
                        id={id}
                        name={field.name}
                        value={value}
                        label={field.label}
                        description={field.helper}
                        error={error}
                        onBlur={onBlur}
                        onChange={(next) => {
                          if (field.kind === "checkbox") {
                            setForm((previous) => ({
                              ...previous,
                              [field.name]: next ?? undefined,
                            }));
                          } else
                            updateField(
                              field.name,
                              next === null ? undefined : next ? "yes" : "no",
                              field.clearFieldsOnChange,
                            );
                        }}
                      />
                    );
                  } else if (field.kind === "select" || field.kind === "yes-no") {
                    const options =
                      field.kind === "yes-no"
                        ? [
                            { value: "yes", label: "Sim" },
                            { value: "no", label: "Não" },
                          ]
                        : field.options;
                    control = (
                      <CalculatorField
                        label={field.label}
                        helper={field.helper}
                        error={error}
                        inputId={id}
                        renderControl={(attributes) => (
                          <select
                            {...attributes}
                            name={field.name}
                            onBlur={onBlur}
                            value={readFormString(form, field.name)}
                            onChange={(event) =>
                              updateField(field.name, event.target.value, field.clearFieldsOnChange)
                            }
                            className={calculatorSelectClassName}
                          >
                            {shouldRenderEmptySelectOption(field) ? (
                              <option value="">{getEmptySelectOptionLabel(field)}</option>
                            ) : null}
                            {options.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        )}
                      />
                    );
                  } else if (field.kind === "number" || field.kind === "integer") {
                    control = (
                      <CalculatorField
                        label={field.label}
                        helper={field.helper}
                        error={error}
                        inputId={id}
                        renderControl={(attributes) => (
                          <CalculatorNumberInput
                            {...attributes}
                            name={field.name}
                            allowNegative={
                              field.allowNegative || (field.min !== undefined && field.min < 0)
                            }
                            onBlur={onBlur}
                            inputMode={field.kind === "integer" ? "numeric" : "decimal"}
                            min={field.min}
                            max={field.max}
                            placeholder={field.placeholder}
                            step={field.step ?? (field.kind === "integer" ? 1 : undefined)}
                            unit={
                              field.unitBy
                                ? field.unitBy.values[readFormString(form, field.unitBy.field)]
                                : field.unit
                            }
                            value={readFormString(form, field.name)}
                            onChange={(value) =>
                              updateField(field.name, value, field.clearFieldsOnChange)
                            }
                          />
                        )}
                      />
                    );
                  } else {
                    control = (
                      <CalculatorField
                        label={field.label}
                        helper={field.helper}
                        error={error}
                        inputId={id}
                        renderControl={(attributes) => (
                          <input
                            {...attributes}
                            name={field.name}
                            onBlur={onBlur}
                            aria-label={field.label}
                            type={field.kind}
                            min={field.min}
                            max={field.max}
                            placeholder={field.placeholder}
                            value={readFormString(form, field.name)}
                            onChange={(event) =>
                              setForm((previous) => ({
                                ...previous,
                                [field.name]: event.target.value,
                              }))
                            }
                            className={calculatorSelectClassName}
                          />
                        )}
                      />
                    );
                  }
                  return (
                    <Fragment key={field.name}>
                      {hasUnconfirmedDefaults && field === firstDraftField ? (
                        <CalculatorNote tone="info">
                          As respostas pré-selecionadas são um rascunho. Revise os critérios e
                          confirme para ver o resultado.
                        </CalculatorNote>
                      ) : null}
                      {control}
                    </Fragment>
                  );
                });
                return section ? (
                  <section
                    key={sectionId}
                    aria-labelledby={sectionId}
                    className="space-y-3 border-t border-clinical-border pt-3"
                  >
                    <h3 id={sectionId} className="text-sm font-bold text-clinical-text">
                      {section}
                    </h3>
                    {controls}
                  </section>
                ) : (
                  controls
                );
              })}
              {inputActions}
              {!hasUnconfirmedDefaults ? (
                <PatientTransferActions form={form} fields={activeFields} source={meta.name} />
              ) : null}
              {parsed.formErrors?.length ? (
                <CalculatorNote tone={parsed.status === "invalid" ? "danger" : "neutral"}>
                  <output className="block" aria-label="Erros do formulário" aria-atomic="true">
                    {parsed.formErrors.map((message) => (
                      <span className="block" key={message}>
                        {message}
                      </span>
                    ))}
                  </output>
                </CalculatorNote>
              ) : null}

              {confirmingClear ? (
                <div
                  ref={clearPromptRef}
                  className="grid gap-2 print:hidden"
                  role="alertdialog"
                  aria-label="Limpar entradas"
                >
                  <p className="text-sm text-clinical-text">
                    Limpar todas as entradas? Os valores preenchidos serão perdidos.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <CalculatorActionButton
                      ref={cancelClearRef}
                      className="flex-1"
                      onClick={() => {
                        returnClearFocus.current = true;
                        setConfirmingClear(false);
                      }}
                    >
                      Cancelar
                    </CalculatorActionButton>
                    <CalculatorActionButton
                      className="flex-1"
                      variant="danger"
                      onClick={clearEntries}
                    >
                      Limpar entradas
                    </CalculatorActionButton>
                  </div>
                </div>
              ) : (
                <CalculatorActionButton
                  ref={clearButtonRef}
                  fullWidth
                  className="print:hidden"
                  onClick={() => {
                    // Inline confirmation state of the button itself, never a
                    // modal; an untouched form clears without asking.
                    if (hasEntries) setConfirmingClear(true);
                    else clearEntries();
                  }}
                >
                  Limpar entradas
                </CalculatorActionButton>
              )}
              <CalculatorActionButton
                type="submit"
                fullWidth
                variant="primary"
                tone="sage"
                className={
                  result && !hasUnconfirmedDefaults ? "print:hidden lg:hidden" : "print:hidden"
                }
              >
                {hasUnconfirmedDefaults
                  ? "Confirmar respostas"
                  : result
                    ? "Conferir resultado"
                    : "Conferir entradas"}
              </CalculatorActionButton>
            </CalculatorStack>
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack className="lg:sticky lg:top-4 print:static">
          {result || isLoading ? (
            <CalculatorResult
              id={resultId}
              aria-busy={isLoading || undefined}
              status={result ? "current" : "incomplete"}
              title={result?.title}
              value={result?.value}
              unit={result?.unit}
              inputs={resultInputs}
              actions={
                result ? (
                  <div className="flex flex-wrap gap-2 print:hidden">
                    <CopyButton
                      label="Copiar resultado resumido"
                      text={shortCopyText}
                      feedbackKey={shortCopyText}
                    />
                    <CopyButton
                      label="Copiar resultado com entradas"
                      text={copyText}
                      feedbackKey={copyText}
                    />
                  </div>
                ) : null
              }
              tone={result?.tone ?? "neutral"}
              summary={result?.interpretation.summary}
              updateStatus={isLoading ? "Calculando no núcleo clínico local…" : undefined}
              warnings={
                result?.interpretation.warnings.length ? (
                  <div className="mt-3 space-y-2">
                    {result.interpretation.warnings.map((warning, index) => (
                      <CalculatorNote
                        key={warning.message}
                        id={index === firstDanger ? dangerNoteId : undefined}
                        tabIndex={index === firstDanger ? -1 : undefined}
                        showSeverity
                        role={warning.level === "danger" ? "alert" : undefined}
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
                ) : null
              }
              recommendations={result?.interpretation.recommendations ?? []}
            >
              {scoreBands.length >= 2 &&
              scaleMin !== undefined &&
              scaleMax != null &&
              numericScoreValue !== null ? (
                <CalculatorScoreScale
                  ariaLabel={`Escala visual de ${result?.title ?? meta.name}`}
                  value={numericScoreValue}
                  min={scaleMin}
                  max={scaleMax}
                  bands={scoreBands}
                  unit={result?.unit}
                  className="mb-3"
                />
              ) : null}
              {result?.metrics?.length ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {result.metrics.map((metric) => (
                    <CalculatorMetricCard
                      key={`${metric.label}-${metric.value}`}
                      label={metric.label}
                      value={`${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`}
                    />
                  ))}
                </div>
              ) : null}
              {result?.breakdown?.length ? (
                <div className="mt-3 overflow-hidden rounded-md border border-clinical-border">
                  <table className="w-full text-left text-xs">
                    <tbody className="divide-y divide-clinical-border">
                      {result.breakdown.map((item) => (
                        <tr key={item.label}>
                          <th className="px-3 py-2 font-semibold text-clinical-text [overflow-wrap:break-word]">
                            {item.label}
                          </th>
                          <td className="px-3 py-2 text-clinical-muted">
                            {item.value}
                            {item.unit ? ` ${item.unit}` : ""}
                          </td>
                          {hasBreakdownPoints ? (
                            <td className="w-12 whitespace-nowrap px-3 py-2 text-right font-bold tabular-nums text-clinical-text">
                              {item.points ?? ""}
                            </td>
                          ) : null}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </CalculatorResult>
          ) : evaluation?.ok === false ? (
            <CalculatorNote
              aria-atomic="true"
              aria-label={isEvaluationRuntimeError ? "Erro ao calcular" : "Entradas inválidas"}
              aria-live="assertive"
              role="alert"
              tone="danger"
            >
              {isEvaluationRuntimeError ? (
                <CalculatorStack space="compact">
                  <span>{failureReason}</span>
                  <CalculatorActionButton size="sm" onClick={retryEvaluation}>
                    Tentar novamente
                  </CalculatorActionButton>
                </CalculatorStack>
              ) : (
                failureReason
              )}
            </CalculatorNote>
          ) : activeFields.length >= 5 ? null : (
            <CalculatorNote tone="neutral">
              <output
                aria-label={
                  parsed.status === "invalid"
                    ? "Entradas inválidas"
                    : hasUnconfirmedDefaults && parsed.input !== null
                      ? "Aguardando confirmação"
                      : "Dados incompletos"
                }
              >
                {hasUnconfirmedDefaults
                  ? "Revise e confirme as respostas para ver o resultado."
                  : parsed.status === "invalid"
                    ? "Revise os valores informados. O resultado só aparece com entradas válidas."
                    : invalidReason}
              </output>
            </CalculatorNote>
          )}
        </CalculatorStack>
      </CalculatorGrid>
      {hasMobileResultBar ? (
        <div className="fixed inset-x-0 bottom-0 z-20 flex items-center justify-between gap-2 border-t border-clinical-border bg-clinical-surface px-3 py-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] lg:hidden print:hidden">
          <p className="text-sm font-semibold text-clinical-text">
            {hasCriticalWarning ? "Alerta crítico" : "Resultado disponível"}
          </p>
          <CalculatorActionButton
            tone={hasCriticalWarning ? "danger" : "sage"}
            variant="primary"
            aria-controls={mobileResultTarget}
            onClick={() => document.getElementById(mobileResultTarget)?.focus()}
          >
            {hasCriticalWarning ? "Ver alerta" : "Ver resultado"}
          </CalculatorActionButton>
        </div>
      ) : null}
    </form>
  );
}
