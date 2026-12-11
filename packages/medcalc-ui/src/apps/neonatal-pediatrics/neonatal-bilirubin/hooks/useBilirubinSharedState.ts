import { useEffect, useMemo, useState } from "react";
import {
  type BilirubinMeasurement,
  type MeasureType,
  type SharedBilirubinState,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";
import type {
  EpiRiskFactors,
  NeuroRiskFactors,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/schema";
import { getChartBaselineAge, getLatestMeasurement, resolveBilirubinAge } from "../lib/sharedState";

const INITIAL_NEURO_RISK_FACTORS: NeuroRiskFactors = {
  isoimmune: false,
  sepsis: false,
  albumin: false,
  instability: false,
};

export const INITIAL_EPI_RISK_FACTORS: EpiRiskFactors = {
  hemolysis: false,
  lowAlbumin: false,
  rapidRise: false,
  clinicalInstability: false,
  isoimmune: false,
  lethargy: false,
  albumin: false,
};

export function useBilirubinSharedState(): SharedBilirubinState {
  const [ga, setGa] = useState<number | null>(null);
  const [ageInput, setAgeInput] = useState<{
    days: number | string;
    hours: number | string;
    birthDateTime: string;
  }>({
    days: "",
    hours: "",
    birthDateTime: "",
  });
  const [measurements, setMeasurements] = useState<BilirubinMeasurement[]>([]);
  const [measureType, setMeasureType] = useState<MeasureType>("bst");
  const [riskFactors, setRiskFactors] = useState<NeuroRiskFactors>(INITIAL_NEURO_RISK_FACTORS);
  const [isNeuroRiskStatusConfirmed, setIsNeuroRiskStatusConfirmed] = useState(false);
  const [epiFactors, setEpiFactors] = useState<EpiRiskFactors>(INITIAL_EPI_RISK_FACTORS);
  const [isEpiRiskStatusConfirmed, setIsEpiRiskStatusConfirmed] = useState(false);
  const [now, setNow] = useState<Date>(new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  const { days, hours, ageHours, ageError } = useMemo(
    () => resolveBilirubinAge(ageInput, now),
    [ageInput, now],
  );

  const latestMeasurement = useMemo(() => getLatestMeasurement(measurements), [measurements]);
  const chartBaselineAge = getChartBaselineAge(ageHours, latestMeasurement);

  return {
    ga,
    setGa,
    days,
    setDays: (daysLocal) => setAgeInput({ days: daysLocal, hours, birthDateTime: "" }),
    hours,
    setHours: (hoursLocal) => setAgeInput({ days, hours: hoursLocal, birthDateTime: "" }),
    birthDateTime: ageInput.birthDateTime,
    setBirthDateTime: (birthDateTime) => setAgeInput({ days, hours, birthDateTime }),
    measurements,
    setMeasurements,
    measureType,
    setMeasureType,
    ageHours,
    ageError,
    latestMeasurement,
    chartBaselineAge,
    riskFactors,
    setRiskFactors,
    isNeuroRiskStatusConfirmed,
    setIsNeuroRiskStatusConfirmed,
    epiFactors,
    setEpiFactors,
    isEpiRiskStatusConfirmed,
    setIsEpiRiskStatusConfirmed,
  };
}
