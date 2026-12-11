import { COMPONENTS } from "@pluma/medcalc-presentation/instruments/apgar-score";
import type { ApgarScoreFormInput } from "./form";

export function getApgarReviewItems(input: ApgarScoreFormInput) {
  return [
    ...(input.timeMinute === ""
      ? [{ controlId: "apgar-minute", label: "Minuto da avaliação", kind: "missing" as const }]
      : []),
    ...COMPONENTS.filter((component) => input[component.key] === "").map((component) => ({
      controlId: `apgar-${component.key}`,
      label: component.title,
      kind: "missing" as const,
    })),
  ];
}
