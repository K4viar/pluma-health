import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/acid-base-electrolytes/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/acid-base-electrolytes/metadata";
import Mode1Component from "./modes/interpretador-de-gasometria-arterial/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/interpretador-de-gasometria-arterial/metadata";
import Mode2Component from "./modes/relacao-pao2-fio2-ards/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/relacao-pao2-fio2-ards/metadata";
import Mode3Component from "./modes/spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2/App";
import { metadata as mode3Metadata } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2/metadata";
import Mode4Component from "./modes/pao2-ideal-pela-idade/App";
import { metadata as mode4Metadata } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/pao2-ideal-pela-idade/metadata";
import Mode5Component from "./modes/reposicao-de-bicarbonato/App";
import { metadata as mode5Metadata } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/reposicao-de-bicarbonato/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
  createSuiteMode(mode3Metadata, Mode3Component),
  createSuiteMode(mode4Metadata, Mode4Component),
  createSuiteMode(mode5Metadata, Mode5Component),
] as const;
