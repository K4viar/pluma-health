import { useMemo, useState } from "react";
import { parsePositiveNumber } from "@pluma/medcalc-core/shared/lib/numbers";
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
import { buildBmiEvaluationInput } from "../form";
import { fromIsoDate } from "@pluma/medcalc-core/shared/lib/civilDate";

export function useGrowthCalculator(options?: { today?: Date }) {
  const [weight, setWeight] = useState("");
  const [height, setHeight] = useState("");
  const [headCirc, setHeadCirc] = useState("");
  const [sex, setSex] = useState<Sex | "">("");
  const [patientMode, setPatientMode] = useState<
    "adult" | "pediatric" | "olderAdult" | "prepregnancy" | ""
  >("");
  const [birthDate, setBirthDate] = useState("");
  const [population, setPopulation] = useState<Population>("standard");
  const [chartType, setChartType] = useState<MeasurementType>("bmi");
  const [displayMode, setDisplayMode] = useState<"percentile" | "zscore">("percentile");
  const [shouldShowHelp, setShowHelp] = useState(false);

  const todayDate = useMemo(() => options?.today ?? new Date(), [options?.today]);

  const today = `${todayDate.getFullYear()}-${String(todayDate.getMonth() + 1).padStart(2, "0")}-${String(todayDate.getDate()).padStart(2, "0")}`;
  const ageError =
    birthDate && (!fromIsoDate(birthDate) || birthDate > today)
      ? "Informe uma data de nascimento válida, até a data de hoje."
      : null;
  const applicabilityInput = useMemo(
    () => (!birthDate || ageError ? null : { birthDate, referenceDate: today, population }),
    [birthDate, ageError, today, population],
  );
  const { evaluation: applicabilityEvaluation, isLoading: isCheckingApplicability } =
    useAsyncClinicalEvaluation(evaluateBmiApplicability, applicabilityInput);
  const applicability = applicabilityEvaluation?.ok ? applicabilityEvaluation.value : null;
  const ageMonths = applicability?.ageMonths ?? null;
  const isPediatric = applicability?.isPediatric === true;
  const isPcDisabled = applicability?.headCircumferenceAvailable !== true;
  const effectiveChartType = chartType === "headCircumference" && isPcDisabled ? "bmi" : chartType;

  const input = useMemo(() => {
    if (!patientMode || !sex || (patientMode === "pediatric" && !birthDate)) return null;
    return buildBmiEvaluationInput({
      adultReference: patientMode === "pediatric" ? "adult" : patientMode,
      applicability,
      birthDate,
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

  const isInvalidWeight = weight.trim() !== "" && parsePositiveNumber(weight) === null;
  const isInvalidHeight = height.trim() !== "" && parsePositiveNumber(height) === null;
  const isInvalidHeadCirc =
    !isPcDisabled && headCirc.trim() !== "" && parsePositiveNumber(headCirc) === null;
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
      setHeadCirc("");
      setSex("");
    },
    weight,
    isInvalidWeight,
    setWeight,
    height,
    isInvalidHeight,
    setHeight,
    headCirc,
    isInvalidHeadCirc,
    setHeadCirc,
    sex,
    setSex,
    birthDate,
    setBirthDate,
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
