import type { RichTextContent } from "@pluma/contracts/consultation";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import type { JsonValue } from "@pluma/contracts/shared";
import { formatAge, formatCpf, formatDate } from "@pluma/shared/patient-display";
import type { ClinicalEditorVariable } from "../components/clinical-editor";
import type { Patient } from "../features/patient-detail/types";

export const CLINICAL_TEMPLATE_VARIABLES = [
  { key: "paciente.nome", label: "Nome do paciente" },
  { key: "paciente.idade", label: "Idade do paciente" },
  { key: "paciente.nascimento", label: "Data de nascimento" },
  { key: "paciente.cpf", label: "CPF do paciente" },
  { key: "data", label: "Data clínica" },
  { key: "profissional", label: "Profissional" },
  { key: "crm", label: "CRM / UF" },
  { key: "alergias", label: "Alergias ativas" },
  { key: "problemas", label: "Problemas ativos" },
] as const satisfies readonly ClinicalEditorVariable[];

interface ClinicalVariableContext {
  patient: Patient;
  safetyEntries?: readonly PatientSafetyEntry[];
  consultationDate?: string;
  clinician?: { name?: string | null; crm?: string | null } | null;
}

const localDate = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" });

export function buildClinicalVariableMap({
  patient,
  safetyEntries = [],
  consultationDate,
  clinician,
}: ClinicalVariableContext): Record<string, string> {
  const age = patient.dateOfBirth ? formatAge(patient.dateOfBirth) : Number.NaN;
  const activeEntries = safetyEntries.filter(
    (entry) => entry.patientId === patient.id && entry.status === "active",
  );
  const activeLabels = (category: "allergy" | "problem") =>
    activeEntries
      .filter((entry) => entry.category === category)
      .map((entry) => entry.label.trim())
      .filter(Boolean)
      .join(", ");

  return {
    "paciente.nome": patient.fullName.trim(),
    "paciente.idade": Number.isFinite(age) ? age + (age === 1 ? " ano" : " anos") : "",
    "paciente.nascimento": formatDate(patient.dateOfBirth),
    "paciente.cpf": formatCpf(patient.documentId),
    data: consultationDate?.trim() ? formatDate(consultationDate.trim()) : localDate.format(),
    profissional: clinician?.name?.trim() ?? "",
    crm: clinician?.crm?.trim() ?? "",
    alergias: activeLabels("allergy") || "Sem alergias registradas",
    problemas: activeLabels("problem") || "Sem problemas ativos registrados",
  };
}

export function buildClinicalEditorVariables(
  ctx: ClinicalVariableContext,
): ClinicalEditorVariable[] {
  const values = buildClinicalVariableMap(ctx);
  return CLINICAL_TEMPLATE_VARIABLES.map((variable) => ({
    ...variable,
    value: values[variable.key] ?? "",
  }));
}

export function resolveTemplateVariables(
  content: RichTextContent,
  values: Record<string, string>,
): RichTextContent {
  const resolveText = (text: string) =>
    text.replace(/\{\{\s*([^{}]+?)\s*\}\}/gu, (token: string, key: string) =>
      Object.hasOwn(values, key) ? (values[key] ?? token) : token,
    );

  const resolveNode = (node: JsonValue): JsonValue[] => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return [node];
    if (node.type === "text" && typeof node.text === "string") {
      const text = resolveText(node.text);
      return text ? [{ ...node, text }] : [];
    }
    return Array.isArray(node.content)
      ? [{ ...node, content: node.content.flatMap(resolveNode) }]
      : [node];
  };

  return {
    ...content,
    ...(content.type === "text" && typeof content.text === "string"
      ? { text: resolveText(content.text) }
      : {}),
    ...(content.content ? { content: content.content.flatMap(resolveNode) } : {}),
  };
}
