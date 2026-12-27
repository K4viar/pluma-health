import * as React from "react";
import { useMemo, useCallback, useState } from "react";
import { AlertTriangle, ShieldCheck, Sun, ShieldAlert } from "lucide-react";
import {
  CalculatorChartPanel,
  CalculatorField,
  CalculatorNumberInput,
  useFormFieldErrors,
  CalculatorGrid,
  CalculatorCheckItem,
  CalculatorNote,
  CalculatorPanel,
  calculatorToneStyles,
  type CalculatorTone,
  CalculatorStack,
  CalculatorInputReview,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  CalculatorChartSkeleton,
} from "../../../../shared/components/calculator/index";
import CopyButton from "../../../../shared/components/ui/CopyButton";
import PatientAgeInput from "./PatientAgeInput";
import MeasurementLog from "./MeasurementLog";
import SampleResultNotices from "./SampleResultNotices";
import {
  buildBhutaniInput,
  firstBhutaniSample,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/adapters";
import {
  BHUTANI_ZONE_LABELS,
  BHUTANI_ZONE_TITLES,
  MEASURE_TYPE_LABELS,
  parseBilirubinIntegerInput,
} from "../content";
import {
  evaluateNeonatalBilirubin,
  loadNeonatalBilirubinChart,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/calculate";
import {
  type SharedBilirubinState,
  type BhutaniZone,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";
import { parseBilirubinAgeFields } from "../lib/sharedState";

const ThresholdChart = React.lazy(() => import("./ThresholdChart"));

const BHUTANI_CHART = { protocol: "bhutani" } as const;

const ZONE_STYLES: Record<BhutaniZone, { tone: CalculatorTone; icon: React.ReactNode }> = {
  indeterminate: {
    tone: "warning",
    icon: <AlertTriangle className="w-5 h-5" />,
  },
  low: {
    tone: "success",
    icon: <ShieldCheck className="w-5 h-5" />,
  },
  lowInter: {
    tone: "warning",
    icon: <AlertTriangle className="w-5 h-5" />,
  },
  highInter: {
    tone: "warning",
    icon: <Sun className="w-5 h-5" />,
  },
  high: {
    tone: "danger",
    icon: <ShieldAlert className="w-5 h-5" />,
  },
};

const RESULT_TONE_BY_ZONE: Record<BhutaniZone, "success" | "info" | "warning" | "danger"> = {
  indeterminate: "warning",
  low: "success",
  lowInter: "info",
  highInter: "warning",
  high: "danger",
};

interface BhutaniModeProps {
  shared: SharedBilirubinState;
  version: string;
}

export default function BhutaniMode({ shared, version }: BhutaniModeProps) {
  const {
    ga,
    setGa,
    ageHours,
    days,
    setDays,
    hours,
    setHours,
    birthDateTime,
    setBirthDateTime,
    measurements,
    setMeasurements,
    measureType,
    setMeasureType,
  } = shared;
  const [measurementAgeDrafts, setMeasurementAgeDrafts] = React.useState<Record<string, string>>(
    {},
  );
  const hasPendingAgeEdit = measurements.some(({ id }) => measurementAgeDrafts[id] !== undefined);

  const [gaDraft, setGaDraft] = useState(() => (ga === null ? "" : String(ga)));
  const [weight, setWeight] = useState("");
  const screeningSample = firstBhutaniSample(measurements);
  const [confirmedSample, setConfirmedSample] = useState<typeof screeningSample>(null);
  const cohortConfirmed = screeningSample !== null && confirmedSample === screeningSample;
  const parsedGa = parseBilirubinIntegerInput(gaDraft, "Idade gestacional", { min: 35, max: 45 });
  const parsedWeight = parseBilirubinIntegerInput(weight, "Peso ao nascer", { min: 1 });
  const birthWeight = parsedWeight.value;
  const input = useMemo(
    () => buildBhutaniInput(ga, cohortConfirmed ? screeningSample : null, birthWeight),
    [ga, screeningSample, birthWeight, cohortConfirmed],
  );
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateNeonatalBilirubin, input);
  const { evaluation: chart } = useAsyncClinicalEvaluation(
    loadNeonatalBilirubinChart,
    BHUTANI_CHART,
  );
  const chartData = chart?.ok && chart.value.protocol === "bhutani" ? chart.value : null;
  const gaIssue = evaluation?.ok === false ? evaluation.fieldErrors?.["ga"] : undefined;
  const weightIssue =
    evaluation?.ok === false ? evaluation.fieldErrors?.["birthWeightGrams"] : undefined;
  const isValidGaDraft = parsedGa.value !== null;
  const { fieldProps } = useFormFieldErrors({
    ga: parsedGa.error ?? gaIssue,
    birthWeightGrams: parsedWeight.error ?? weightIssue,
  });
  const clinicalResult = evaluation?.ok ? evaluation.value : null;
  const evaluationReason =
    ga === null
      ? "Informe a idade gestacional ao nascer e uma medição válida para avaliar a aplicabilidade do nomograma."
      : evaluation && !evaluation.ok
        ? evaluation.reason
        : "Informe a idade gestacional, o peso ao nascer, os critérios da coorte e confirme a primeira BST pré-alta entre 18 e 72 horas.";
  const zone: BhutaniZone | null = clinicalResult?.zone ?? null;

  const style = zone ? ZONE_STYLES[zone] : null;
  const resultTone = zone ? RESULT_TONE_BY_ZONE[zone] : "success";

  const generateSummaryText = useCallback(() => {
    if (!clinicalResult || !zone) {
      return `Resumo de Triagem Neonatal — Bhutani 1999\n\n${evaluationReason}`;
    }

    const now = new Date();
    const dateStr = now.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

    const measureTrend =
      measurements.length > 1
        ? measurements
            .toSorted((a, b) => a.ageHours - b.ageHours)
            .map((m) => `${String(m.value)} (${m.ageHours}h)`)
            .join(" → ")
        : "Não disponível (apenas uma medição)";

    const lines = [
      `Resumo de Triagem Neonatal — Bhutani 1999 (versão ${version})`,
      "",
      "RESUMO DO PACIENTE:",
      `Idade Gestacional: ${ga} semanas`,
      `Peso ao nascer: ${birthWeight} g`,
      `Idade na amostra: ${clinicalResult.latestMeasurement.ageHours}h`,
      `Primeira BST pré-alta: ${clinicalResult.latestMeasurement.value} mg/dL`,
      `Tendência seriada: ${measureTrend}`,
      "",
      "RECOMENDAÇÕES (ZONA DE RISCO):",
      `Classificação: ${BHUTANI_ZONE_LABELS[zone]}`,
      "",
      "INTERPRETAÇÃO PADRONIZADA:",
      clinicalResult.interpretation.summary,
      ...clinicalResult.interpretation.recommendations.map(
        (recommendation) => `- ${recommendation}`,
      ),
      ...clinicalResult.interpretation.warnings.map((warning) => `- ${warning.message}`),
      "",
      "Fonte: Bhutani VK, et al. Predictive ability of a predischarge hour-specific serum bilirubin for subsequent significant hyperbilirubinemia in healthy term and near-term newborns. Pediatrics 1999.",
      "",
      `Gerado por MedCalc — neonatal-bilirubin v${version} (${dateStr})`,
    ];
    return lines.join("\n");
  }, [measurements, clinicalResult, evaluationReason, zone, ga, birthWeight, version]);

  const reviewState = clinicalResult
    ? "current"
    : isLoading
      ? "calculating"
      : (evaluation && !evaluation.ok) || parsedGa.error || parsedWeight.error
        ? "invalid"
        : "incomplete";

  return (
    <CalculatorGrid variant="aside-main">
      <CalculatorStack>
        <CalculatorFormStatus
          state={reviewState}
          items={[
            ...(!isValidGaDraft || gaIssue
              ? [
                  {
                    controlId: "bhutani-ga",
                    label: "Idade gestacional",
                    kind: gaDraft.trim() ? ("invalid" as const) : ("missing" as const),
                  },
                ]
              : []),
            ...(birthWeight === null ||
            parsedWeight.error ||
            (evaluation?.ok === false && evaluation.fieldErrors?.["birthWeightGrams"])
              ? [
                  {
                    controlId: "bhutani-weight",
                    label: "Peso ao nascer",
                    kind: weight.trim() ? ("invalid" as const) : ("missing" as const),
                  },
                ]
              : []),
            ...(screeningSample && !cohortConfirmed
              ? [
                  {
                    controlId: "bhutani-cohort",
                    label: "Critérios da coorte",
                    kind: "missing" as const,
                  },
                ]
              : []),
            ...(!screeningSample && !birthDateTime && days === ""
              ? [{ controlId: "days-input", label: "Dias completos", kind: "missing" as const }]
              : []),
            ...(!screeningSample && !birthDateTime && hours === ""
              ? [{ controlId: "hours-input", label: "Horas", kind: "missing" as const }]
              : []),
            ...(!screeningSample &&
            shared.ageError &&
            !birthDateTime &&
            parseBilirubinAgeFields(days, hours).fieldErrors["days"]
              ? [{ controlId: "days-input", label: "Dias completos", kind: "invalid" as const }]
              : []),
            ...(!screeningSample &&
            shared.ageError &&
            !birthDateTime &&
            parseBilirubinAgeFields(days, hours).fieldErrors["hours"]
              ? [{ controlId: "hours-input", label: "Horas", kind: "invalid" as const }]
              : []),
            ...(!screeningSample
              ? [
                  {
                    controlId: "value-input",
                    label: "Primeira BST pré-alta entre 18 e 72 horas",
                    kind: "missing" as const,
                  },
                ]
              : []),
          ]}
          {...(clinicalResult ? {} : { message: evaluationReason })}
        />
        <CalculatorResultNavigation state={reviewState} resultId="bhutani-result" />
        <CalculatorPanel title="Dados do Paciente" tone="sage">
          <form aria-label="Dados do paciente" className="space-y-3">
            <CalculatorField
              label="Idade gestacional ao nascer"
              {...fieldProps("ga")}
              helper="Informe semanas completas."
            >
              <CalculatorNumberInput
                id="bhutani-ga"
                aria-label="Idade gestacional ao nascer"
                inputMode="numeric"
                step="1"
                value={gaDraft}
                unit="semanas"
                onChange={(value) => {
                  setGaDraft(value);
                  setGa(
                    parseBilirubinIntegerInput(value, "Idade gestacional", { min: 35, max: 45 })
                      .value,
                  );
                }}
              />
            </CalculatorField>

            <CalculatorField
              label="Peso ao nascer"
              {...fieldProps("birthWeightGrams")}
              helper="Peso registrado ao nascimento, em gramas."
            >
              <CalculatorNumberInput
                id="bhutani-weight"
                value={weight}
                onChange={setWeight}
                unit="g"
                inputMode="numeric"
                step="1"
              />
            </CalculatorField>
            <PatientAgeInput
              ageError={shared.ageError}
              days={days}
              setDays={setDays}
              hours={hours}
              setHours={setHours}
              birthDateTime={birthDateTime}
              setBirthDateTime={setBirthDateTime}
            />

            <MeasurementLog
              ageHours={ageHours}
              days={days}
              hours={hours}
              birthDateTime={birthDateTime}
              measurements={measurements}
              selectedSampleId={screeningSample?.id ?? null}
              setMeasurements={setMeasurements}
              measurementAgeDrafts={measurementAgeDrafts}
              setMeasurementAgeDrafts={setMeasurementAgeDrafts}
              measureType={measureType}
              setMeasureType={setMeasureType}
            />
            <CalculatorCheckItem
              id="bhutani-cohort"
              disabled={!screeningSample}
              checked={cohortConfirmed}
              onCheckedChange={(checked) => setConfirmedSample(checked ? screeningSample : null)}
              label={
                screeningSample
                  ? `Confirmo que a BST de ${screeningSample.value} mg/dL às ${screeningSample.ageHours} h foi a primeira BST pré-alta elegível.`
                  : "Registre a primeira BST pré-alta entre 18 e 72 horas para confirmar a amostra."
              }
              description="RN clinicamente bem, adequado para a idade gestacional, sem Coombs direto positivo conhecido e sem fototerapia antes da coleta."
              tone="sage"
            />
          </form>
        </CalculatorPanel>

        <CalculatorNote tone="neutral">
          <p className="text-[9px] text-clinical-muted leading-relaxed">
            Fonte: Bhutani VK, et al. Predictive ability of a predischarge hour-specific serum
            bilirubin for subsequent significant hyperbilirubinemia in healthy term and near-term
            newborns. Pediatrics 1999.
            {chartData ? ` ${chartData.applicability}` : null}
          </p>
        </CalculatorNote>
      </CalculatorStack>

      <CalculatorStack>
        <CalculatorPanel
          title="Bhutani 1999"
          subtitle="Estratificação horária por zonas de risco."
          actions={
            clinicalResult ? (
              <fieldset disabled={hasPendingAgeEdit} className="min-w-0 disabled:opacity-60">
                <CopyButton
                  getText={generateSummaryText}
                  feedbackKey={generateSummaryText()}
                  label="Copiar Resumo"
                />
              </fieldset>
            ) : undefined
          }
          tone={clinicalResult ? resultTone : evaluation ? "warning" : "neutral"}
        >
          <section
            id="bhutani-result"
            data-calculator-result={clinicalResult ? "current" : "incomplete"}
            tabIndex={-1}
            aria-live="polite"
            aria-busy={isLoading}
            aria-label="Resultados"
          >
            {clinicalResult ? (
              <div className="mb-3 space-y-2">
                <SampleResultNotices
                  sample={clinicalResult.latestMeasurement}
                  hasPendingAgeEdit={hasPendingAgeEdit}
                  warnings={clinicalResult.interpretation.warnings}
                />
              </div>
            ) : null}
            {clinicalResult ? (
              <CalculatorInputReview
                items={[
                  ...(ga !== null
                    ? [{ label: "Idade gestacional", value: String(ga), unit: "semanas" }]
                    : []),
                  ...(birthWeight === null
                    ? []
                    : [{ label: "Peso ao nascer", value: String(birthWeight), unit: "g" }]),
                  {
                    label: "Idade da amostra",
                    value: String(clinicalResult.latestMeasurement.ageHours),
                    unit: "h",
                  },
                  {
                    label: "Bilirrubina",
                    value: String(clinicalResult.latestMeasurement.value),
                    unit: "mg/dL",
                  },
                  {
                    label: "Tipo de medição",
                    value: MEASURE_TYPE_LABELS[clinicalResult.latestMeasurement.type],
                  },
                ]}
              />
            ) : null}
            {!clinicalResult || !zone || !style ? (
              <div className="flex items-center gap-3 text-clinical-muted py-4">
                <AlertTriangle className="w-6 h-6 shrink-0" />
                <div>
                  <p className="text-sm font-bold">
                    {isLoading ? "Calculando…" : "Dados insuficientes"}
                  </p>
                  <p className="text-xs opacity-80">
                    Informe uma medição válida para a curva de Bhutani.
                  </p>
                  <p className="text-xs opacity-80">{evaluationReason}</p>
                </div>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between mb-4">
                  <div
                    className={`flex items-center gap-2 ${calculatorToneStyles[style.tone].title}`}
                  >
                    {style.icon}
                    <span className="text-xs font-black uppercase tracking-widest">
                      {BHUTANI_ZONE_LABELS[zone]}
                    </span>
                  </div>
                </div>

                <div className="text-center mb-4">
                  <div className="flex items-baseline justify-center gap-2">
                    <span className="text-5xl sm:text-6xl font-black text-clinical-text tracking-tighter">
                      {clinicalResult.latestMeasurement.value.toFixed(1)}
                    </span>
                    <span className="text-lg font-bold text-clinical-muted">mg/dL</span>
                  </div>
                  <p className="text-xs font-bold text-clinical-muted uppercase tracking-widest mt-1">
                    {`Primeira BST pré-alta (${MEASURE_TYPE_LABELS[clinicalResult.latestMeasurement.type]}) • ${clinicalResult.latestMeasurement.ageHours}h`}
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-2">
                  <div
                    className={`p-3 rounded-xl border-l-4 ${calculatorToneStyles[style.tone].note}`}
                  >
                    <p className="text-xs font-black text-clinical-text mb-0.5">
                      {BHUTANI_ZONE_TITLES[zone]}
                    </p>
                    <p className="text-[11px] text-clinical-muted leading-relaxed">
                      {clinicalResult.interpretation.summary}
                    </p>
                  </div>
                </div>
              </>
            )}
          </section>
        </CalculatorPanel>

        <CalculatorChartPanel
          title="Nomograma de Bhutani"
          subtitle="Leitura aproximada da figura publicada. Valores a até 1 mg/dL das linhas recebem zona indeterminada."
          tone="periwinkle"
        >
          {clinicalResult && chartData ? (
            <React.Suspense
              fallback={<CalculatorChartSkeleton label="Carregando gráfico de bilirrubina" />}
            >
              <ThresholdChart
                chartMode="bhutani"
                bhutaniData={chartData.bhutaniData}
                currentAgeHours={clinicalResult.latestMeasurement.ageHours}
                measurements={measurements}
              />
            </React.Suspense>
          ) : clinicalResult && chart?.ok !== false ? (
            <CalculatorChartSkeleton label="Carregando curva de bilirrubina" />
          ) : (
            <p className="text-sm text-clinical-muted" role={clinicalResult ? "alert" : undefined}>
              {clinicalResult
                ? chart?.ok === false
                  ? chart.reason
                  : "Carregando curva..."
                : "Adicione uma medição válida para exibir a curva."}
            </p>
          )}
          <a
            className="text-sm underline text-clinical-text"
            href="https://pmc.ncbi.nlm.nih.gov/articles/PMC1200728/figure/F1/"
            target="_blank"
            rel="noreferrer"
          >
            Consultar a figura reproduzida com autorização da AAP
          </a>
        </CalculatorChartPanel>

        <CalculatorPanel title="Orientações Clínicas" tone="neutral">
          <div className="flex items-start gap-3">
            <div className="flex-1 min-w-0">
              {!clinicalResult ? (
                <p className="text-[11px] text-clinical-muted leading-relaxed">
                  {evaluationReason}
                </p>
              ) : (
                <>
                  <p className="text-[11px] font-semibold text-clinical-text leading-relaxed mb-2">
                    {clinicalResult.interpretation.summary}
                  </p>
                  <ul className="text-[11px] text-clinical-muted space-y-1.5 leading-relaxed">
                    {clinicalResult.interpretation.recommendations.map((recommendation) => (
                      <li key={recommendation}>• {recommendation}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </div>
        </CalculatorPanel>
      </CalculatorStack>
    </CalculatorGrid>
  );
}
