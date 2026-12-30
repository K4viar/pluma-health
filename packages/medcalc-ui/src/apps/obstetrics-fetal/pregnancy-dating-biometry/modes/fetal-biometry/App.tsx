import * as React from "react";
import { useMemo, useState } from "react";
import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  Activity,
  Baby,
  Brain,
  ChevronDown,
  ChevronUp,
  Heart,
  RotateCcw,
  Ruler,
} from "lucide-react";
import type { ClinicalEvaluateOptions } from "@pluma/medcalc-core/shared/clinical/index";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  useFormFieldErrors,
  useAsyncClinicalEvaluation,
  useCalculatorCaseState,
  useLeanDescriptor,
  CalculatorEmptyState,
  CalculatorField,
  CalculatorGrid,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorNumberInput,
  CalculatorPanel,
  CalculatorStack,
  calculatorErrorClassName,
  calculatorInsetClassName,
  calculatorToneStyles,
  CalculatorOptionButton,
  cx,
  CalculatorInputReview,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  CalculatorLoadingPanel,
} from "../../../../../shared/components/calculator/index";

import {
  CATEGORY_NAMES,
  CATEGORY_ORDER,
  FETAL_PFE_COPY_LIMITATION,
  loadFetalMeasurementDisplays,
  type MeasurementDisplay,
} from "./content";
import { evaluateFetalBiometry } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/calculate";
import { parseFetalBiometryForm, INITIAL_FETAL_BIOMETRY_FORM } from "./form";
import {
  MEASUREMENT_STATUS,
  formatPercentile,
  formatZ,
  formatMeasurementValue,
} from "@pluma/medcalc-presentation/instruments/fetal-biometry";
import { useFocusAfterConfirmation } from "../../../../../shared/components/calculator/calculatorFocus";
import { calculatorInteractiveFocusClassName } from "../../../../../shared/components/calculator/styles";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { getFetalBiometryReviewItems, fetalMeasurementCopyValue } from "./presentation";

const EMPTY_MEASUREMENTS: MeasurementDisplay[] = [];

