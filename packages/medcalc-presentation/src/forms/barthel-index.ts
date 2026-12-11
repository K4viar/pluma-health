import { questionnaireParser } from "@pluma/medcalc-presentation";
import { barthelIndexInputSchema } from "@pluma/medcalc-core/apps/functional-palliative/functional-performance-status/modes/barthel-index/schema";

export const parseInput = questionnaireParser(barthelIndexInputSchema);
