import {
  getLeanCalculatorSpec,
  type ClinicalEvaluateOptions,
  type ClinicalEvaluation,
} from "@pluma/medcalc-core/shared/clinical/index";
import {
  fetalMeasurementDisplays,
  type MeasurementDisplay,
} from "@pluma/medcalc-presentation/instruments/fetal-biometry";

export {
  CATEGORY_ORDER,
  CATEGORY_NAMES,
  FETAL_PFE_COPY_LIMITATION,
  type MeasurementDisplay,
} from "@pluma/medcalc-presentation/instruments/fetal-biometry";

export async function loadFetalMeasurementDisplays(
  calculatorId: "fetal-biometry",
  options?: ClinicalEvaluateOptions,
): Promise<ClinicalEvaluation<MeasurementDisplay[]>> {
  const calculator = await getLeanCalculatorSpec(calculatorId, options);
  const displays = fetalMeasurementDisplays(calculator?.inputSchema);
  return displays
    ? { ok: true, value: displays }
    : {
        ok: false,
        reason: "O núcleo Lean retornou um catálogo incompatível para a biometria fetal.",
      };
}