async function loadFetalCatalog(
  calculatorId: "fetal-biometry",
  options?: ClinicalEvaluateOptions,
): Promise<MeasurementDisplay[]> {
  const result = await loadFetalMeasurementDisplays(calculatorId, options);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

const App: React.FC<CalculatorAppProps> = ({ meta: _meta }) => {
  const caseState = useCalculatorCaseState();
  const gaWeeksInputId = "fetal-biometry-ga-weeks";
  const gaDaysInputId = "fetal-biometry-ga-days";

  const [gaWeeks, setGaWeeks] = useState<string>(INITIAL_FETAL_BIOMETRY_FORM.gaWeeks);
  const [gaDays, setGaDays] = useState<string>(INITIAL_FETAL_BIOMETRY_FORM.gaDays);
  const [values, setValues] = useState<Record<string, string>>({});
  const [activeMeasureId, setActiveMeasureId] = useState("bpd");
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    new Set(CATEGORY_ORDER),
  );

  const catalog = useLeanDescriptor(loadFetalCatalog, "fetal-biometry");
  const measurements = catalog.data ?? EMPTY_MEASUREMENTS;

  const parsed = useMemo(
    () => parseFetalBiometryForm({ gaWeeks, gaDays, measurements: values }),
    [gaWeeks, gaDays, values],
  );
  const { fieldProps, resetTouchedFields, showAllFieldErrors } = useFormFieldErrors(
    parsed.fieldErrors,
  );

  const gaNum = useMemo(() => {
    const clinicalInput = parsed.input;
    if (!clinicalInput) return null;

    return {
      weeks: clinicalInput.gaWeeks,
      days: clinicalInput.gaDays,
      total: clinicalInput.gaWeeks + clinicalInput.gaDays / 7,
    };
  }, [parsed.input]);

  const request = useMemo(
    () =>
      parsed.input ??
      (Object.values(values).some((value) => value.trim()) ? { measurements: values } : null),
    [parsed.input, values],
  );
  const {
    evaluation,
    isLoading,
    isRuntimeError: isEvaluationRuntimeError,
    retry: retryEvaluation,
  } = useAsyncClinicalEvaluation(evaluateFetalBiometry, request);
  const focusAfterConfirmation = useFocusAfterConfirmation(request, evaluation?.ok === true);
  const result = evaluation?.ok ? evaluation.value : null;
  const evaluationError = evaluation?.ok === false && parsed.input ? evaluation.reason : null;
  const fieldErrors =
    evaluation?.ok === false
      ? { ...parsed.fieldErrors, ...evaluation.fieldErrors }
      : parsed.fieldErrors;
  const resultsById = useMemo(
    () => Object.fromEntries((result?.results ?? []).map((item) => [item.id, item])),
    [result],
  );

  const activeMeasure = measurements.find((m) => m.id === activeMeasureId);
  const activeResult = activeMeasure ? (resultsById[activeMeasure.id] ?? null) : null;

  const setValue = (id: string, value: string) => {
    setValues((prev) => ({ ...prev, [id]: value }));
  };

  const toggleCategory = (cat: string) => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const reset = () => {
    setGaWeeks(INITIAL_FETAL_BIOMETRY_FORM.gaWeeks);
    setGaDays(INITIAL_FETAL_BIOMETRY_FORM.gaDays);
    setValues(INITIAL_FETAL_BIOMETRY_FORM.measurements);
    setActiveMeasureId("bpd");
    resetTouchedFields();
    caseState?.clearEdited();
    document.getElementById(gaWeeksInputId)?.focus();
  };

  const reviewItems = getFetalBiometryReviewItems(
    gaWeeks,
    gaDays,
    fieldErrors,
    measurements,
    (category, id) => {
      setExpandedCategories((previous) => new Set([...previous, category]));
      requestAnimationFrame(() =>
        document.getElementById(`fetal-biometry-measurement-${id}`)?.focus(),
      );
    },
  );
  const hasResults = result !== null && result.results.length > 0;
  const safeResult = hasResults && reviewItems.length === 0;
  const copyText =
    safeResult && result && gaNum
      ? formatClinicalResultCopy({
          name: "Biometria fetal",
          version: _meta.version,
          results: [
            ...result.results.map((item) => ({
              label: item.label,
              value: fetalMeasurementCopyValue(
                item,
                MEASUREMENT_STATUS[item.assessment.status].label,
                formatPercentile(item.percentile),
                formatZ(item.zScore),
                measurements.find((measurement) => measurement.id === item.id),
              ),
            })),
            {
              label: "Escopo",
              value:
                "Não calcula PFE a partir das medidas, não avalia crescimento com um único exame e não deve redatar uma DPP já estabelecida.",
            },
            { label: "Curva de PFE", value: FETAL_PFE_COPY_LIMITATION },
          ],
          inputs: [
            { label: "Idade gestacional", value: `${gaNum.weeks}s ${gaNum.days}d` },
            ...result.results.map((item) => ({
              label: item.label,
              value: String(item.value),
              unit: item.unit,
            })),
          ],
          interpretation: result.interpretation,
          references: _meta.references,
        })
      : "";

  const activeStatus = activeResult ? MEASUREMENT_STATUS[activeResult.assessment.status] : null;
  const activeTone = activeStatus?.tone ?? "neutral";
  const statusBadge = activeStatus?.label ?? null;
  const validate = () => {
    showAllFieldErrors();
    if (request && evaluation === null) {
      focusAfterConfirmation(
        document.activeElement?.closest<HTMLElement>("[data-calculator-instance]") ?? null,
        request,
      );
    }
  };

  return (
    <CalculatorCanvas onValidate={validate}>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorFormStatus
            state={
              safeResult
                ? "current"
                : isLoading
                  ? "calculating"
                  : reviewItems.some((item) => item.kind === "invalid")
                    ? "invalid"
                    : "incomplete"
            }
            items={reviewItems}
            message={
              !safeResult && reviewItems.length === 0
                ? catalog.status === "failed"
                  ? 'Não foi possível carregar as medidas de biometria fetal. Use "Tentar novamente" no painel Medidas.'
                  : catalog.status === "loading"
                    ? "Carregando as medidas de biometria fetal…"
                    : "Informe ao menos uma medida válida para ver o resultado."
                : undefined
            }
          />
          <CalculatorResultNavigation
            state={hasResults ? "current" : "incomplete"}
            resultId="fetal-biometry-result"
          />
          <CalculatorPanel
            title="Idade Gestacional"
            subtitle="Controle a semana de referência antes de lançar as medidas."
          >
            <div className="flex gap-1">
              <CalculatorField
                label="Semanas"
                htmlFor={gaWeeksInputId}
                {...fieldProps("gaWeeks")}
                className="flex-1"
              >
                <CalculatorNumberInput
                  id={gaWeeksInputId}
                  min="10"
                  max="42"
                  step="1"
                  inputMode="numeric"
                  value={gaWeeks}
                  onChange={setGaWeeks}
                />
              </CalculatorField>

              <CalculatorField
                label="Dias (0-6)"
                htmlFor={gaDaysInputId}
                {...fieldProps("gaDays")}
                className="flex-1"
              >
                <CalculatorNumberInput
                  id={gaDaysInputId}
                  min="0"
                  max="6"
                  step="1"
                  inputMode="numeric"
                  value={gaDays}
                  onChange={setGaDays}
                />
              </CalculatorField>

              <CalculatorActionButton
                size="sm"
                onClick={reset}
                icon={calculatorActionButtonIcon}
                className="self-end"
              >
                Limpar tudo
              </CalculatorActionButton>
            </div>
            <p className="mt-2 text-[11px] text-clinical-muted">
              {gaNum
                ? `IG: ${gaNum.weeks} sem ${gaNum.days} dias (${gaNum.total.toFixed(1)} sem)`
                : "Preencha IG válida: 10-42 semanas e 0-6 dias."}
            </p>
          </CalculatorPanel>

          <CalculatorPanel
            title="Medidas"
            subtitle="A medida em foco ganha um painel detalhado após as entradas."
          >
            {catalog.status === "failed" ? (
              <CalculatorNote tone="warning">
                <CalculatorStack space="compact">
                  <span role="alert">Não foi possível carregar as medidas de biometria fetal.</span>
                  <CalculatorActionButton onClick={catalog.retry}>
                    Tentar novamente
                  </CalculatorActionButton>
                </CalculatorStack>
              </CalculatorNote>
            ) : null}
            {catalog.status === "loading" ? (
              <CalculatorLoadingPanel label="Carregando as medidas de biometria fetal" />
            ) : null}
            {catalog.status === "ready" &&
              CATEGORY_ORDER.map((cat) => {
                const isExpanded = expandedCategories.has(cat);
                const categoryContentId = `fetal-biometry-category-${cat}`;
                return (
                  <div key={cat} className="mb-2 last:mb-0">
                    <CalculatorActionButton
                      variant="neutral"
                      size="sm"
                      fullWidth
                      contentAlign="between"
                      onClick={() => toggleCategory(cat)}
                      aria-expanded={isExpanded}
                      aria-controls={categoryContentId}
                      trailingIcon={
                        isExpanded ? (
                          <ChevronUp className="h-4 w-4 text-clinical-muted" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-clinical-muted" />
                        )
                      }
                    >
                      <div className="flex items-center gap-2 text-xs font-bold text-clinical-text">
                        {categoryIcon(cat)}
                        {CATEGORY_NAMES[cat]}
                      </div>
                    </CalculatorActionButton>

                    {isExpanded ? (
                      <div id={categoryContentId} className="mt-1 space-y-1">
                        {measurements
                          .filter((measure) => measure.category === cat)
                          .map((m) => {
                            const res = resultsById[m.id] ?? null;
                            const isActive = activeMeasureId === m.id;
                            const rawValue = values[m.id] ?? "";
                            const isInvalid = Boolean(fieldErrors[m.id]);
                            const errorId = `fetal-biometry-${m.id}-error`;
                            return (
                              <div
                                key={m.id}
                                className={cx(
                                  "grid grid-cols-1 items-center gap-1 rounded-lg border p-2 transition-colors",
                                  isActive
                                    ? calculatorToneStyles.sage.selected
                                    : "border-(--clinical-border) bg-(--clinical-surface)",
                                )}
                              >
                                <CalculatorOptionButton
                                  selected={isActive}
                                  tone="sage"
                                  onClick={() => setActiveMeasureId(m.id)}
                                  title={m.namePt}
                                  description={
                                    m.unit === "g"
                                      ? "Use g ou acrescente kg ao valor."
                                      : "Unidade aceita: mm."
                                  }
                                />
                                <div>
                                  <div className="flex items-center gap-2">
                                    <CalculatorNumberInput
                                      id={`fetal-biometry-measurement-${m.id}`}
                                      size="compact"
                                      containerClassName="flex-1"
                                      inputMode="decimal"
                                      value={rawValue}
                                      onChange={(value) => setValue(m.id, value)}
                                      onFocus={() => setActiveMeasureId(m.id)}
                                      aria-label={`${m.namePt} em ${m.unit}`}
                                      aria-invalid={isInvalid}
                                      aria-describedby={isInvalid ? errorId : undefined}
                                      unit={m.unit}
                                      unitInLabel
                                    />
                                    <div
                                      className="w-12 shrink-0 text-right leading-tight"
                                      aria-live="polite"
                                    >
                                      {res ? (
                                        <>
                                          <div className="text-[9px] font-bold text-clinical-text">
                                            P{formatPercentile(res.percentile)}
                                          </div>
                                          <div className="text-[8px] text-clinical-muted">
                                            Z {formatZ(res.zScore)}
                                          </div>
                                        </>
                                      ) : (
                                        <div className="text-xs text-clinical-muted">—</div>
                                      )}
                                    </div>
                                  </div>
                                  {isInvalid ? (
                                    <p id={errorId} className={calculatorErrorClassName}>
                                      {m.unit === "g"
                                        ? "Use gramas sem milhar (1000) ou kg explícitos (1,0 kg)."
                                        : "Use um número decimal positivo em mm (ex.: 12,5)."}
                                    </p>
                                  ) : null}
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack>
          <div
            id="fetal-biometry-result"
            tabIndex={-1}
            aria-live="polite"
            aria-atomic="false"
            aria-busy={isLoading}
          >
            {result && gaNum && hasResults ? (
              <CalculatorPanel
                title="Resultados das medidas"
                data-calculator-result="current"
                className={calculatorInteractiveFocusClassName}
                tabIndex={-1}
                actions={
                  copyText ? (
                    <CopyButton
                      text={copyText}
                      feedbackKey={copyText}
                      label="Copiar biometria fetal"
                    />
                  ) : undefined
                }
              >
                <CalculatorInputReview
                  items={[
                    { label: "Idade gestacional", value: `${gaNum.weeks}s ${gaNum.days}d` },
                    ...result.results.map((item) => ({
                      label: item.label,
                      value: `${formatValue(item.value, item.unit)} · P${formatPercentile(item.percentile)}`,
                    })),
                  ]}
                />
              </CalculatorPanel>
            ) : null}
            {activeMeasure && activeResult ? (
              <CalculatorPanel
                title={activeMeasure.namePt}
                tabIndex={-1}
                aria-label={`Resultado: ${activeMeasure.namePt}`}
                className={calculatorInteractiveFocusClassName}
                subtitle={CATEGORY_NAMES[activeMeasure.category]}
                tone={activeTone}
                badge={statusBadge ?? undefined}
              >
                <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                  <CalculatorMetricCard
                    label="Percentil"
                    value={formatPercentile(activeResult.percentile)}
                    helper={
                      activeResult.percentile < 1
                        ? "abaixo do 1º"
                        : activeResult.percentile > 99
                          ? "acima do 99º"
                          : `P${formatPercentile(activeResult.percentile)}`
                    }
                    tone={activeTone}
                  />
                  <CalculatorMetricCard
                    label="Z-Score"
                    value={formatZ(activeResult.zScore)}
                    helper={
                      activeResult.assessment.zBand !== "within"
                        ? "Fora de ±2 DP"
                        : "Entre ±2 DP da referência"
                    }
                    tone={activeTone}
                  />
                  <CalculatorMetricCard
                    label="Medido"
                    value={formatValue(activeResult.value, activeMeasure.unit)}
                    helper="Valor digitado"
                    tone="sage"
                  />
                </div>

                <div className={cx("mt-4", calculatorInsetClassName)}>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-clinical-muted">
                      Valor previsto para IG
                    </span>
                    <span className="text-lg font-bold text-clinical-text">
                      {formatValue(activeResult.mean, activeMeasure.unit)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-xs text-clinical-muted">
                      Dispersão de referência (1 DP)
                    </span>
                    <span className="text-sm font-medium text-clinical-text">
                      {activeResult.sdScale === "natural-log"
                        ? `${activeResult.sd.toFixed(2)} em ln(PFE), equivalente a cerca de 12,7%`
                        : `± ${activeResult.sd.toFixed(1)} ${activeMeasure.unit}`}
                    </span>
                  </div>
                </div>

                <div className="mt-4">
                  <figure
                    aria-label={`Posição na curva: percentil ${formatPercentile(activeResult.percentile)}`}
                    className="relative mb-2 h-4 rounded-full border border-(--clinical-border) bg-clinical-bg"
                  >
                    <div
                      className="absolute -top-0.5 h-4 w-4 rounded-full border-2 border-(--clinical-surface) bg-clinical-text shadow-md"
                      style={{
                        left: `${Math.min(98, Math.max(2, activeResult.percentile))}%`,
                        transform: "translateX(-50%)",
                      }}
                    />
                  </figure>
                  <div className="flex justify-between text-xs text-clinical-muted">
                    <span>P1</span>
                    <span>P50</span>
                    <span>P99</span>
                  </div>
                </div>
              </CalculatorPanel>
            ) : hasResults ? null : (
              <CalculatorPanel
                title="Painel focal"
                subtitle="Digite um valor em qualquer medida para abrir o detalhamento."
              >
                <CalculatorEmptyState
                  icon={calculatorEmptyStateIcon}
                  title={isLoading ? "Calculando…" : "Digite um valor em qualquer medida"}
                  description="O card detalhado aparece no campo em foco"
                />
              </CalculatorPanel>
            )}
          </div>

          {result ? (
            <CalculatorNote
              title="Interpretação clínica"
              tone={result.interpretation.severity === "moderate" ? "warning" : "info"}
            >
              <ul className="list-inside list-disc space-y-1">
                {result.interpretation.warnings.map((warning) => (
                  <li key={warning.message}>{warning.message}</li>
                ))}
                {result.interpretation.recommendations.map((recommendation) => (
                  <li key={recommendation}>{recommendation}</li>
                ))}
              </ul>
            </CalculatorNote>
          ) : null}

          {activeMeasure && activeResult ? (
            <CalculatorNote tone={activeResult.isExtrapolated ? "warning" : "info"}>
              <strong>Faixa validada:</strong> {activeMeasure.minGa}-{activeMeasure.maxGa} semanas
              {activeResult.isExtrapolated ? " (fora da faixa)" : ""}
            </CalculatorNote>
          ) : null}

          {evaluationError ? (
            <CalculatorNote role="alert" tone="warning">
              <CalculatorStack space="compact">
                <span>{evaluationError}</span>
                {isEvaluationRuntimeError ? (
                  <CalculatorActionButton onClick={retryEvaluation}>
                    Tentar novamente
                  </CalculatorActionButton>
                ) : null}
              </CalculatorStack>
            </CalculatorNote>
          ) : null}

          <CalculatorNote tone="warning">
            <strong>Escopo:</strong> compara DBP, CC, CA, fêmur e PFE já informado com curvas
            Hadlock. Não calcula PFE a partir das medidas, não avalia crescimento com um único exame
            e não deve redatar uma DPP já estabelecida.
          </CalculatorNote>

          <CalculatorNote title="Curva de PFE Hadlock 1991" tone="warning">
            {FETAL_PFE_COPY_LIMITATION}
          </CalculatorNote>
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;

const calculatorActionButtonIcon = <RotateCcw className="h-4 w-4" />;
const calculatorEmptyStateIcon = <Brain className="h-7 w-7" />;

const categoryIcon = (cat: string) => {
  switch (cat) {
    case "cabeca":
      return <Brain className="h-4 w-4" />;
    case "abdomen":
      return <Baby className="h-4 w-4" />;
    case "extremidades":
      return <Ruler className="h-4 w-4" />;
    case "doppler":
      return <Heart className="h-4 w-4" />;
    default:
      return <Activity className="h-4 w-4" />;
  }
};
const formatValue = (value: number, unit: "mm" | "g") =>
  `${formatMeasurementValue(value, unit)} ${unit}`;
