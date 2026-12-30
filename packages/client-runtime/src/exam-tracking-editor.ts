import {
  examOrderStatusLabels,
  type ExamOrderCommand,
  type ExamOrderEvidence,
  type ExamOrderItemView,
  type ExamOrderList,
} from "@pluma/contracts/clinical/exam-order-tracking";
import { labAnalyteLabel, labValueLabel, labCollectionDateLabel } from "./lab-review";

type Candidate = ExamOrderList["candidates"][number];
const ref = (e: ExamOrderEvidence): ExamOrderEvidence => ({
  id: e.id,
  kind: e.kind,
  sourceHead: e.sourceHead,
});
export const evidenceKey = (e: ExamOrderEvidence) => [e.kind, e.id, e.sourceHead].join(":");
export function candidateLabel(c: Candidate) {
  return [
    c.measurement
      ? labAnalyteLabel(c.label) + ": " + labValueLabel(c.measurement.value, c.measurement.unit)
      : "Laudo: " + c.label,
    labCollectionDateLabel(c.occurredAt),
    c.id.slice(0, 8),
  ].join(" · ");
}
export function itemStatus(i: ExamOrderItemView) {
  return [
    examOrderStatusLabels[i.trackingStatus],
    i.receipt === "partial" ? "Recebimento parcial" : null,
    i.open ? "Pendente" : "Encerrado",
    i.priorIssue ? "Versão anterior do pedido" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
export const initialTrackingForm = (i: ExamOrderItemView) => ({
  evidence: [...i.evidence],
  note: "",
  assignee: i.assigneeUserId ?? "",
  due: i.dueAt ?? "",
  visit: i.review?.returnConsultationId ?? "",
});
export type TrackingForm = ReturnType<typeof initialTrackingForm>;
export function switchEvidence(form: TrackingForm, c: ExamOrderEvidence) {
  const current = form.evidence.some((e) => evidenceKey(e) === evidenceKey(c));
  return {
    ...form,
    evidence: current
      ? form.evidence.filter((e) => evidenceKey(e) !== evidenceKey(c))
      : [...form.evidence.filter((e) => !(e.kind === c.kind && e.id === c.id)), ref(c)],
  };
}
export function reviewSourceMatches(i: ExamOrderItemView, data: ExamOrderList) {
  const available = new Set(data.candidates.map(evidenceKey));
  return i.evidence.length > 0 && i.evidence.every((e) => available.has(evidenceKey(e)));
}
export type TrackingAction =
  | "assign"
  | "awaiting"
  | "partial"
  | "complete"
  | "review_open"
  | "review_done"
  | "cancelled"
  | "superseded";
export function makeTrackingCommand(
  i: ExamOrderItemView,
  f: TrackingForm,
  action: TrackingAction,
  requestId: string,
): ExamOrderCommand {
  const common = { requestId, expectedSourceHead: i.sourceHead };
  switch (action) {
    case "assign": {
      if (
        f.due &&
        (!/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u.test(f.due) ||
          !Number.isFinite(Date.parse(f.due)))
      )
        throw new Error("Informe o prazo com data, hora e fuso (ou deixe em branco).");
      return {
        ...common,
        kind: "assign",
        assigneeUserId: f.assignee || null,
        dueAt: f.due || null,
      };
    }
    case "awaiting":
    case "partial":
    case "complete":
      return { ...common, kind: "receive", receipt: action, evidence: f.evidence, reason: f.note };
    case "review_open":
    case "review_done":
      return {
        ...common,
        kind: "review",
        receipt: i.receipt,
        evidence: i.evidence,
        note: f.note,
        completed: action === "review_done",
        returnConsultationId: f.visit || null,
      };
    case "cancelled":
    case "superseded":
      return { ...common, kind: action, reason: f.note };
    default:
      throw new Error("Operação de acompanhamento inválida.");
  }
}
export function trackingActions(i: ExamOrderItemView, form: TrackingForm, data: ExamOrderList) {
  const selected = form.evidence.length > 0,
    noted = form.note.trim().length >= 3;
  const known = new Set(data.candidates.map(evidenceKey));
  const valid = form.evidence.every((e) => known.has(evidenceKey(e)));
  const reviewable =
    noted &&
    reviewSourceMatches(i, data) &&
    sameSelection(i.evidence, form.evidence) &&
    (!form.visit || eligibleReturnVisits(i, data).some((v) => v.id === form.visit));
  return [
    ["assign", "Salvar responsável e prazo", true],
    [
      "awaiting",
      "Retirar vínculos e voltar a aguardar",
      !selected && noted && i.evidence.length > 0,
    ],
    ["partial", "Registrar recebimento parcial", selected && valid && noted],
    ["complete", "Registrar recebimento completo", selected && valid && noted],
    ["review_open", "Registrar revisão e manter pendente", reviewable],
    ["review_done", "Confirmar revisão e encerrar", reviewable && i.receipt === "complete"],
    ["cancelled", "Cancelar acompanhamento", noted],
    ["superseded", "Marcar como substituído", noted && i.priorIssue],
  ] as const;
}
function sameSelection(a: readonly ExamOrderEvidence[], b: readonly ExamOrderEvidence[]) {
  return a.length === b.length && a.every((e, i) => b[i] && evidenceKey(e) === evidenceKey(b[i]));
}
const eligibleReturnVisits = (i: ExamOrderItemView, data: ExamOrderList) =>
  data.visits.filter(
    (v) => v.id !== i.consultationId && Date.parse(v.startedAt) >= Date.parse(i.createdAt),
  );

export function trackingReturnSelection(i: ExamOrderItemView, data: ExamOrderList) {
  const existing = i.review?.returnConsultationId;
  const visits: Array<readonly [string, string]> = eligibleReturnVisits(i, data).map((v) => [
    v.id,
    labCollectionDateLabel(v.startedAt) + " · " + v.id.slice(0, 8),
  ]);
  const recorded = existing
    ? (visits.find(([id]) => id === existing)?.[1] ??
      "Atendimento indisponível · " + existing.slice(0, 8))
    : null;
  if (existing && recorded && !visits.some(([id]) => id === existing))
    visits.push([existing, recorded]);
  return {
    recorded,
    options: [
      ["", existing ? "Retirar o vínculo com o retorno" : "Não vincular atendimento"] as const,
      ...visits,
    ],
  };
}

/** Null means that this device can start the exact untracked version. */
export function startTrackingNotice(data: ExamOrderList, head: string | undefined) {
  const status = head && data.activation?.[head];
  switch (status) {
    case "ready":
      return null;
    case "conflict":
      return "Resolva o conflito do prontuário antes de iniciar o acompanhamento.";
    case "original_device":
      return "Inicie o acompanhamento no dispositivo que registrou esta versão do pedido e sincronize os dados.";
    default:
      return "Recarregue o prontuário em um aplicativo atualizado para verificar se o acompanhamento pode ser iniciado.";
  }
}
