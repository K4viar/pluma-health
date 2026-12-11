import { richTextToPlainText } from "@pluma/shared/rich-text";

export type RevisionDiffEntry = {
  key: string;
  label: string;
  before: string;
  after: string;
  changed: boolean;
};

const fieldLabels: Record<string, string> = {
  fullName: "Nome completo",
  dateOfBirth: "Data de nascimento",
  sexGender: "Sexo / gênero",
  documentId: "CPF",
  phone: "Telefone",
  email: "E-mail",
  address: "Endereço",
  notes: "Observações",
  activeProblems: "Problemas ativos",
  allergies: "Alergias",
  medications: "Medicamentos",
  relevantHistory: "História relevante",
  importantNotes: "Notas importantes",
  title: "Título",
  chiefComplaint: "Queixa principal",
  reasonForEncounter: "Motivo da consulta",
  consultationDate: "Data da consulta",
  assessment: "Avaliação",
  plan: "Conduta / Plano",
  clinicalNote: "Conteúdo clínico",
  content: "Conteúdo clínico",
  body: "Conteúdo clínico",
  backgroundContext: "Contexto clínico",
  clinicalReview: "Revisão clínica",
  pregnancy: "Gestação",
  lactation: "Amamentação",
  unstableCreatinine: "Creatinina instável",
  kidneyReplacementTherapy: "Terapia renal substitutiva",
  modality: "Modalidade de atendimento",
  startedAt: "Início do atendimento",
  completedAt: "Conclusão do atendimento",
  requestedExams: "Exames solicitados",
  clinicalIndication: "Indicação clínica",
  certificateType: "Tipo de atestado",
  startDate: "Data inicial",
  durationDays: "Duração (dias)",
  category: "Categoria",
  label: "Descrição",
  details: "Detalhes",
  status: "Status",
  severity: "Gravidade",
  onsetDate: "Data de início",
  resolvedAt: "Data de resolução",
  analyte: "Analito",
  value: "Valor",
  unit: "Unidade",
  measuredAt: "Data da medição",
  outsideEncounterReason: "Motivo fora de consulta",
  interactionWarnings: "Alertas de interação",
  warningAcknowledgementReason: "Justificativa para prosseguir com os alertas",
  warningAcknowledgedAt: "Data da confirmação dos alertas",
  dose: "Dose",
  dosage: "Dose",
  frequency: "Frequência",
  route: "Via de administração",
  duration: "Duração",
  quantity: "Quantidade",
  instructions: "Orientações",
  active: "Ativo",
};

const metadataKeys = new Set([
  "id",
  "patientId",
  "consultationId",
  "appointmentId",
  "templateId",
  "createdByUserId",
  "updatedByUserId",
  "yjsSnapshotBlobId",
  "signatureDigital",
  "createdAt",
  "updatedAt",
  "requestId",
  "revision",
  "version",
  "schemaVersion",
]);

const noteKeys = ["richTextContentJson", "noteJson", "contentJson", "contentHtml", "renderedHtml"];
const plainNoteKeys = ["clinicalNote", "content", "body"];
const medicationHeadingKeys = ["medicationName", "name", "dosage", "dose", "frequency"];
const htmlEntities: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

function fieldLabel(key: string): string {
  if (Object.hasOwn(fieldLabels, key)) return fieldLabels[key] ?? key;
  const words = key
    .replace(/([A-Z])([A-Z][a-z])/gu, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/[_-]+/gu, " ")
    .trim()
    .toLocaleLowerCase("pt-BR");
  return words.charAt(0).toLocaleUpperCase("pt-BR") + words.slice(1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stripHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, "")
    .replace(
      /<(\/?)([a-z][\w:-]*)(?:\s(?:"[^"]*"|'[^']*'|[^'">])*)?\/?>/giu,
      (_, closing: string, name: string) => {
        if (/^(?:br|hr)$/iu.test(name)) return "\n";
        if (closing && /^(?:p|div|h[1-6]|li|tr|pre|blockquote)$/iu.test(name)) return "\n";
        if (closing && /^(?:td|th)$/iu.test(name)) return " ";
        return "";
      },
    )
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, (entity: string, name: string) => {
      if (!name.startsWith("#")) {
        return Object.hasOwn(htmlEntities, name) ? (htmlEntities[name] ?? entity) : entity;
      }
      const hex = name[1]?.toLowerCase() === "x";
      const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff)
        ? String.fromCodePoint(point)
        : entity;
    })
    .trim();
}

function formatFields(record: Record<string, unknown>, omit: readonly string[] = []): string {
  return Object.entries(record)
    .filter(([key]) => !metadataKeys.has(key) && !omit.includes(key))
    .map(([key, value]) => {
      const text = formatValue(value, key);
      return text ? `${fieldLabel(key)}: ${text}` : "";
    })
    .filter(Boolean)
    .join("\n");
}

function formatMedication(value: unknown): string {
  if (!isRecord(value)) return formatValue(value);
  const name = formatValue(value.medicationName) || formatValue(value.name);
  if (!name) return formatFields(value);
  const dose = formatValue(value.dosage) || formatValue(value.dose);
  const schedule = [dose, formatValue(value.frequency)].filter(Boolean).join(" · ");
  const heading = schedule ? `${name} — ${schedule}` : name;
  const details = formatFields(value, medicationHeadingKeys);
  return details ? `${heading}\n${details}` : heading;
}

function formatValue(value: unknown, key?: string): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (Array.isArray(value)) {
    if (key === "medications") return value.map(formatMedication).filter(Boolean).join("\n");
    return value
      .map((item: unknown) => formatValue(item))
      .filter(Boolean)
      .join(value.some(isRecord) ? "\n" : ", ");
  }
  if (isRecord(value)) {
    return value.type === "doc" ? richTextToPlainText(value).trim() : formatFields(value);
  }
  return "";
}

function formatNote(value: unknown): string {
  return typeof value === "string" ? stripHtml(value) : formatValue(value);
}

function snapshotFields(snapshot: unknown): Map<string, string> {
  if (!isRecord(snapshot)) return new Map();
  if (snapshot.type === "doc") return new Map([["clinicalNote", formatValue(snapshot)]]);

  const fields = new Map<string, string>();
  for (const [key, value] of Object.entries(snapshot)) {
    if (metadataKeys.has(key) || noteKeys.includes(key)) continue;
    fields.set(key, plainNoteKeys.includes(key) ? formatNote(value) : formatValue(value, key));
  }

  const noteField = plainNoteKeys.find((key) => fields.has(key));
  if (noteField ? !fields.get(noteField) : noteKeys.some((key) => Object.hasOwn(snapshot, key))) {
    const note = noteKeys.map((key) => formatNote(snapshot[key])).find(Boolean);
    fields.set(noteField ?? "clinicalNote", note ?? "");
  }
  return fields;
}

export function buildRevisionDiff(
  previousSnapshot: unknown,
  nextSnapshot: unknown,
): RevisionDiffEntry[] {
  const previous = snapshotFields(previousSnapshot);
  const next = snapshotFields(nextSnapshot);
  return Array.from(new Set([...previous.keys(), ...next.keys()]), (key) => {
    const before = previous.get(key) ?? "";
    const after = next.get(key) ?? "";
    return {
      key,
      label: fieldLabel(key),
      before: before || "Sem registro",
      after: after || "Sem registro",
      changed: before !== after,
    };
  });
}
