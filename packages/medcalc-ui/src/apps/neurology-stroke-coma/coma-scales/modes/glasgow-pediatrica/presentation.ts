import type { SimpleFormState } from "@pluma/medcalc-presentation";

export function getPediatricGcsReviewItems(
  form: SimpleFormState,
  ageValid: boolean,
  ageInvalid: boolean,
) {
  if (!ageValid)
    return [
      {
        controlId: "pediatric-gcs-age-months",
        label: "Idade",
        kind: ageInvalid ? ("invalid" as const) : ("missing" as const),
      },
    ];
  return [
    { name: "eye", label: "Abertura ocular" },
    { name: "verbal", label: "Resposta verbal pediátrica" },
    { name: "motor", label: "Resposta motora pediátrica" },
  ]
    .filter(({ name }) => !form[name])
    .map(({ name, label }) => ({
      controlId: `pediatric-gcs-${name}`,
      label,
      kind: "missing" as const,
    }));
}
