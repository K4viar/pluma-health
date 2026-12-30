import * as React from "react";
import { useMemo, useCallback } from "react";
import {
  AlertTriangle,
  ShieldCheck,
  Sun,
  ArrowLeftRight,
  Activity,
  ShieldAlert,
} from "lucide-react";
import {
  CalculatorBadge,
  CalculatorChartPanel,
  CalculatorCheckItem,
  CalculatorField,
  CalculatorGrid,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorPanel,
  calculatorToneStyles,
  type CalculatorTone,
  CalculatorSegmentedControl,
  CalculatorStack,
  calculatorLegendClassName,
  CalculatorInputReview,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  CalculatorChartSkeleton,
} from "../../../../shared/components/calculator/index";
import CopyButton from "../../../../shared/components/ui/CopyButton";
import {
  SBP_TERM_FACTORS as TERM_FACTORS,
  SBP_PRETERM_FACTORS as PRETERM_FACTORS,
} from "@pluma/medcalc-presentation/instruments/neonatal-bilirubin";
import PatientAgeInput from "./PatientAgeInput";
import MeasurementLog from "./MeasurementLog";
import SampleResultNotices from "./SampleResultNotices";
import SbpGestationalAgeSelector from "./SbpGestationalAgeSelector";
import { buildTherapyInputFromSharedState } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/adapters";
import {
  getSuspensionBadgeLabel,
  MEASURE_TYPE_LABELS,
  parseBilirubinIntegerInput,
  SUSPENSION_STATUS_LABELS,
} from "../content";
import {
  evaluateNeonatalBilirubin,
  loadNeonatalBilirubinChart,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/calculate";
import { INITIAL_EPI_RISK_FACTORS } from "../hooks/useBilirubinSharedState";
import {
  type SharedBilirubinState,
  type UrgencyLevel,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";
import { parseBilirubinAgeFields } from "../lib/sharedState";
import type { SbpGaBucket } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/schema";

const ThresholdChart = React.lazy(() => import("./ThresholdChart"));

const formatValue = (v: number | null) => (typeof v === "number" ? v.toFixed(1) : "—");
const GA_LABELS: Record<SbpGaBucket, string> = {
  ["less_28"]: "< 28",
  ["28_29"]: "28–29",
  ["30_31"]: "30–31",
  ["32_33"]: "32–33",
  "34": "34",
  ["35_37"]: "35–37",
  ["38_plus"]: "≥ 38",
};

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

interface SbpModeProps {
  shared: SharedBilirubinState;
  version: string;
}

export default function SbpMode({ shared, version }: SbpModeProps) {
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
    epiFactors: epiRiskFactors,
    setEpiFactors: setEpiRiskFactors,
    isEpiRiskStatusConfirmed,
    setIsEpiRiskStatusConfirmed,
  } = shared;
  const [measurementAgeDrafts, setMeasurementAgeDrafts] = React.useState<Record<string, string>>(
    {},
  );
  const hasPendingAgeEdit = measurements.some(({ id }) => measurementAgeDrafts[id] !== undefined);

  const [phototherapyStatus, setPhototherapyStatus] = React.useState<"yes" | "no" | null>(null);

  const [gaDraft, setGaDraft] = React.useState(() => (ga === null ? "" : String(ga)));
  const [gestationalDays, setGestationalDays] = React.useState("");
  const parsedGa = parseBilirubinIntegerInput(gaDraft, "Idade gestacional", { min: 22, max: 45 });
  const isPreterm = ga !== null && ga < 35;
  const factorOptions = isPreterm ? PRETERM_FACTORS : TERM_FACTORS;
  const parsedBirthDays = isPreterm
    ? parseBilirubinIntegerInput(gestationalDays, "Dias adicionais de gestação", { min: 0, max: 6 })
    : { value: null, error: undefined };
  const birthDays = parsedBirthDays.value;
  const chartInput = useMemo(
    () =>
      ga === null || parsedBirthDays.error
        ? null
        : {
            protocol: "sbp" as const,
            ga,
            ...(birthDays === null ? {} : { birthGestationalDays: birthDays }),
            risk: { factors: epiRiskFactors, confirmedAbsent: isEpiRiskStatusConfirmed },
          },
    [ga, birthDays, parsedBirthDays.error, epiRiskFactors, isEpiRiskStatusConfirmed],
  );
  const { evaluation: chart } = useAsyncClinicalEvaluation(loadNeonatalBilirubinChart, chartInput);
  const isUnderPhototherapy = phototherapyStatus === null ? null : phototherapyStatus === "yes";
  const input = useMemo(
    () =>
      buildTherapyInputFromSharedState(
        { latestMeasurement, chartBaselineAge },
        chartInput,
        isUnderPhototherapy,
      ),
    [latestMeasurement, chartBaselineAge, chartInput, isUnderPhototherapy],
  );
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateNeonatalBilirubin, input);
  const clinicalResult = evaluation?.ok ? evaluation.value : null;
  const risk =
    clinicalResult?.risk ?? (chart?.ok && chart.value.protocol === "sbp" ? chart.value.risk : null);
  const awaitingRiskConfirmation =
    evaluation?.ok === false && Boolean(evaluation.fieldErrors?.["risk"]);
  const evaluationReason =
    evaluation && !evaluation.ok
      ? evaluation.reason
      : "Adicione uma medição válida para gerar a decisão clínica SBP/MS.";
  const gaLabel = clinicalResult?.gaBucket
    ? GA_LABELS[clinicalResult.gaBucket]
    : ga === null
      ? "não informada"
      : String(ga);
  const urgency =
    clinicalResult?.interpretation.severity === "moderate"
      ? "caution"
      : (clinicalResult?.urgency ?? null);
  const urgencyStyle = urgency ? URGENCY_STYLES[urgency] : null;
  const activePhotoThreshold = clinicalResult?.activePhototherapyThreshold ?? null;
  const activeExchangeThreshold = clinicalResult?.activeExchangeThreshold ?? null;
  const suspensionThreshold = clinicalResult?.suspensionThreshold ?? null;
  const suspensionBadgeLabel = getSuspensionBadgeLabel(clinicalResult?.suspensionStatus ?? null);
  const resultTone = urgency ? RESULT_TONE_BY_URGENCY[urgency] : "success";

  const generateSummaryText = useCallback(() => {
    if (!clinicalResult || !urgency) {
      return `Resumo de Tratamento Clínico — SBP/MS 2021\n\n${evaluationReason}`;
    }

    const now = new Date();
    const dateStr = now.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

    const riskLabels = factorOptions
      .filter(([key]) => epiRiskFactors[key])
      .map(([, label]) => label);

    const measureTrend =
      measurements.length > 1
        ? measurements
            .toSorted((a, b) => a.ageHours - b.ageHours)
            .map((m) => `${String(m.value)} (${m.ageHours}h)`)
            .join(" → ")
        : "Não disponível";

    const lines = [
      `Resumo de Tratamento Clínico — SBP/MS 2021 (versão ${version})`,
      "",
      "RESUMO DO PACIENTE:",
      `Faixa gestacional de referência: ${gaLabel} semanas`,
      `Idade na amostra: ${chartBaselineAge}h`,
      latestMeasurement
        ? `Bilirrubina: ${String(latestMeasurement.value)} mg/dL (${latestMeasurement.type.toUpperCase()})`
        : "Bilirrubina: Não informada",
      `Tendência: ${measureTrend}`,
      `Fatores Agravantes SBP: ${riskLabels.length > 0 ? riskLabels.join("; ") : "Nenhum"}`,
      `Em fototerapia: ${phototherapyStatus === "yes" ? "Sim" : phototherapyStatus === "no" ? "Não" : "Não informado"}`,
      "",
      "AVALIAÇÃO E CONDUTA SBP/MS:",
      `Indicação Fototerapia MS: ${activePhotoThreshold != null ? activePhotoThreshold.toFixed(1) + " mg/dL" : "N/A"}`,
      `Indicação Exsanguínea MS: ${activeExchangeThreshold != null ? activeExchangeThreshold.toFixed(1) + " mg/dL" : "N/A"}`,
      `Política de risco: ${clinicalResult.riskAdjustmentNote ?? "Aguardando medição válida para avaliação."}`,
      `Avaliação de Suspensão: ${clinicalResult.suspensionStatus ? SUSPENSION_STATUS_LABELS[clinicalResult.suspensionStatus] : "Não aplicável"}`,
      "",
      "INTERPRETAÇÃO PADRONIZADA:",
      clinicalResult.interpretation.summary,
      ...clinicalResult.interpretation.recommendations.map(
        (recommendation) => `- ${recommendation}`,
      ),
      ...clinicalResult.interpretation.warnings.map((warning) => `- ${warning.message}`),
      "",
      "Fonte: Sociedade Brasileira de Pediatria (SBP). Hiperbilirrubinemia Indireta no Período Neonatal (Atualização 2021) / Ministério da Saúde.",
      "",
      `Gerado por MedCalc — neonatal-bilirubin v${version} (${dateStr})`,
    ];
    return lines.join("\n");
  }, [
    gaLabel,
    chartBaselineAge,
    epiRiskFactors,
    factorOptions,
    phototherapyStatus,
    measurements,
    latestMeasurement,
    activePhotoThreshold,
    activeExchangeThreshold,
    clinicalResult,
    evaluationReason,
    urgency,
    version,
  ]);

  const reviewState = clinicalResult
    ? "current"
    : isLoading
      ? "calculating"
      : (evaluation && !evaluation.ok && !awaitingRiskConfirmation) ||
          parsedGa.error ||
          parsedBirthDays.error
        ? "invalid"
        : !risk && ga !== null && latestMeasurement
          ? "awaiting-confirmation"
          : "incomplete";
  const statusMessage =
    parsedGa.error ??
    parsedBirthDays.error ??
    (!risk && ga !== null && latestMeasurement
      ? "Confirme os fatores agravantes ou sua ausência."
      : phototherapyStatus === null
        ? "Informe a idade gestacional, a idade da amostra, os fatores agravantes, a medição e o estado atual de fototerapia."
        : evaluationReason);

  return (
    <CalculatorGrid variant="aside-main">
      <CalculatorStack>
        <CalculatorFormStatus
          state={reviewState}
          items={[
            ...(ga === null || parsedGa.error
              ? [
                  {
                    controlId: "sbp-birth-weeks",
                    label: "Idade gestacional",
                    kind: gaDraft.trim() ? ("invalid" as const) : ("missing" as const),
                  },
                ]
              : []),
            ...(parsedBirthDays.error
              ? [
                  {
                    controlId: "sbp-birth-days",
                    label: "Dias adicionais de gestação",
                    kind: "invalid" as const,
                  },
                ]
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
              ? [{ controlId: "sbp-risk", label: "Fatores agravantes", kind: "missing" as const }]
              : []),
            ...(phototherapyStatus === null
              ? [
                  {
                    controlId: "sbp-phototherapy",
                    label: "Fototerapia atual",
                    kind: "missing" as const,
                  },
                ]
              : []),
          ]}
          {...(clinicalResult ? {} : { message: statusMessage })}
        />
        <CalculatorResultNavigation state={reviewState} resultId="sbp-result" />
        <CalculatorPanel title="Dados Clínicos (SBP)" tone="sage">
          <form aria-label="Dados do paciente" className="space-y-3">
            <SbpGestationalAgeSelector
              gaDraft={gaDraft}
              gaError={parsedGa.error}
              showGestationalDays={isPreterm}
              gestationalDays={gestationalDays}
              gestationalDaysError={parsedBirthDays.error}
              setGestationalDays={setGestationalDays}
              onGaDraftChange={(raw) => {
                setGaDraft(raw);
                const nextGa = parseBilirubinIntegerInput(raw, "Idade gestacional", {
                  min: 22,
                  max: 45,
                }).value;
                if (isPreterm !== (nextGa !== null && nextGa < 35)) {
                  setEpiRiskFactors(INITIAL_EPI_RISK_FACTORS);
                  setIsEpiRiskStatusConfirmed(false);
                  setGestationalDays("");
                }
                setGa(nextGa);
              }}
            />

            <PatientAgeInput
              ageError={shared.ageError}
              days={days}
              setDays={setDays}
              hours={hours}
              setHours={setHours}
              birthDateTime={birthDateTime}
              setBirthDateTime={setBirthDateTime}
            />

            <fieldset id="sbp-risk">
              <legend className={calculatorLegendClassName}>
                <Activity className="w-3 h-3 inline-block mr-1 -mt-0.5 opacity-60" />
                Fatores Agravantes (SBP/MS)
              </legend>
              <CalculatorStack>
                {factorOptions.map(([key, label]) => (
                  <CalculatorCheckItem
                    key={key}
                    checked={Boolean(epiRiskFactors[key])}
                    onCheckedChange={(checked) => {
                      setEpiRiskFactors((prev) => ({ ...prev, [key]: checked }));
                      if (checked) setIsEpiRiskStatusConfirmed(false);
                    }}
                    label={label}
                    tone="sage"
                  />
                ))}
                <CalculatorCheckItem
                  checked={isEpiRiskStatusConfirmed}
                  onCheckedChange={(checked) => {
                    setIsEpiRiskStatusConfirmed(checked);
                    if (checked) {
                      setEpiRiskFactors(INITIAL_EPI_RISK_FACTORS);
                    }
                  }}
                  label="Confirmei a ausência de todos os fatores agravantes acima"
                  description="Obrigatório quando nenhum fator está presente; itens não marcados não são tratados como ausentes automaticamente."
                  tone="info"
                />
              </CalculatorStack>
            </fieldset>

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

            <CalculatorField legend="RN está em fototerapia?" as="fieldset" className="pt-2">
              <CalculatorSegmentedControl
                id="sbp-phototherapy"
                aria-label="Status atual de fototerapia"
                allowDeselect
                optionAlignment="center"
                value={phototherapyStatus}
                onChange={setPhototherapyStatus}
                tone="info"
                items={calculatorSegmentedControlItems}
              />
            </CalculatorField>
          </form>
        </CalculatorPanel>

        <CalculatorNote tone="neutral">
          <p className="text-[9px] text-clinical-muted leading-relaxed">
            Fonte: Hiperbilirrubinemia Indireta no Período Neonatal - SBP (Atualização 2021) e
            Ministério da Saúde.
          </p>
        </CalculatorNote>
      </CalculatorStack>

      <CalculatorStack>
        <CalculatorPanel
          title="SBP / MS 2021"
          subtitle="Comparação com limiares terapêuticos e avaliação de suspensão de fototerapia."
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
            id="sbp-result"
            data-calculator-result={clinicalResult ? "current" : "incomplete"}
            tabIndex={-1}
            aria-live="polite"
            aria-busy={isLoading}
            aria-label="Resultados MS SBP"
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
                    ? [{ label: "Faixa gestacional SBP", value: gaLabel, unit: "semanas" }]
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
                    label: "Fatores agravantes SBP",
                    value:
                      risk === "risk"
                        ? "Presentes"
                        : risk === "noRisk"
                          ? "Ausência confirmada"
                          : "Não confirmados",
                  },
                  {
                    label: "Em fototerapia",
                    value:
                      phototherapyStatus === "yes"
                        ? "Sim"
                        : phototherapyStatus === "no"
                          ? "Não"
                          : "Não informado",
                  },
                ]}
              />
            ) : null}
            {!clinicalResult || !urgencyStyle ? (
              <div className="flex items-center gap-3 text-clinical-muted py-4">
                <AlertTriangle className="w-6 h-6 shrink-0" />
                <div>
                  <p className="text-sm font-bold">
                    {isLoading ? "Calculando…" : "Dados insuficientes"}
                  </p>
                  <p className="text-xs opacity-80">
                    Informe uma medição válida para comparar com os limiares SBP/MS.
                  </p>
                  <p className="text-[10px] opacity-70 mt-1">{evaluationReason}</p>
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
                  <CalculatorBadge
                    tone={risk === "risk" ? "danger" : risk === "noRisk" ? "periwinkle" : "neutral"}
                  >
                    {risk === "risk"
                      ? "Fatores agravantes (+)"
                      : risk === "noRisk"
                        ? "Sem agravantes confirmado"
                        : "Risco não confirmado"}
                  </CalculatorBadge>
                </div>

                <div className="text-center mb-4" data-testid="current-threshold-sbp">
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

                <div className="grid grid-cols-2 gap-3">
                  <div className="flex flex-col gap-2">
                    <CalculatorMetricCard
                      data-testid="phototherapy-threshold-sbp"
                      tone="info"
                      label="Fototerapia (MS)"
                      value={formatValue(activePhotoThreshold)}
                      helper="mg/dL"
                    />

                    {isUnderPhototherapy === true && (
                      <div
                        className={`mt-1 rounded-xl border p-2.5 ${calculatorToneStyles.periwinkle.metric}`}
                      >
                        <div className="flex flex-col h-full z-10 relative">
                          <div className="flex items-center gap-1.5 mb-1">
                            <ArrowLeftRight className="w-3 h-3 text-clinical-muted" />
                            <span className="text-[9px] font-black uppercase tracking-widest text-clinical-muted">
                              Alvo Suspensão
                            </span>
                          </div>
                          <div className="flex items-baseline gap-1">
                            <p className="text-xl font-bold text-clinical-text">
                              {suspensionThreshold != null ? suspensionThreshold.toFixed(1) : "—"}
                            </p>
                            {suspensionThreshold != null && (
                              <span className="text-[9px] font-semibold text-clinical-muted">
                                mg/dL
                              </span>
                            )}
                          </div>
                          {suspensionBadgeLabel && (
                            <div
                              className={`mt-2 flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-xs font-bold ${calculatorToneStyles.success.badge}`}
                            >
                              <ShieldCheck className="w-3 h-3" />
                              {suspensionBadgeLabel}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  <CalculatorMetricCard
                    data-testid="exchange-threshold-sbp"
                    tone="danger"
                    label="Exsanguíneo."
                    value={formatValue(activeExchangeThreshold)}
                    helper="mg/dL"
                    className="h-fit"
                  />
                </div>
              </>
            )}
          </section>
        </CalculatorPanel>

        <CalculatorChartPanel
          title="Curvas de Diretrizes SBP 2021"
          subtitle={`SBP • IG ${gaLabel === "não informada" ? "não informada" : `${gaLabel} sem`} • Idade da amostra ${clinicalResult?.latestMeasurement.ageHours ?? "—"}h`}
          tone="periwinkle"
        >
          {clinicalResult && chart?.ok && chart.value.protocol === "sbp" ? (
            <React.Suspense
              fallback={<CalculatorChartSkeleton label="Carregando gráfico de bilirrubina" />}
            >
              <ThresholdChart
                chartMode="sbp"
                stepThresholds={isPreterm}
                currentAgeHours={clinicalResult.latestMeasurement.ageHours}
                measurements={measurements}
                phototherapy={chart.value.phototherapy}
                exchange={chart.value.exchange}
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
        </CalculatorChartPanel>

        <CalculatorPanel title="Conduta Médica MS/SBP" tone="neutral">
          <div className="flex items-start gap-3">
            <div className="flex-1 min-w-0">
              {!clinicalResult ? (
                <p className="text-[11px] text-clinical-muted leading-relaxed">
                  {evaluationReason}
                </p>
              ) : (
                <ul className="text-[11px] text-clinical-muted space-y-1.5 leading-relaxed">
                  {clinicalResult.interpretation.recommendations.map((recommendation) => (
                    <li key={recommendation}>• {recommendation}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </CalculatorPanel>
      </CalculatorStack>
    </CalculatorGrid>
  );
}

const calculatorSegmentedControlItems = [
  {
    value: "yes",
    label: "Sim",
    description: "Avaliar também critérios de suspensão.",
  },
  { value: "no", label: "Não" },
] as const;
