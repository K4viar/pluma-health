import { useMemo, useState } from "react";
import { useAsyncClinicalEvaluation } from "../../../../../../shared/components/calculator/index";
import type {
  ClinicalEvaluateOptions,
  ClinicalEvaluation,
} from "@pluma/medcalc-core/shared/clinical/index";
import { evaluateGestCalc } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/calculate";
import { buildGestCalcInput, parseGestCalcForm, INITIAL_GEST_CALC_FORM } from "../form";
import type {
  CalculationMode,
  GestCalcInput,
  GestCalcResult,
} from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/schema";

function todayIsoDate(): string {
  const today = new Date();
  const year = String(today.getFullYear()).padStart(4, "0");
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

interface FormRequest {
  input: GestCalcInput | null;
  dumOnly: GestCalcInput | null;
  usgOnly: GestCalcInput | null;
}

interface FormEvaluation {
  result: GestCalcResult | null;
  candidates: GestCalcResult["candidates"];
  error: string | null;
  fieldErrors: Record<string, string>;
}

async function evaluateForm(
  { input, dumOnly, usgOnly }: FormRequest,
  options?: ClinicalEvaluateOptions,
): Promise<ClinicalEvaluation<FormEvaluation>> {
  const main = input ? await evaluateGestCalc(input, options) : null;
  if (main?.ok) {
    return {
      ok: true,
      value: {
        result: main.value,
        candidates: main.value.candidates,
        error: null,
        fieldErrors: {},
      },
    };
  }

  const [dum, usg] = await Promise.all([
    dumOnly ? evaluateGestCalc(dumOnly, options) : null,
    usgOnly ? evaluateGestCalc(usgOnly, options) : null,
  ]);
  const fieldErrors: Record<string, string> = {};
  for (const evaluation of [dum, usg, main]) {
    if (evaluation?.ok === false && evaluation.field)
      fieldErrors[evaluation.field] = evaluation.reason;
  }
  return {
    ok: true,
    value: {
      result: null,
      candidates: {
        dum: dum?.ok ? dum.value.candidates.dum : null,
        usg: usg?.ok ? usg.value.candidates.usg : null,
        manual: null,
      },
      error: main?.reason ?? null,
      fieldErrors,
    },
  };
}

export function useGestationalAge() {
  const [mode, setMode] = useState<CalculationMode>(INITIAL_GEST_CALC_FORM.mode);
  const [dumDate, setDumDate] = useState("");
  const [usgDate, setUsgDate] = useState("");
  const [usgWeeks, setUsgWeeks] = useState(INITIAL_GEST_CALC_FORM.usgWeeks);
  const [usgDays, setUsgDays] = useState(INITIAL_GEST_CALC_FORM.usgDays);
  const [manualWeeks, setManualWeeks] = useState(INITIAL_GEST_CALC_FORM.manualWeeks);
  const [manualDays, setManualDays] = useState(INITIAL_GEST_CALC_FORM.manualDays);
  const [isFirstUltrasound, setIsFirstUltrasound] = useState<boolean | null>(
    INITIAL_GEST_CALC_FORM.isFirstUltrasound,
  );
  const referenceDate = todayIsoDate();

  const form = useMemo(
    () => ({
      mode,
      dumDate,
      usgDate,
      usgWeeks,
      usgDays,
      manualWeeks,
      manualDays,
      isFirstUltrasound,
      referenceDate,
    }),
    [
      mode,
      dumDate,
      usgDate,
      usgWeeks,
      usgDays,
      manualWeeks,
      manualDays,
      isFirstUltrasound,
      referenceDate,
    ],
  );
  const parsedForm = useMemo(() => parseGestCalcForm(form), [form]);
  const request = useMemo(() => {
    const input = parsedForm.input;
    const { mode: modeLocal, dumDate: dumDateLocal } = form;
    const dumOnly =
      modeLocal === "USG" && dumDateLocal ? buildGestCalcInput({ ...form, mode: "DUM" }) : null;
    const usgOnly =
      modeLocal === "USG" && dumDateLocal ? buildGestCalcInput({ ...form, dumDate: "" }) : null;
    return input || dumOnly || usgOnly ? { input, dumOnly, usgOnly } : null;
  }, [form, parsedForm.input]);

  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateForm, request);
  const view = evaluation?.ok ? evaluation.value : null;
  const hasAttempt =
    mode === "DUM"
      ? Boolean(dumDate)
      : mode === "USG"
        ? Boolean(dumDate || usgDate || usgWeeks || usgDays)
        : Boolean(manualWeeks || manualDays);
  const formError =
    !parsedForm.input && hasAttempt
      ? "Complete os campos obrigatórios da base selecionada com valores válidos."
      : null;

  return {
    referenceDate,
    input: parsedForm.input,
    mode,
    setMode,
    dumDate,
    setDumDate,
    usgDate,
    setUsgDate,
    usgWeeks,
    setUsgWeeks,
    usgDays,
    setUsgDays,
    manualWeeks,
    setManualWeeks,
    manualDays,
    setManualDays,
    isFirstUltrasound,
    setIsFirstUltrasound,
    dumResult: view?.candidates.dum ?? null,
    usgResult: view?.candidates.usg ?? null,
    manualResult: view?.candidates.manual ?? null,
    clinicalResult: view?.result ?? null,
    clinicalError: (evaluation?.ok === false ? evaluation.reason : view?.error) ?? formError,
    fieldErrors: { ...parsedForm.fieldErrors, ...view?.fieldErrors },
    isLoading,
  };
}
