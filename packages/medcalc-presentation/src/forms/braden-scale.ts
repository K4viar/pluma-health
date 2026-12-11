import { questionnaireParser } from "@pluma/medcalc-presentation";
import { bradenScaleInputSchema } from "@pluma/medcalc-core/apps/functional-palliative/braden-scale/schema";

export const parseInput = questionnaireParser(bradenScaleInputSchema);
