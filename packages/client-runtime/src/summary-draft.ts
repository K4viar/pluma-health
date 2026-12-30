import type { ClinicalSummary } from "@pluma/contracts/clinical-summary";
export const summaryFields = [
  ["activeProblems", "Problemas ativos"],
  ["allergies", "História de alergias"],
  ["currentMedications", "Medicações em uso"],
  ["relevantHistory", "Histórico relevante"],
  ["importantNotes", "Observações importantes"],
] as const;
type SummaryField = (typeof summaryFields)[number][0];
export type SummaryDraft = {
  base: ClinicalSummary;
  fields: Partial<Pick<ClinicalSummary, SummaryField>>;
};
export function editSummaryField(
  current: SummaryDraft | null,
  summary: ClinicalSummary,
  field: SummaryField,
  value: string,
): SummaryDraft | null {
  const base = current?.base ?? summary;
  const fields = { ...current?.fields };
  if (base[field] === value) delete fields[field];
  else fields[field] = value;
  return Object.keys(fields).length ? { base, fields } : null;
}
export function rebaseSummary(
  current: SummaryDraft,
  summary: ClinicalSummary,
): SummaryDraft | null {
  const fields = { ...current.fields };
  for (const [key] of summaryFields) if (fields[key] === summary[key]) delete fields[key];
  return Object.keys(fields).length ? { base: summary, fields } : null;
}
export function summaryConflicts(current: SummaryDraft, summary: ClinicalSummary) {
  return summaryFields.flatMap(([key, label]) =>
    current.fields[key] !== undefined &&
    current.base[key] !== summary[key] &&
    current.fields[key] !== summary[key]
      ? [label + " (versão salva): " + (summary[key] || "Sem relato.")]
      : [],
  );
}
