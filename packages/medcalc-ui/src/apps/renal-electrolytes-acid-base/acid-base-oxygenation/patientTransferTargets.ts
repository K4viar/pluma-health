import { getAcidBaseFields } from "@pluma/medcalc-presentation/forms/acid-base-electrolytes";
import { ACID_BASE_INSTRUMENTS } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/acid-base-electrolytes/instruments";
import { fields as abg } from "@pluma/medcalc-presentation/forms/interpretador-de-gasometria-arterial";
import { fields as pf } from "@pluma/medcalc-presentation/forms/relacao-pao2-fio2-ards";
import { fields as sf } from "@pluma/medcalc-presentation/forms/spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2";
import { fields as ideal } from "@pluma/medcalc-presentation/forms/pao2-ideal-pela-idade";
import { bicarbonateReplacementFields as bicarbonate } from "@pluma/medcalc-presentation/forms/reposicao-de-bicarbonato";
export const patientTransferTargets = {
  ...Object.fromEntries(
    ACID_BASE_INSTRUMENTS.map((instrument) => [
      instrument.id,
      getAcidBaseFields(instrument.selection),
    ]),
  ),
  "interpretador-de-gasometria-arterial": abg,
  "relacao-pao2-fio2-ards": pf,
  "spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2": sf,
  "pao2-ideal-pela-idade": ideal,
  "reposicao-de-bicarbonato": bicarbonate,
};
