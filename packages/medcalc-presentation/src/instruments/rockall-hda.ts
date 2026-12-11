import type { RockallInput } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/rockall-hda/schema";

export type RockallFormInput = {
  phase: RockallInput["phase"];
  adultStatus: "" | "yes" | "no";
  age: "" | "under-60" | "60-79" | "80-plus";
  shock: "" | "none" | "tachycardia" | "hypotension";
  comorbidity: "" | "none" | "cardiac-or-major" | "renal-liver-metastatic";
  diagnosis: "" | "mallory-no-lesion" | "other" | "upper-gi-malignancy";
  stigmata: "" | "none-dark-spot" | "major";
};

export const INITIAL_ROCKALL_FORM: RockallFormInput = {
  phase: "pre-endoscopy",
  adultStatus: "",
  age: "",
  shock: "",
  comorbidity: "",
  diagnosis: "",
  stigmata: "",
};

export const ROCKALL_OPTIONS = {
  age: [
    { value: "under-60", label: "<60 anos" },
    { value: "60-79", label: "60–79 anos" },
    { value: "80-plus", label: "≥80 anos" },
  ],
  shock: [
    { value: "none", label: "Sem choque (FC <100 e PAS ≥100)" },
    { value: "tachycardia", label: "Taquicardia (FC ≥100 e PAS ≥100)" },
    { value: "hypotension", label: "Hipotensão (PAS <100)" },
  ],
  comorbidity: [
    { value: "none", label: "Sem comorbidade maior" },
    { value: "cardiac-or-major", label: "Insuficiência cardíaca, DAC ou comorbidade maior" },
    {
      value: "renal-liver-metastatic",
      label: "Insuficiência renal/hepática ou malignidade disseminada",
    },
  ],
  diagnosis: [
    {
      value: "mallory-no-lesion",
      label: "Mallory-Weiss; ou nenhuma lesão e nenhum estigma recente",
    },
    { value: "other", label: "Outro diagnóstico" },
    { value: "upper-gi-malignancy", label: "Malignidade do TGI alto" },
  ],
  stigmata: [
    { value: "none-dark-spot", label: "Nenhum ou mancha escura" },
    {
      value: "major",
      label: "Sangue, coágulo aderido, vaso visível ou vaso com sangramento em jato",
    },
  ],
} as const;

export function buildRockallInput(form: RockallFormInput): RockallInput | null {
  if (
    form.adultStatus !== "yes" ||
    form.age === "" ||
    form.shock === "" ||
    form.comorbidity === ""
  ) {
    return null;
  }

  const base = {
    isAdult: true as const,
    age: form.age,
    shock: form.shock,
    comorbidity: form.comorbidity,
  };

  if (form.phase === "pre-endoscopy") return { ...base, phase: form.phase };
  if (form.diagnosis === "" || form.stigmata === "") return null;

  return {
    ...base,
    phase: form.phase,
    diagnosis: form.diagnosis,
    stigmata: form.stigmata,
  };
}
