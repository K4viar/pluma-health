import type {
  PatientSafetyEntryView,
  UpdatePatientSafetyEntryInput,
} from "@pluma/contracts/patient-safety";
import { formatDateTime } from "@pluma/shared/patient-display";
import { Schema } from "effect";
import {
  carePlanCommandSchema,
  type CarePlanView,
  type CareSource,
} from "@pluma/contracts/clinical/care-plan";
import type { ReturnReview } from "@pluma/contracts/clinical/return-review";

export const careStatusLabels = {
  active: "Ativa",
  achieved: "Atingida",
  paused: "Pausada",
  cancelled: "Cancelada",
  planned: "Planejada",
  in_progress: "Em andamento",
  completed: "Concluída",
  inactive: "Inativo",
  resolved: "Resolvido",
};
export const careStatusLabel = (key: string) =>
  Object.entries(careStatusLabels).find(([s]) => s === key)?.[1] ?? key;
export const careStatuses = {
  goal: ["active", "achieved", "paused", "cancelled"],
  intervention: ["planned", "in_progress", "completed", "paused", "cancelled"],
} as const;
export type CareKind = keyof typeof careStatuses;
export const careKindLabel = (kind: CareKind) => (kind === "goal" ? "Meta" : "Intervenção");
export const careFields = [
  ["title", "Título", 200],
  ["purpose", "Finalidade", 500],
  ["plan", "Plano", 2000],
  ["start", "Início efetivo", 10],
  ["end", "Término efetivo", 10],
  ["target", "Data-alvo", 10],
  ["notes", "Observações", 500],
  ["reason", "Motivo da alteração", 1000],
] as const;
export function careDraft(
  view: CarePlanView,
  kind: CareKind,
  id: string | null,
  newId: () => string,
) {
  if (view.conflicted) throw new Error("Resolva a divergência antes de editar.");
  const row = (kind === "goal" ? view.goals : view.interventions).find((r) => r.id === id);
  if (id !== null && !row) throw new Error("Este item não está mais disponível.");
  const source: CareSource = row?.course?.source ?? { kind: "manual", basis: "not_specified" };
  return {
    requestId: newId(),
    expectedProfileHead: view.profileHead,
    expectedProfileUpdatedAt: view.profileUpdatedAt,
    kind,
    id: row?.id ?? newId(),
    operation: row ? ("update" as const) : ("create" as const),
    title: row?.title ?? "",
    status: row?.status ?? careStatuses[kind][0],
    notes: row?.notes ?? "",
    source,
    purpose: row?.course?.purpose ?? "",
    plan: row?.course?.plan ?? "",
    target: row?.targetDate ?? "",
    start: row?.course?.effectiveStartDate ?? "",
    end: row?.course?.effectiveEndDate ?? "",
    reason: "",
    goalId: row && "goalId" in row ? row.goalId : null,
    problemId: row && "problemId" in row ? row.problemId : null,
  };
}
export type CareDraft = ReturnType<typeof careDraft>;
export function careCommand(draft: CareDraft) {
  const {
    requestId,
    expectedProfileHead,
    expectedProfileUpdatedAt,
    kind,
    operation,
    reason,
    id,
    title,
    status,
    notes,
    target,
    source,
    purpose,
    plan,
    start,
    end,
    goalId,
    problemId,
  } = draft;
  const result = Schema.decodeUnknownResult(carePlanCommandSchema)({
    requestId,
    expectedProfileHead,
    expectedProfileUpdatedAt,
    confirmed: true,
    changes: [
      {
        kind,
        operation,
        reason,
        item: {
          id,
          title,
          status,
          notes,
          targetDate: target || null,
          course: {
            source,
            purpose,
            plan,
            effectiveStartDate: start || null,
            effectiveEndDate: end || null,
          },
          ...(kind === "intervention" && { goalId, problemId }),
        },
      },
    ],
  });
  if (result._tag === "Failure")
    throw new Error(
      "Confira o título, as datas e o motivo da alteração (ao menos cinco caracteres).",
    );
  return result.success;
}
const clinical = (r: NonNullable<ReturnReview["changes"][number]["after"]>) =>
  [r.title, careStatusLabel(r.status), ...r.details].join(" · ");

