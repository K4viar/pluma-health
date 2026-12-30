import * as React from "react";
import type { CalculatorAppProps } from "../../../registry/contracts";
import { Info, RefreshCw } from "lucide-react";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorDateInput,
  CalculatorField,
  CalculatorGrid,
  CalculatorNote,
  CalculatorNumberInput,
  CalculatorPanel,
  CalculatorResult,
  CalculatorSegmentedControl,
  CalculatorStack,
  CalculatorOptionButton,
  useFormFieldErrors,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useCalculatorCaseState,
  CalculatorChartSkeleton,
} from "../../../shared/components/calculator/index";

import { CHART_TYPES, POPULATIONS } from "./content";
import { getGrowthStatusTone } from "./components/growthStatusStyles";
import { useGrowthCalculator } from "./hooks/useGrowthCalculator";
import CopyButton from "../../../shared/components/ui/CopyButton";
import { formatBmiResultCopy, getBmiResultInputs } from "./resultCopy";

const GrowthChart = React.lazy(() => import("./components/GrowthChart"));

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const caseState = useCalculatorCaseState();
  const calc = useGrowthCalculator();
  const { fieldProps, resetTouchedFields, showAllFieldErrors } = useFormFieldErrors({
    weight: calc.weightError,
    height: calc.heightError,
    headCirc: calc.headCircError,
  });
  const result = calc.result;
  const hasGrowthReference = result?.growth?.isValid === true;
  const resultType = result?.isPediatric ? result.chartType : "bmi";
  const resultMeasurement = CHART_TYPES.find((measurement) => measurement.id === resultType);
  const resultValue = result?.isPediatric ? result.measurementValue : result?.bmi;
  const resultInputs = result ? getBmiResultInputs(result, calc) : [];
  const copyText = result ? formatBmiResultCopy(meta, result, resultInputs) : null;
  const canUseResult = Boolean(result?.classification && (!result.growth || hasGrowthReference));

  const reviewState = canUseResult
    ? "current"
    : calc.isEvaluating
      ? "calculating"
      : calc.evaluationReason ||
          calc.ageError ||
          calc.measurementDateError ||
          calc.isInvalidWeight ||
          calc.isInvalidHeight ||
          calc.isInvalidHeadCirc
        ? "invalid"
        : "incomplete";

  return (
    <CalculatorCanvas onValidate={showAllFieldErrors}>
      <CalculatorGrid variant="aside-main-balanced">
        <section>
          <CalculatorStack space="comfortable">
            <CalculatorFormStatus
              state={reviewState}
              items={[
                ...(!calc.patientMode
                  ? [{ controlId: "growth-mode", label: "Faixa etária", kind: "missing" as const }]
                  : []),
                ...(calc.patientMode === "pediatric" && (!calc.birthDate || calc.ageError)
                  ? [
                      {
                        controlId: "growth-birth-date",
                        label: "Data de Nascimento",
                        kind: calc.birthDate ? ("invalid" as const) : ("missing" as const),
                      },
                    ]
                  : []),
                ...(calc.patientMode === "pediatric" && calc.measurementDateError
                  ? [
                      {
                        controlId: "growth-measurement-date",
                        label: "Data da medida",
                        kind: calc.measurementDate ? ("invalid" as const) : ("missing" as const),
                      },
                    ]
                  : []),
                ...(!calc.sex
                  ? [{ controlId: "growth-sex", label: "Sexo", kind: "missing" as const }]
                  : []),
                ...(calc.isInvalidWeight ||
                (!calc.weight &&
                  (!calc.isPediatric || calc.chartType === "bmi" || calc.chartType === "weight"))
                  ? [
                      {
                        controlId: "growth-weight",
                        label: "Peso",
                        kind: calc.isInvalidWeight ? ("invalid" as const) : ("missing" as const),
                      },
                    ]
                  : []),
                ...(calc.isInvalidHeight ||
                (!calc.height &&
                  (!calc.isPediatric || ["bmi", "height", "length"].includes(calc.chartType)))
                  ? [
                      {
                        controlId: "growth-height",
                        label: "Altura/Comprimento",
                        kind: calc.isInvalidHeight ? ("invalid" as const) : ("missing" as const),
                      },
                    ]
                  : []),
                ...(calc.isInvalidHeadCirc ||
                (!calc.pcDisabled && calc.chartType === "headCircumference" && !calc.headCirc)
                  ? [
                      {
                        controlId: "growth-head-circ",
                        label: "Perímetro Cefálico",
                        kind: calc.isInvalidHeadCirc ? ("invalid" as const) : ("missing" as const),
                      },
                    ]
                  : []),
              ]}
              {...(reviewState === "current" || reviewState === "calculating"
                ? {}
                : {
                    message:
                      calc.evaluationReason ??
                      calc.ageError ??
                      calc.measurementDateError ??
                      "Selecione a faixa etária e o sexo; informe a data de nascimento e a data da medida no modo pediátrico e as medidas necessárias para a curva selecionada.",
                  })}
            />
            <CalculatorResultNavigation state={reviewState} resultId="growth-result" />
            <CalculatorPanel
              title="Dados do Paciente"
              subtitle="Selecione a faixa etária. No modo pediátrico, informe a data de nascimento e a data da medida."
            >
              <CalculatorStack space="comfortable">
                <CalculatorField legend="Faixa etária" as="fieldset">
                  <CalculatorSegmentedControl
                    id="growth-mode"
                    aria-label="Faixa etária"
                    value={calc.patientMode}
                    onChange={calc.setPatientMode}
                    items={calculatorSegmentedControlItems}
                  />
                </CalculatorField>
                {calc.patientMode === "pediatric" ? (
                  <>
                    <div id="growth-birth-date">
                      <CalculatorDateInput
                        label="Data de Nascimento"
                        value={calc.birthDate}
                        onChange={calc.setBirthDate}
                        error={calc.ageError}
                        tone="info"
                        {...(calc.today ? { max: calc.today } : {})}
                      />
                    </div>
                    <div id="growth-measurement-date" className="space-y-1.5">
                      <CalculatorDateInput
                        label="Data da medida"
                        value={calc.measurementDate}
                        onChange={calc.setMeasurementDate}
                        error={calc.measurementDateError}
                        tone="info"
                        {...(calc.birthDate ? { min: calc.birthDate } : {})}
                        {...(calc.today ? { max: calc.today } : {})}
                      />
                      {calc.measurementDate !== calc.today ? (
                        <CalculatorActionButton
                          size="sm"
                          variant="ghost"
                          onClick={() => calc.setMeasurementDate(calc.today)}
                        >
                          Usar data de hoje
                        </CalculatorActionButton>
                      ) : null}
                    </div>
                  </>
                ) : null}

                <CalculatorField
                  label={calc.patientMode === "prepregnancy" ? "Peso antes da gestação" : "Peso"}
                  htmlFor="growth-weight"
                  {...fieldProps("weight")}
                >
                  <CalculatorNumberInput
                    id="growth-weight"
                    value={calc.weight}
                    onChange={calc.setWeight}
                    placeholder="kg"
                    step="0.01"
                    min="0"
                    inputMode="decimal"
                    unit="kg"
                  />
                </CalculatorField>

                <CalculatorField
                  label="Altura/Comprimento"
                  htmlFor="growth-height"
                  {...fieldProps("height")}
                >
                  <CalculatorNumberInput
                    id="growth-height"
                    value={calc.height}
                    onChange={calc.setHeight}
                    placeholder="cm"
                    step="0.1"
                    min="0"
                    inputMode="decimal"
                    unit="cm"
                  />
                </CalculatorField>

                {!calc.pcDisabled ? (
                  <CalculatorField
                    label="Perímetro Cefálico"
                    htmlFor="growth-head-circ"
                    {...fieldProps("headCirc")}
                  >
                    <CalculatorNumberInput
                      id="growth-head-circ"
                      value={calc.headCirc}
                      onChange={calc.setHeadCirc}
                      placeholder="cm"
                      step="0.1"
                      min="20"
                      max="65"
                      inputMode="decimal"
                      unit="cm"
                    />
                  </CalculatorField>
                ) : null}

                <CalculatorField legend="Sexo" as="fieldset">
                  <CalculatorSegmentedControl
                    id="growth-sex"
                    aria-label="Sexo do paciente"
                    tone="periwinkle"
                    value={calc.sex}
                    onChange={(value) => calc.setSex(value)}
                    items={calculatorSegmentedControlItems2}
                  />
                </CalculatorField>

                <CalculatorActionButton
                  fullWidth
                  onClick={() => {
                    calc.reset();
                    resetTouchedFields();
                    caseState?.clearEdited();
                  }}
                  icon={calculatorActionButtonIcon}
                >
                  Limpar
                </CalculatorActionButton>
              </CalculatorStack>
            </CalculatorPanel>

            {resultValue != null && resultValue > 0 && resultMeasurement ? (
              <CalculatorResult
                id="growth-result"
                title={resultMeasurement.name}
                value={resultValue.toFixed(1)}
                unit={resultMeasurement.unit}
                inputs={resultInputs}
                actions={
                  copyText !== null && canUseResult ? (
                    <CopyButton
                      label="Copiar resultado e entradas"
                      text={copyText}
                      feedbackKey={copyText}
                    />
                  ) : undefined
                }
                tone={
                  result?.classification
                    ? getGrowthStatusTone(result.classification.status)
                    : "neutral"
                }
                badge={result?.classification?.label}
              >
                {result?.isPediatric &&
                result.growth?.isValid &&
                result.growth.percentile != null ? (
                  <>
                    <div className="mb-2 grid grid-cols-2 gap-2">
                      <div className="rounded-lg bg-(--clinical-surface) p-2">
                        <p className="text-[10px] text-clinical-muted">Percentil</p>
                        <p className="text-lg font-bold">P{result.growth.percentile.toFixed(0)}</p>
                      </div>
                      <div className="rounded-lg bg-(--clinical-surface) p-2">
                        <p className="text-[10px] text-clinical-muted">Z-score</p>
                        <p className="text-lg font-bold">{result.growth.zScore?.toFixed(2)}</p>
                      </div>
                    </div>
                  </>
                ) : null}
              </CalculatorResult>
            ) : null}

            {calc.evaluationReason ? (
              <CalculatorNote role="alert" tone="danger">
                {calc.evaluationReason}
              </CalculatorNote>
            ) : null}

            {result?.growth && !result.growth.isValid ? (
              <CalculatorNote tone="warning">{result.growth.errorMessage}</CalculatorNote>
            ) : null}

            {result?.growth?.isValid && result.growth.dataSource ? (
              <CalculatorNote tone="info">Fonte: {result.growth.dataSource}</CalculatorNote>
            ) : null}

            {result?.interpretation && canUseResult ? (
              <CalculatorPanel title="Interpretação clínica" padding="compact">
                <CalculatorStack space="tight">
                  <p className="text-xs text-clinical-text">{result.interpretation.summary}</p>
                  {result.interpretation.recommendations.map((recommendation) => (
                    <CalculatorNote key={recommendation} tone="info">
                      {recommendation}
                    </CalculatorNote>
                  ))}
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
              </CalculatorPanel>
            ) : null}

            {calc.isPediatric ? (
              <CalculatorPanel title="Curvas" padding="compact">
                <CalculatorSegmentedControl
                  aria-label="Modo de exibição da curva"
                  tone="info"
                  value={calc.displayMode}
                  onChange={(value) => calc.setDisplayMode(value)}
                  items={calculatorSegmentedControlItems3}
                />
              </CalculatorPanel>
            ) : null}
          </CalculatorStack>
        </section>

        <section>
          <CalculatorStack space="comfortable">
            {calc.isPediatric &&
            calc.ageMonths !== null &&
            hasGrowthReference &&
            calc.sex &&
            result?.measurementValue != null &&
            result.measurementValue > 0 ? (
              <React.Suspense
                fallback={<CalculatorChartSkeleton label="Carregando gráfico de crescimento" />}
              >
                <GrowthChart
                  sex={calc.sex}
                  ageMonths={calc.ageMonths}
                  measurementType={calc.chartType}
                  measurementValue={result.measurementValue}
                  percentile={result.growth?.percentile ?? null}
                  zScore={result.growth?.zScore ?? null}
                  nutritionalStatus={result.classification?.status || "normal"}
                  displayMode={calc.displayMode}
                  population={calc.population}
                />
              </React.Suspense>
            ) : null}

            {calc.isPediatric ? (
              <CalculatorPanel title="Tipo de Gráfico" padding="compact">
                <fieldset className="m-0 grid min-w-0 grid-cols-2 gap-1 border-0 sm:grid-cols-4 p-0">
                  <legend className="sr-only">Tipo de gráfico antropométrico</legend>
                  {CHART_TYPES.map((c) => (
                    <CalculatorOptionButton
                      key={c.id}
                      tone="periwinkle"
                      onClick={() => calc.setChartType(c.id)}
                      selected={calc.chartType === c.id}
                      disabled={c.id === "headCircumference" && calc.pcDisabled}
                      className="min-h-11 px-2 text-center"
                    >
                      <p className="text-[10px] font-bold">{c.name}</p>
                      <p className="text-[11px]">{c.unit}</p>
                    </CalculatorOptionButton>
                  ))}
                </fieldset>
              </CalculatorPanel>
            ) : null}

            <CalculatorPanel title="População Alvo" padding="compact">
              <fieldset className="m-0 grid min-w-0 grid-cols-1 gap-1 border-0 p-0">
                <legend className="sr-only">População de referência</legend>
                {POPULATIONS.filter((p) => p.status === "active").map((p) => (
                  <CalculatorOptionButton
                    key={p.id}
                    tone="periwinkle"
                    onClick={() => calc.setPopulation(p.id)}
                    disabled={Boolean(
                      calc.patientMode && calc.patientMode !== "pediatric" && p.id !== "standard",
                    )}
                    selected={calc.population === p.id}
                  >
                    <p className="text-sm font-bold">{p.name}</p>
                    <p className="text-xs">
                      {p.ages} • {p.source}
                    </p>
                  </CalculatorOptionButton>
                ))}
              </fieldset>
              <p className="mt-3 text-xs leading-relaxed text-clinical-muted">
                Síndrome de Down usa tabelas CDC/Zemel. A disponibilidade de cada medida depende da
                faixa etária da referência.
              </p>
              <details className="mt-3 text-xs leading-relaxed text-clinical-muted">
                <summary className="cursor-pointer py-2 font-semibold">
                  Populações ainda indisponíveis
                </summary>
                <p>
                  Para estas populações, consulte as curvas externas conforme a medida, a idade e o
                  sexo.
                </p>
                <ul className="mt-2 list-inside list-disc space-y-1">
                  {POPULATIONS.filter((p) => p.status !== "active").map((p) => (
                    <li key={p.id}>
                      {p.name}: {p.statusLabel}.
                    </li>
                  ))}
                </ul>
                <p className="mt-2">
                  <a
                    href="https://www.sbp.com.br/departamentos/endocrinologia/graficos-de-crescimento/"
                    className="text-sm font-semibold text-clinical-text underline"
                  >
                    Consultar as curvas de Turner, acondroplasia e Williams-Beuren da Sociedade
                    Brasileira de Pediatria
                  </a>
                </p>
                <p className="mt-2">
                  <a
                    href="https://intergrowth21.ndog.ox.ac.uk/preterm/en/ManualEntry"
                    className="text-sm font-semibold text-clinical-text underline"
                  >
                    Consultar curvas pós-natais de prematuros na ferramenta oficial INTERGROWTH-21st
                  </a>
                </p>
              </details>
            </CalculatorPanel>

            <CalculatorPanel tone="info" padding="compact">
              <CalculatorActionButton
                variant="ghost"
                fullWidth
                contentAlign="between"
                onClick={() => calc.setShowHelp(!calc.showHelp)}
                aria-expanded={calc.showHelp}
                className="flex min-h-11 w-full items-center gap-1.5 text-xs font-bold text-clinical-text"
              >
                <Info className="h-3.5 w-3.5" />
                Sobre as Curvas
                <span className="ml-auto">{calc.showHelp ? "▲" : "▼"}</span>
              </CalculatorActionButton>
              {calc.showHelp ? (
                <div className="mt-2 space-y-1 text-xs text-clinical-muted">
                  <p>
                    <strong>WHO (0-5a):</strong> Padrão OMS com aleitamento exclusivo.
                  </p>
                  <p>
                    <strong>CDC (2-20a):</strong> Curvas americanas.
                  </p>
                  <p>
                    <strong>Percentil:</strong> P50 = mediana.
                  </p>
                  <p>
                    <strong>Z-score:</strong> Z=0 = P50.
                  </p>
                </div>
              ) : null}
            </CalculatorPanel>

            <p className="text-center text-[9px] text-clinical-muted">
              WHO 2006 • CDC 2000 • Zemel 2015
            </p>
          </CalculatorStack>
        </section>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;

const calculatorSegmentedControlItems = [
  { value: "adult", label: "Adulto ≥20 anos (CDC)" },
  { value: "olderAdult", label: "Pessoa idosa ≥60 anos (SISVAN)" },
  { value: "prepregnancy", label: "IMC pré-gestacional (adulta)" },
  { value: "pediatric", label: "Pediátrico" },
] as const;
const calculatorSegmentedControlItems2 = [
  { value: "M", label: "Masculino" },
  { value: "F", label: "Feminino" },
] as const;
const calculatorActionButtonIcon = <RefreshCw className="h-3.5 w-3.5" />;
const calculatorSegmentedControlItems3 = [
  { value: "percentile", label: "Percentil" },
  { value: "zscore", label: "Z-score" },
] as const;
