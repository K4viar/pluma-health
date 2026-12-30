import { useMemo, useState } from "react";
import type {
  Sex,
  Population,
  MeasurementType,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/types";
import {
  evaluateBmiApplicability,
  evaluateBmiUniversal,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/calculate";
import { useAsyncClinicalEvaluation } from "../../../../shared/components/calculator/index";
import { buildBmiEvaluationInput, validateBmiDates, validateBmiMeasurementNumber } from "../form";

export function useGrowthCalculator(options?: { today?: Date }) {
  const todayDate = useMemo(() => options?.today ?? new Date(), [options?.today]);
  const today = `${todayDate.getFullYear()}-${String(todayDate.getMonth() + 1).padStart(2, "0")}-${String(todayDate.getDate()).padStart(2, "0")}`;

  const [weight, setWeight] = useState("");
  const [height, setHeight] = useState("");
  const [headCirc, setHeadCirc] = useState("");
  const [sex, setSex] = useState<Sex | "">("");
  const [patientMode, setPatientMode] = useState<
    "adult" | "pediatric" | "olderAdult" | "prepregnancy" | ""
  >("");
  const [birthDate, setBirthDate] = useState("");
  const [measurementDate, setMeasurementDate] = useState(today);
  const [population, setPopulation] = useState<Population>("standard");
  const [chartType, setChartType] = useState<MeasurementType>("bmi");
  const [displayMode, setDisplayMode] = useState<"percentile" | "zscore">("percentile");
  const [shouldShowHelp, setShowHelp] = useState(false);

  const { ageError, measurementDateError } = validateBmiDates(birthDate, measurementDate, today);
  const effectiveMeasurementDateError = patientMode === "pediatric" ? measurementDateError : null;
  const applicabilityInput = useMemo(
    () =>
      !birthDate || ageError || effectiveMeasurementDateError
        ? null
        : { birthDate, referenceDate: measurementDate, population },
    [birthDate, ageError, effectiveMeasurementDateError, measurementDate, population],
  );
  const { evaluation: applicabilityEvaluation, isLoading: isCheckingApplicability } =
    useAsyncClinicalEvaluation(evaluateBmiApplicability, applicabilityInput);
  const applicability = applicabilityEvaluation?.ok ? applicabilityEvaluation.value : null;
  const ageMonths = applicability?.ageMonths ?? null;
  const isPediatric = applicability?.isPediatric === true;
  const isPcDisabled = applicability?.headCircumferenceAvailable !== true;
  const effectiveChartType = chartType === "headCircumference" && isPcDisabled ? "bmi" : chartType;

  const input = useMemo(() => {
    if (
      !patientMode ||
      !sex ||
      (patientMode === "pediatric" && (!birthDate || effectiveMeasurementDateError))
    )
      return null;
    return buildBmiEvaluationInput({
      adultReference: patientMode === "pediatric" ? "adult" : patientMode,
      applicability,
      birthDate,
      ...(patientMode === "pediatric" ? { measurementDate } : {}),
      chartType: effectiveChartType,
      headCirc,
      height,
      population,
      sex,
      weight,
    });
  }, [
    applicability,
    birthDate,
    measurementDate,
    effectiveMeasurementDateError,
    effectiveChartType,
    headCirc,
    height,
    population,
    sex,
    weight,
    patientMode,
  ]);
  const { evaluation, isLoading: isEvaluating } = useAsyncClinicalEvaluation(
    evaluateBmiUniversal,
    input,
  );
  const result = evaluation?.ok ? evaluation.value : null;

  const weightError = validateBmiMeasurementNumber(weight, "Peso");
  const heightError = validateBmiMeasurementNumber(height, "Altura/Comprimento");
  const headCircError = isPcDisabled
    ? undefined
    : validateBmiMeasurementNumber(headCirc, "Perímetro Cefálico");
  const isInvalidWeight = weightError !== undefined;
  const isInvalidHeight = heightError !== undefined;
  const isInvalidHeadCirc = headCircError !== undefined;
  const evaluationReason =
    evaluation && !evaluation.ok
      ? evaluation.reason
      : applicabilityEvaluation && !applicabilityEvaluation.ok
        ? applicabilityEvaluation.reason
        : null;

  const reset = () => {
    setWeight("");
    setHeight("");
    setHeadCirc("");
    setSex("");
    setPatientMode("");
    setBirthDate("");
    setMeasurementDate(today);
    setPopulation("standard");
    setChartType("bmi");
  };

  return {
    patientMode,
    setPatientMode: (mode: "adult" | "pediatric" | "olderAdult" | "prepregnancy" | "") => {
      if (mode !== patientMode && (mode === "prepregnancy" || patientMode === "prepregnancy"))
        setWeight("");
      if (mode !== "pediatric") setPopulation("standard");
      setPatientMode(mode);
      setBirthDate("");
      setMeasurementDate(today);
      setHeadCirc("");
      setSex("");
    },
    weight,
    weightError,
    isInvalidWeight,
    setWeight,
    height,
    heightError,
    isInvalidHeight,
    setHeight,
    headCirc,
    headCircError,
    isInvalidHeadCirc,
    setHeadCirc,
    sex,
    setSex,
    birthDate,
    setBirthDate,
    measurementDate,
    setMeasurementDate,
    measurementDateError: effectiveMeasurementDateError,
    population,
    setPopulation,
    chartType: effectiveChartType,
    setChartType,
    displayMode,
    setDisplayMode,
    showHelp: shouldShowHelp,
    setShowHelp,
    ageMonths,
    ageError,
    isPediatric,
    result,
    evaluationReason,
    isEvaluating: isEvaluating || isCheckingApplicability,
    today,
    pcDisabled: isPcDisabled,
    reset,
  };
}