export function returnSections(view: ReturnReview) {
  const labels = {
    problem: "Problema",
    medication: "Medicação",
    goal: "Meta",
    intervention: "Intervenção",
  };
  return [
    {
      title: "Consulta anterior",
      rows: [
        view.previous
          ? formatDateTime(view.previous.completedAt) +
            " · Plano registrado: " +
            (view.previous.plan || "não informado")
          : "Sem consulta anterior concluída para comparar.",
      ],
    },
    {
      title: "Mudanças registradas após a consulta anterior",
      rows: view.changes.length
        ? view.changes.map(
            (r) =>
              labels[r.kind] +
              ": " +
              (r.before ? clinical(r.before) : "Não registrado") +
              " → " +
              (r.after ? clinical(r.after) : "Removido do registro") +
              " · " +
              r.reason +
              " · " +
              formatDateTime(r.recordedAt),
          )
        : [
            view.previous
              ? "Nenhuma mudança documentada no período."
              : "Sem comparação disponível.",
          ],
    },
    {
      title: "Problemas e medicações registrados",
      rows: view.safety.entries
        .filter((e) => e.category === "problem" || e.category === "medication")
        .map((e) =>
          [e.label, careStatusLabel(e.status), e.course?.purpose, e.course?.plan]
            .filter(Boolean)
            .join(" · "),
        ),
    },
    {
      title: "Metas e intervenções atuais",
      rows: [...view.carePlan.goals, ...view.carePlan.interventions].map((e) =>
        [e.title, careStatusLabel(e.status), e.course?.plan].filter(Boolean).join(" · "),
      ),
    },
    {
      title: "Pendências abertas",
      rows: view.pending.map((e) =>
        [e.title, e.description, e.dueAt && "Prazo: " + e.dueAt.slice(0, 10)]
          .filter(Boolean)
          .join(" · "),
      ),
    },
  ];
}

export const courseFields = [
  ["purpose", "Finalidade", 500],
  ["plan", "Plano", 2000],
  ["start", "Início efetivo", 10],
  ["end", "Término efetivo", 10],
  ["reason", "Motivo", 1000],
] as const;
export const courseSourceOptions = [
  ["not_specified", "Origem não especificada"],
  ["clinician_observation", "Observação profissional"],
  ["patient_report", "Relato do paciente"],
  ["reviewed_history", "Histórico revisado"],
] as const;
export function beginSafetyCourse(row: PatientSafetyEntryView, newId: () => string) {
  if (!row.sourceHead || row.conflicted)
    throw new Error("Atualize o registro antes de revisar a evolução.");
  const source: CareSource = row.course?.source ?? { kind: "manual", basis: "not_specified" };
  return {
    id: row.id,
    head: row.sourceHead,
    expectedUpdatedAt: row.updatedAt,
    requestId: newId(),
    status: row.status,
    purpose: row.course?.purpose ?? "",
    plan: row.course?.plan ?? "",
    start: row.course?.effectiveStartDate ?? row.onsetDate ?? "",
    end: row.course?.effectiveEndDate ?? "",
    source,
    reason: "",
  };
}
export type CourseDraft = ReturnType<typeof beginSafetyCourse>;
export function safetyCourseCommand(d: CourseDraft): UpdatePatientSafetyEntryInput {
  return {
    requestId: d.requestId,
    expectedSourceHead: d.head,
    expectedUpdatedAt: d.expectedUpdatedAt,
    status: d.status,
    changeReason: d.reason,
    statusChangeReason: d.reason,
    course: {
      purpose: d.purpose,
      plan: d.plan,
      effectiveStartDate: d.start || null,
      effectiveEndDate: d.end || null,
      source: d.source,
    },
  };
}
