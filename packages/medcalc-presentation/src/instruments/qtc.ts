import { Struct } from "effect";
import { qtcFormulaResultSchema } from "@pluma/medcalc-core/apps/cardiovascular/qtc-arrhythmia-risk/modes/qtc/schema";

export const formulaLabels = {
  bazett: "Bazett",
  fridericia: "Fridericia",
  framingham: "Framingham",
  hodges: "Hodges",
} as const;

export const formulaNames = Struct.keys(qtcFormulaResultSchema.fields);
