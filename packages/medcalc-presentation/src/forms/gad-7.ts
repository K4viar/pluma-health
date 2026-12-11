import { questionnaireParser } from "@pluma/medcalc-presentation";
import { gad7InputSchema } from "@pluma/medcalc-core/apps/habits-screening-prevention/gad-7/schema";

export const parseInput = questionnaireParser(gad7InputSchema, ["functionalImpact"]);
