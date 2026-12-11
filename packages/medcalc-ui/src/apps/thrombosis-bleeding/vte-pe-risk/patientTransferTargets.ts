import { fields as pesi } from "@pluma/medcalc-presentation/forms/gravidade-do-tep-pesi";
import { fields as simplifiedPesi } from "@pluma/medcalc-presentation/forms/pesi-simplificado-gravidade-do-tep";
import { paduaFields as padua } from "@pluma/medcalc-presentation/forms/padua";
import { fields as caprini } from "@pluma/medcalc-presentation/forms/caprini-risco-de-tvp";
import { khoranaFields as khorana } from "@pluma/medcalc-presentation/forms/khorana-risco-de-tev";

import { fields as revisedGeneva } from "@pluma/medcalc-presentation/forms/revised-geneva";
export const patientTransferTargets = {
  "gravidade-do-tep-pesi": pesi,
  "pesi-simplificado-gravidade-do-tep": simplifiedPesi,
  padua: padua,
  "caprini-risco-de-tvp": caprini,
  "khorana-risco-de-tev": khorana,
  "revised-geneva": revisedGeneva,
};
