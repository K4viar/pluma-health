import { fields as ckd } from "@pluma/medcalc-presentation/forms/clearance-de-creatinina-ckd-epi";
import { fields as mdrd } from "@pluma/medcalc-presentation/forms/clearance-de-creatinina-mdrd";
import { fields as vancomycin } from "@pluma/medcalc-presentation/forms/ajuste-posologico-da-vancomicina";
import { PATIENT_INPUT_FIELDS as dosing } from "./modes/renal-drug-dosing/inputFields";
import { transferFields as kdigoAki } from "@pluma/medcalc-presentation/forms/kdigo-aki";
import { fields as kdigoCkd } from "@pluma/medcalc-presentation/forms/kdigo-ckd";
export const patientTransferTargets = {
  "clearance-de-creatinina-ckd-epi": ckd,
  "clearance-de-creatinina-mdrd": mdrd,
  "renal-drug-dosing": dosing,
  "ajuste-posologico-da-vancomicina": vancomycin,
  "kdigo-aki": kdigoAki,
  "kdigo-ckd": kdigoCkd,
};
