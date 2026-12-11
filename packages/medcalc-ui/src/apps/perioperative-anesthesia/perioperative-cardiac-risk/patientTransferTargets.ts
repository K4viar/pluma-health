import { leeVascFields as leeVasc } from "@pluma/medcalc-presentation/forms/lee-vasc";
import { fields as goldman } from "@pluma/medcalc-presentation/forms/risco-cardiaco-de-goldman";
import { fields as detsky } from "@pluma/medcalc-presentation/forms/risco-cardiaco-de-detsky";
import { euroscoreIiFields as euroScore } from "@pluma/medcalc-presentation/forms/euroscore-ii-european-system-for-cardiac-operative-risk-evaluation";

export const patientTransferTargets = {
  "lee-vasc": leeVasc,
  "risco-cardiaco-de-goldman": goldman,
  "risco-cardiaco-de-detsky": detsky,
  "euroscore-ii-european-system-for-cardiac-operative-risk-evaluation": euroScore,
};
