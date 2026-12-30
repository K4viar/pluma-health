import * as React from "react";
import { useMemo, useCallback } from "react";
import { Baby, AlertTriangle, ShieldCheck, Sun, ShieldAlert, Info } from "lucide-react";
import {
  CalculatorBadge,
  CalculatorChartPanel,
  CalculatorCheckItem,
  CalculatorGrid,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorPanel,
  calculatorToneStyles,
  type CalculatorTone,
  CalculatorActionButton,
  CalculatorStack,
  calculatorLegendClassName,
  CalculatorInputReview,
  CalculatorFormStatus,
  CalculatorField,
  CalculatorSegmentedControl,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  CalculatorChartSkeleton,
} from "../../../../shared/components/calculator/index";
import CopyButton from "../../../../shared/components/ui/CopyButton";
import { AAP_RISK_FACTOR_LABELS } from "@pluma/medcalc-presentation/instruments/neonatal-bilirubin";
import PatientAgeInput from "./PatientAgeInput";
import MeasurementLog from "./MeasurementLog";
import SampleResultNotices from "./SampleResultNotices";
import { buildTherapyInputFromSharedState } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/adapters";
import { MEASURE_TYPE_LABELS } from "../content";
import {
  evaluateNeonatalBilirubin,
  loadNeonatalBilirubinChart,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/calculate";
import {
  type SharedBilirubinState,
  type UrgencyLevel,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";
import { parseBilirubinAgeFields } from "../lib/sharedState";

const ThresholdChart = React.lazy(() => import("./ThresholdChart"));

const GA_OPTIONS = [35, 36, 37, 38, 39, 40, 41, 42];

const formatValue = (v: number | null) => (typeof v === "number" ? v.toFixed(1) : "—");
const URGENCY_STYLES: Record<UrgencyLevel, { tone: CalculatorTone; icon: React.ReactNode }> = {
  safe: {
    tone: "success",
    icon: <ShieldCheck className="w-5 h-5" />,
  },
  caution: {
    tone: "warning",
    icon: <AlertTriangle className="w-5 h-5" />,
  },
  phototherapy: {
    tone: "warning",
    icon: <Sun className="w-5 h-5" />,
  },
  escalation: {
    tone: "danger",
    icon: <ShieldAlert className="w-5 h-5" />,
  },
  exchange: {
    tone: "danger",
    icon: <ShieldAlert className="w-5 h-5" />,
  },
};

const RESULT_TONE_BY_URGENCY: Record<UrgencyLevel, "success" | "info" | "warning" | "danger"> = {
  safe: "success",
  caution: "info",
  phototherapy: "warning",
  escalation: "danger",
  exchange: "danger",
};

interface AapModeProps {
  shared: SharedBilirubinState;
  version: string;
}

export default function AapMode({ shared, version }: AapModeProps) {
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
    latestMeasurement,
    chartBaselineAge,
    riskFactors,
    setRiskFactors,
    isNeuroRiskStatusConfirmed,
    setIsNeuroRiskStatusConfirmed,
  } = shared;
  const [measurementAgeDrafts, setMeasurementAgeDrafts] = React.useState<Record<string, string>>(
    {},
  );
  const hasPendingAgeEdit = measurements.some(({ id }) => measurementAgeDrafts[id] !== undefined);

  const [therapy, setTherapy] = React.useState<"off" | "stable" | "rising" | null>(null);
  const risingOnPhototherapy = therapy === "rising";
  const underTherapy = therapy === null ? null : therapy !== "off";
  const chartInput = useMemo(
    () =>
      ga === null
        ? null
        : {
            protocol: "aap" as const,
            risingOnPhototherapy,
            ga,
            risk: { factors: riskFactors, confirmedAbsent: isNeuroRiskStatusConfirmed },
          },
    [ga, riskFactors, isNeuroRiskStatusConfirmed, risingOnPhototherapy],
  );
  const { evaluation: chart } = useAsyncClinicalEvaluation(loadNeonatalBilirubinChart, chartInput);

  const input = useMemo(
    () =>
      buildTherapyInputFromSharedState(
        { latestMeasurement, chartBaselineAge },
        chartInput,
        underTherapy,
      ),
    [latestMeasurement, chartBaselineAge, chartInput, underTherapy],
  );
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateNeonatalBilirubin, input);
  const clinicalResult = evaluation?.ok ? evaluation.value : null;
  const risk =
    clinicalResult?.risk ?? (chart?.ok && chart.value.protocol === "aap" ? chart.value.risk : null);
  const awaitingRiskConfirmation =
    evaluation?.ok === false && Boolean(evaluation.fieldErrors?.["risk"]);
  const evaluationReason =
    evaluation && !evaluation.ok
      ? evaluation.reason
      : "Informe a idade gestacional, a idade da amostra, os fatores de risco e uma medição para obter o resultado.";
  const urgency: UrgencyLevel | null = clinicalResult?.urgency ?? null;
  const activePhotoThreshold = clinicalResult?.activePhototherapyThreshold ?? null;
  const activeEscalationThreshold = clinicalResult?.activeEscalationThreshold ?? null;
  const activeExchangeThreshold = clinicalResult?.activeExchangeThreshold ?? null;
  const urgencyStyle = urgency ? URGENCY_STYLES[urgency] : null;
  const resultTone = urgency ? RESULT_TONE_BY_URGENCY[urgency] : "neutral";

  const generateSummaryText = useCallback(() => {
    if (!clinicalResult) {
      return `Resumo de Tratamento — AAP 2022\n\n${evaluationReason}`;
    }

    const now = new Date();
    const dateStr = now.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

    const neuroLabels: string[] = [];
    if (riskFactors.isoimmune) neuroLabels.push("Doença hemolítica isoimune / G6PD");
    if (riskFactors.sepsis) neuroLabels.push("Sepse");
    if (riskFactors.albumin) neuroLabels.push("Albumina < 3.0 g/dL");
    if (riskFactors.instability) neuroLabels.push("Instabilidade clínica");

    const therapyLabel =
      therapy === "off"
        ? "Sem fototerapia"
        : therapy === "rising"
          ? "BST em elevação apesar de fototerapia"
          : "Em fototerapia, BST estável ou em queda";
    const measureTrend =
      measurements.length > 1
        ? measurements
            .toSorted((a, b) => a.ageHours - b.ageHours)
            .map((m) => `${String(m.value)} (${m.ageHours}h)`)
            .join(" → ")
        : "Não disponível (apenas uma medição)";

    const lines = [
      `Resumo de Tratamento — AAP 2022 (versão ${version})`,
      "",
      "RESUMO DO PACIENTE:",
      `Idade Gestacional: ${ga ?? "não informada"} semanas`,
      `Idade na amostra: ${chartBaselineAge}h`,
      latestMeasurement
        ? `Bilirrubina Total: ${String(latestMeasurement.value)} mg/dL (${latestMeasurement.type.toUpperCase()})`
        : "Bilirrubina Total: Não informada",
      `Tendência seriada: ${measureTrend}`,
      `Fototerapia atual: ${therapyLabel}`,
      `Fatores de Neurotoxicidade: ${neuroLabels.length > 0 ? "Sim — " + neuroLabels.join("; ") : "Nenhum"}`,
      "",
      "AVALIAÇÃO AAP 2022:",
      `Fototerapia (AAP): ${activePhotoThreshold != null ? `${activePhotoThreshold.toFixed(1)} mg/dL` : "N/A"}`,
      `Escalonamento do cuidado: ${activeEscalationThreshold != null ? `${activeEscalationThreshold.toFixed(1)} mg/dL` : "N/A"}`,
      `Exsanguineotransfusão: ${activeExchangeThreshold != null ? `${activeExchangeThreshold.toFixed(1)} mg/dL` : "N/A"}`,
      "",
      "INTERPRETAÇÃO PADRONIZADA:",
      clinicalResult.interpretation.summary,
      ...clinicalResult.interpretation.recommendations.map(
        (recommendation) => `- ${recommendation}`,
      ),
      ...clinicalResult.interpretation.warnings.map((warning) => `- ${warning.message}`),
      "",
      "Fonte: Kemper AR, et al. Clinical Practice Guideline Revision: Management of Hyperbilirubinemia in the Newborn Infant 35 or More Weeks of Gestation. Pediatrics. 2022;150(3):e2022058859.",
      "",
      `Gerado por MedCalc — neonatal-bilirubin v${version} (${dateStr})`,
    ];
    return lines.join("\n");
  }, [
    ga,
    chartBaselineAge,
    riskFactors,
    therapy,
    measurements,
    latestMeasurement,
    activePhotoThreshold,
    activeEscalationThreshold,
    activeExchangeThreshold,
    clinicalResult,
    evaluationReason,
    version,
  ]);

  const reviewState = clinicalResult
    ? "current"
    : isLoading
      ? "calculating"
      : evaluation && !evaluation.ok && !awaitingRiskConfirmation
        ? "invalid"
        : !risk && ga !== null && latestMeasurement
          ? "awaiting-confirmation"
          : "incomplete";

  return (
    <CalculatorGrid variant="aside-main-balanced">
      <CalculatorStack>
        <CalculatorPanel title="Dados do Paciente" tone="sage">
          <form aria-label="Dados do paciente">
            <CalculatorStack space="compact">
              <fieldset id="ga-select" data-testid="ga-select">
                <legend className={calculatorLegendClassName}>
                  <Baby className="w-3 h-3 inline-block mr-1 -mt-0.5 opacity-60" />
                  Idade Gestacional (AAP)
                </legend>
                <div className="grid grid-cols-4 gap-1 sm:grid-cols-8">
                  {GA_OPTIONS.map((g) => (
                    <CalculatorActionButton
                      key={g}
                      size="sm"
                      tone="sage"
                      variant={ga === g ? "primary" : "neutral"}
                      aria-pressed={ga === g}
                      onClick={() => setGa(g)}
                      data-testid={`ga-option-${g}`}
                    >
                      {g}s
                    </CalculatorActionButton>
                  ))}
                </div>
              </fieldset>

              <PatientAgeInput
                ageError={shared.ageError}
                days={days}
                setDays={setDays}
                hours={hours}
                setHours={setHours}
                birthDateTime={birthDateTime}
                setBirthDateTime={setBirthDateTime}
              />

              <fieldset id="aap-risk">
                <legend className={calculatorLegendClassName}>
                  <AlertTriangle className="w-3 h-3 inline-block mr-1 -mt-0.5 opacity-60" />
                  Fatores de Neurotoxicidade
                </legend>
                <CalculatorStack>
                  <CalculatorCheckItem
                    checked={riskFactors.isoimmune}
                    onCheckedChange={(checked) => {
                      setRiskFactors((prev) => ({ ...prev, isoimmune: checked }));
                      if (checked) setIsNeuroRiskStatusConfirmed(false);
                    }}
                    label={AAP_RISK_FACTOR_LABELS.isoimmune}
                    tone="sage"
                  />
                  <CalculatorCheckItem
                    checked={riskFactors.sepsis}
                    onCheckedChange={(checked) => {
                      setRiskFactors((prev) => ({ ...prev, sepsis: checked }));
                      if (checked) setIsNeuroRiskStatusConfirmed(false);
                    }}
                    label={AAP_RISK_FACTOR_LABELS.sepsis}
                    tone="sage"
                  />
                  <CalculatorCheckItem
                    checked={riskFactors.albumin}
                    onCheckedChange={(checked) => {
                      setRiskFactors((prev) => ({ ...prev, albumin: checked }));
                      if (checked) setIsNeuroRiskStatusConfirmed(false);
                    }}
                    label={AAP_RISK_FACTOR_LABELS.albumin}
                    tone="sage"
                  />
                  <CalculatorCheckItem
                    checked={riskFactors.instability}
                    onCheckedChange={(checked) => {
                      setRiskFactors((prev) => ({ ...prev, instability: checked }));
                      if (checked) setIsNeuroRiskStatusConfirmed(false);
                    }}
                    label={AAP_RISK_FACTOR_LABELS.instability}
                    tone="sage"
                  />
                  <CalculatorCheckItem
                    checked={isNeuroRiskStatusConfirmed}
                    onCheckedChange={(checked) => {
                      setIsNeuroRiskStatusConfirmed(checked);
                      if (checked) {
                        setRiskFactors({
                          isoimmune: false,
                          sepsis: false,
                          albumin: false,
                          instability: false,
                        });
                      }
                    }}
                    label="Confirmei a ausência de todos os fatores de neurotoxicidade acima"
                    description="Obrigatório quando nenhum fator está presente; itens não marcados não são tratados como ausentes automaticamente."
                    tone="info"
                  />
                </CalculatorStack>
              </fieldset>
              <CalculatorField as="fieldset" legend="Fototerapia no momento da coleta">
                <CalculatorSegmentedControl
                  id="aap-phototherapy"
                  aria-label="Fototerapia e tendência da BST"
                  value={therapy}
                  onChange={setTherapy}
                  allowDeselect
                  items={calculatorSegmentedControlItems}
                />
              </CalculatorField>

              <MeasurementLog
                ageHours={ageHours}
                days={days}
                hours={hours}
                birthDateTime={birthDateTime}
                measurements={measurements}
                setMeasurements={setMeasurements}
                measurementAgeDrafts={measurementAgeDrafts}
                setMeasurementAgeDrafts={setMeasurementAgeDrafts}
                measureType={measureType}
                setMeasureType={setMeasureType}
              />
            </CalculatorStack>
          </form>
        </CalculatorPanel>

        <CalculatorNote tone="neutral">
          <p className="text-xs text-clinical-muted leading-relaxed">
            Fonte: AAP Clinical Practice Guideline 2022 — Hiperbilirrubinemia em RN ≥35 semanas.
          </p>
        </CalculatorNote>
      </CalculatorStack>

      <CalculatorStack>
        <CalculatorPanel
          title="AAP 2022"
          subtitle="Comparação em tempo real com limiares de fototerapia e exsanguineotransfusão."
          data-testid="risk-assessment-result"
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
          tone={
            clinicalResult
              ? resultTone
              : evaluation && !awaitingRiskConfirmation
                ? "warning"
                : "neutral"
          }
        >
          <section
            id="aap-result"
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
                  {
                    label: "Fatores de neurotoxicidade",
                    value:
                      risk === "risk"
                        ? "Presentes"
                        : risk === "noRisk"
                          ? "Ausência confirmada"
                          : "Não confirmados",
                  },
                ]}
              />
            ) : null}
            {!clinicalResult || !urgencyStyle ? (
              <div className="flex items-center gap-3 text-clinical-muted py-4">
                {evaluation && !awaitingRiskConfirmation ? (
                  <AlertTriangle className="w-6 h-6 shrink-0" aria-hidden="true" />
                ) : (
                  <Info className="w-6 h-6 shrink-0" aria-hidden="true" />
                )}
                <div>
                  <p className="text-sm font-bold">
                    {isLoading
                      ? "Calculando…"
                      : evaluation && !awaitingRiskConfirmation
                        ? "Revise as entradas"
                        : "Aguardando dados"}
                  </p>
                  <p className="text-sm">{evaluationReason}</p>
                </div>
              </div>
            ) : (
              <>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div
                    className={`flex items-center gap-2 ${calculatorToneStyles[urgencyStyle.tone].title}`}
                  >
                    {urgencyStyle.icon}
                    <span className="text-xs font-black">
                      {clinicalResult.interpretation.summary}
                    </span>
                  </div>
                  <CalculatorBadge tone={risk === "risk" ? "danger" : "periwinkle"}>
                    {risk === "risk" ? "Com risco neurotóxico" : "Sem risco confirmado"}
                  </CalculatorBadge>
                </div>

                <div className="text-center mb-4" data-testid="current-threshold">
                  <div className="flex items-baseline justify-center gap-2">
                    <span className="text-5xl sm:text-6xl font-black text-clinical-text tracking-tighter">
                      {clinicalResult.latestMeasurement.value.toFixed(1)}
                    </span>
                    <span className="text-lg font-bold text-clinical-muted">mg/dL</span>
                  </div>
                  <p className="text-xs font-bold text-clinical-muted uppercase tracking-widest mt-1">
                    {`Valor Atual (${MEASURE_TYPE_LABELS[clinicalResult.latestMeasurement.type]}) • ${clinicalResult.latestMeasurement.ageHours}h`}
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <CalculatorMetricCard
                    data-testid="phototherapy-threshold"
                    tone="info"
                    label="Fototerapia (AAP)"
                    value={formatValue(activePhotoThreshold)}
                    helper="mg/dL"
                  />

                  <CalculatorMetricCard
                    data-testid="escalation-threshold"
                    tone="danger"
                    label="Escalonar cuidado"
                    value={formatValue(activeEscalationThreshold)}
                    helper="mg/dL"
                  />

                  <CalculatorMetricCard
                    data-testid="exchange-threshold"
                    tone="danger"
                    label="Exsanguineotransfusão"
                    value={formatValue(activeExchangeThreshold)}
                    helper="mg/dL"
                  />
                </div>
              </>
            )}
          </section>
        </CalculatorPanel>

        {clinicalResult ? (
          <CalculatorChartPanel
            title="Curvas de Diretrizes AAP 2022"
            subtitle={`AAP 2022 • IG ${ga ?? "—"} sem • ${risk === "risk" ? "Com fatores" : risk === "noRisk" ? "Sem fatores confirmado" : "Risco não confirmado"} • Idade da amostra ${clinicalResult?.latestMeasurement.ageHours ?? "—"}h`}
            tone="periwinkle"
          >
            {chart?.ok && chart.value.protocol === "aap" ? (
              <React.Suspense
                fallback={<CalculatorChartSkeleton label="Carregando gráfico de bilirrubina" />}
              >
                <ThresholdChart
                  chartMode="aap"
                  currentAgeHours={clinicalResult.latestMeasurement.ageHours}
                  measurements={measurements}
                  phototherapy={chart.value.phototherapy}
                  exchange={chart.value.exchange}
                />
              </React.Suspense>
            ) : chart?.ok === false ? (
              <p role="alert">{chart.reason}</p>
            ) : (
              <CalculatorChartSkeleton label="Carregando curva de bilirrubina" />
            )}
          </CalculatorChartPanel>
        ) : null}

        {clinicalResult ? (
          <CalculatorPanel title="Conduta Médica AAP" tone="neutral">
            <div className="flex items-start gap-3">
              <ul className="min-w-0 flex-1 space-y-1.5 text-[11px] leading-relaxed text-clinical-muted">
                {clinicalResult.interpretation.recommendations.map((recommendation) => (
                  <li key={recommendation}>• {recommendation}</li>
                ))}
              </ul>
            </div>
          </CalculatorPanel>
        ) : null}
        <CalculatorFormStatus
          state={reviewState}
          items={[
            ...(therapy === null
              ? [
                  {
                    controlId: "aap-phototherapy",
                    label: "Fototerapia atual e tendência",
                    kind: "missing" as const,
                  },
                ]
              : []),
            ...(ga === null
              ? [{ controlId: "ga-select", label: "Idade gestacional", kind: "missing" as const }]
              : []),
            ...(!latestMeasurement && !birthDateTime && days === ""
              ? [{ controlId: "days-input", label: "Dias completos", kind: "missing" as const }]
              : []),
            ...(!latestMeasurement && !birthDateTime && hours === ""
              ? [{ controlId: "hours-input", label: "Horas", kind: "missing" as const }]
              : []),
            ...(!latestMeasurement &&
            shared.ageError &&
            !birthDateTime &&
            parseBilirubinAgeFields(days, hours).fieldErrors["days"]
              ? [{ controlId: "days-input", label: "Dias completos", kind: "invalid" as const }]
              : []),
            ...(!latestMeasurement &&
            shared.ageError &&
            !birthDateTime &&
            parseBilirubinAgeFields(days, hours).fieldErrors["hours"]
              ? [{ controlId: "hours-input", label: "Horas", kind: "invalid" as const }]
              : []),
            ...(!latestMeasurement
              ? [
                  {
                    controlId: "value-input",
                    label: "Medição de bilirrubina",
                    kind: "missing" as const,
                  },
                ]
              : []),
            ...(!risk
              ? [
                  {
                    controlId: "aap-risk",
                    label: "Fatores de neurotoxicidade",
                    kind: "missing" as const,
                  },
                ]
              : []),
          ]}
          {...(clinicalResult
            ? {}
            : {
                message:
                  !risk && ga !== null && latestMeasurement
                    ? "Confirme os fatores de risco de neurotoxicidade ou sua ausência."
                    : evaluationReason,
              })}
        />
        <CalculatorResultNavigation state={reviewState} resultId="aap-result" />
      </CalculatorStack>
    </CalculatorGrid>
  );
}

const calculatorSegmentedControlItems = [
  { value: "off", label: "Sem fototerapia" },
  { value: "stable", label: "Em uso, BST estável ou em queda" },
  { value: "rising", label: "Em uso, BST em elevação" },
] as const;
