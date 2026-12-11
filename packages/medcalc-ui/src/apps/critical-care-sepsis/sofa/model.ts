import type {
  ClinicalEvaluateOptions,
  ClinicalEvaluation,
} from "@pluma/medcalc-core/shared/clinical/index";
import type { CalculatorTone } from "../../../shared/components/calculator/index";

import { evaluateSofa } from "@pluma/medcalc-core/apps/critical-care-sepsis/sofa/calculate";
import { buildSofaInput, createInitialSofaFormState, type FieldErrors } from "./formState";
import type {
  QSofaResult,
  SofaClassicResult,
  SofaInput,
  SofaResult,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/sofa/schema";

export type CalculatorMode = "sofa" | "qsofa";
export type ClassicSofaReadiness = "empty" | "partial" | "complete";

type RespiratoryResult = SofaClassicResult["systems"]["respiratory"];

interface SofaFormEvaluation {
  result: SofaResult | null;
  respiratory: RespiratoryResult | null;
}

export interface SofaAppModel {
  classicReadiness: ClassicSofaReadiness;
  isReady: boolean;
  result: SofaResult | null;
  classicResult: SofaClassicResult | null;
  qsofaResult: QSofaResult | null;
  resultTone: CalculatorTone;
  requiresRespiratorySupportAnswer: boolean;
}

export async function evaluateSofaForm(
  input: SofaInput,
  options?: ClinicalEvaluateOptions,
): Promise<ClinicalEvaluation<SofaFormEvaluation>> {
  const evaluation = await evaluateSofa(input, options);
  if (evaluation.ok) return { ok: true, value: { result: evaluation.value, respiratory: null } };
  if (input.mode === "qsofa") return evaluation;

  const respiratoryOnly = await evaluateSofa(
    { ...buildSofaInput(createInitialSofaFormState()).input, respiratory: input.respiratory },
    options,
  );
  if (!respiratoryOnly.ok || respiratoryOnly.value.mode === "qsofa") return evaluation;
  return {
    ok: true,
    value: { result: null, respiratory: respiratoryOnly.value.systems.respiratory },
  };
}

function getClassicSofaReadiness(result: SofaClassicResult | null): ClassicSofaReadiness {
  if (!result || result.evaluatedSystems === 0) return "empty";
  return result.isComplete ? "complete" : "partial";
}

function resolveSofaResultTone(result: SofaResult | null): CalculatorTone {
  if (!result) return "neutral";
  if (result.mode === "qsofa") return result.highRisk ? "warning" : "neutral";
  return result.isComplete ? "info" : result.evaluatedSystems > 0 ? "warning" : "neutral";
}

export function buildSofaAppModel(
  errors: FieldErrors,
  evaluation: ClinicalEvaluation<SofaFormEvaluation> | null,
): SofaAppModel {
  const value = evaluation?.ok ? evaluation.value : null;
  const candidate = value?.result ?? null;
  const result =
    candidate &&
    (Object.keys(errors).length === 0 || (candidate.mode === "sofa" && !candidate.isComplete))
      ? candidate
      : null;
  const classicResult = result?.mode === "sofa" ? result : null;
  const respiratorySystem = classicResult?.systems.respiratory ?? value?.respiratory;
  const requiresRespiratorySupportAnswer =
    respiratorySystem?.status === "not-evaluated" &&
    respiratorySystem.pao2Fio2Ratio !== null &&
    respiratorySystem.supportConsidered === null;
  const qsofaResult = result?.mode === "qsofa" ? result : null;
  const classicReadiness = getClassicSofaReadiness(classicResult);

  return {
    requiresRespiratorySupportAnswer,
    classicReadiness,
    isReady: result !== null && (result.mode === "qsofa" || classicReadiness !== "empty"),
    result,
    classicResult,
    qsofaResult,
    resultTone: resolveSofaResultTone(result),
  };
}
