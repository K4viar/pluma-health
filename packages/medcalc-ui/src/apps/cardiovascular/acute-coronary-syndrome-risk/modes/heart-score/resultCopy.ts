import {
  formatClinicalResultCopy,
  type ClinicalResultCopyInput,
} from "@pluma/medcalc-presentation";
import { CURRENT_GUIDELINE_NOTE, LIMITATIONS } from "./content";

export function formatHeartResultCopy(input: ClinicalResultCopyInput): string {
  return [
    formatClinicalResultCopy(input),
    `Limitações:\n${LIMITATIONS.join("\n")}`,
    `SBC 2025: aplicação do escore\n${CURRENT_GUIDELINE_NOTE}`,
  ].join("\n\n");
}
