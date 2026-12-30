import type { RichTextContent } from "@pluma/contracts/consultation";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import type { JsonValue } from "@pluma/contracts/shared";
import { formatCpf, formatDate } from "@pluma/shared/patient-display";
import { Schema } from "effect";
import { calendarDateSchema } from "@pluma/contracts/shared";
type ClinicalEditorVariable = { key: string; label: string; value?: string; source?: string };
const isDay = Schema.is(calendarDateSchema);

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

export interface ClinicalVariableContext {
  patient: {
    revision: { head: string };
    id: string;
    fullName: string;
    dateOfBirth: string;
    documentId: string;
  };
  safetyEntries?: readonly PatientSafetyEntry[];
  consultationDate?: string;
  clinician?: { name?: string | null; crm?: string | null } | null;
}

export function buildClinicalVariableMap({
  patient,
  safetyEntries = [],
  consultationDate,
  clinician,
}: ClinicalVariableContext): Record<string, string> {
  const birth = patient.dateOfBirth;
  const day = consultationDate?.slice(0, 10);
  const age =
    birth && day && isDay(day) && isDay(birth) && day >= birth
      ? Number(day.slice(0, 4)) - Number(birth.slice(0, 4)) - Number(day.slice(5) < birth.slice(5))
      : Number.NaN;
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
    data: day && isDay(day) ? formatDate(day) : "",
    profissional: clinician?.name?.trim() ?? "",
    crm: clinician?.crm?.trim() ?? "",
    alergias: activeLabels("allergy"),
    problemas: activeLabels("problem"),
  };
}

export function clinicalVariableSource(key: string) {
  if (key === "alergias" || key === "problemas") return "Lista de segurança deste paciente";
  if (key === "crm" || key === "profissional") return "Perfil do profissional";
  if (key === "data") return "Data da consulta";
  return key === "paciente.idade"
    ? "Nascimento no cadastro e data da consulta"
    : "Cadastro deste paciente";
}
export function buildClinicalEditorVariables(
  ctx: ClinicalVariableContext,
): ClinicalEditorVariable[] {
  const values = buildClinicalVariableMap(ctx);
  return CLINICAL_TEMPLATE_VARIABLES.map((variable) => ({
    ...variable,
    value: values[variable.key] ?? "",
    source: clinicalVariableSource(variable.key),
  }));
}

export function resolveTemplateVariables(
  content: RichTextContent,
  values: Record<string, string>,
): RichTextContent {
  const resolveText = (text: string) =>
    text.replace(/\{\{([^{}]+)\}\}/gu, (token: string, rawKey: string) => {
      const key = rawKey.trim();
      return key && Object.hasOwn(values, key) ? values[key] || token : token;
    });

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
