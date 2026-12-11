import { weightField as conversionWeight } from "@pluma/medcalc-presentation/forms/conversao-entre-mcg-kg-min-e-ml-h";
import { weightField as pediatricWeight } from "@pluma/medcalc-presentation/forms/infusao-bi-mg-kg-hour";

export const patientTransferTargets = {
  "conversao-entre-mcg-kg-min-e-ml-h": [conversionWeight],
  "infusao-bi-mg-kg-hour": [pediatricWeight],
};
