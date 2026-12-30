import type { ClinicalFormDraftType, Consultation } from "@pluma/contracts/consultation";
import type { JsonValue } from "@pluma/contracts/shared";
import { richTextToPlainText } from "@pluma/shared/rich-text";
import type { createConsultationOperations } from "./consultations";

type Reader = Pick<
  ReturnType<typeof createConsultationOperations>,
  "getEncounterDraft" | "getClinicalFormDraft"
>;
const labels = {
  prescription: "Receita",
  examRequest: "Solicitação de exames",
  medicalCertificate: "Atestado",
  vitals: "Sinais vitais",
} as const satisfies Record<ClinicalFormDraftType, string>;
const fieldNames: Record<string, string> = {
  medicationName: "Medicamento",
  dosage: "Dose",
  route: "Via",
  frequency: "Frequência",
  duration: "Duração",
  quantity: "Quantidade",
  instructions: "Orientações",
  notes: "Observações",
  exams: "Exames",
  clinicalIndication: "Indicação",
  outsideEncounterReason: "Motivo fora de atendimento",
  body: "Texto",
  certificateType: "Tipo de atestado",
  startDate: "Início",
  durationDays: "Dias",
  bloodPressure: "Pressão arterial",
  heartRateBpm: "Frequência cardíaca (bpm)",
  respiratoryRateBpm: "Frequência respiratória (irpm)",
  weightKg: "Peso (kg)",
  heightCm: "Altura (cm)",
  temperatureC: "Temperatura (°C)",
  oxygenSaturationPercent: "Saturação de oxigênio (%)",
};
const ignored = new Set([
  "requestId",
  "patientId",
  "consultationId",
  "recordConsultationId",
  "editingId",
  "editingUpdatedAt",
  "draftId",
  "copiedFrom",
  "activeMedicationIndex",
  "warningOverride",
]);
function draftText(payload: Record<string, JsonValue>): string {
  const lines: string[] = [];
  const visit = (key: string, value: JsonValue) => {
    if (ignored.has(key) || value === null || value === "") return;
    if (Array.isArray(value)) {
      value.forEach((entry, index) => {
        if (key === "medications") lines.push("Medicamento " + (index + 1));
        visit("", entry);
      });
    } else if (typeof value === "object") {
      for (const [field, item] of Object.entries(value)) visit(field, item);
    } else lines.push((key ? (fieldNames[key] ?? key) + ": " : "") + String(value));
  };
  for (const [key, value] of Object.entries(payload)) visit(key, value);
  return lines.join("\n") || "Rascunho sem campos preenchidos.";
}
export async function readClosedPrivateDrafts(
  api: Reader,
  encounter: Consultation,
  author: string,
  current: () => boolean,
) {
  if (encounter.status !== "completed" || !current())
    throw new Error("O contexto do atendimento mudou.");
  const verify = (
    result: { consultationId: string; patientId: string; authorUserId: string } | null,
  ) => {
    if (
      !current() ||
      (result &&
        (result.consultationId !== encounter.id ||
          result.patientId !== encounter.patientId ||
          result.authorUserId !== author))
    )
      throw new Error("Não foi possível verificar o contexto dos rascunhos.");
  };
  const [note, forms] = await Promise.all([
    api.getEncounterDraft(encounter.id),
    Promise.all(
      (["prescription", "examRequest", "medicalCertificate", "vitals"] as const).map(
        async (key) => {
          const { draft } = await api.getClinicalFormDraft(encounter.id, key);
          verify(draft);
          if (!draft) return [];
          if (draft.formType !== key) throw new Error("Tipo de rascunho inesperado.");
          return [{ title: labels[key], text: draftText(draft.payload) }];
        },
      ),
    ),
  ]);
  verify(note.draft);
  const n = note.draft;
  return [
    ...(n
      ? [
          {
            title: "Evolução",
            text: [
              n.title,
              n.consultationDate,
              n.reasonForEncounter,
              n.assessment,
              n.plan,
              richTextToPlainText(n.richTextContentJson),
            ]
              .filter(Boolean)
              .join("\n"),
          },
        ]
      : []),
    ...forms.flat(),
  ];
}
