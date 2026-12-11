import { questionnaireParser } from "@pluma/medcalc-presentation";
import { katzAdlInputSchema } from "@pluma/medcalc-core/apps/functional-palliative/functional-performance-status/modes/katz-adl/schema";

export const parseInput = questionnaireParser(katzAdlInputSchema);
