import { listClinicalRecords } from "@pluma/projections/record";
import { examOccurrenceId } from "@pluma/projections/exam-tracking";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import {
  examOrderStatusLabels,
  type ExamOrderCommand,
  type ExamOrderEvidence,
  type ExamOrderItem,
  type ExamOrderItemView,
  type ExamOrderList,
} from "@pluma/contracts/clinical/exam-order-tracking";
import type { PendingItem } from "@pluma/contracts/clinical/workspace-ops";
import { roleHasPermission } from "@pluma/contracts/permissions";
import type { PatientDocument } from "@pluma/contracts/patient-document";
import { AppError } from "@pluma/shared/errors";
import { hasVaultSession, readLocalAuthStateReadonly } from "../auth/local-auth";
import type { ClinicalContext } from "./context";

function invalid(message: string): never {
  throw new AppError(message, 409);
}
function validFile(d: PatientDocument) {
  return (
    !d.signedPdf &&
    d.mimeType !== "application/pkcs7-signature" &&
    (d.documentType === "exam_result" || d.documentType === "report" || d.documentType === "image")
  );
}
function key(e: ExamOrderEvidence) {
  return e.kind + ":" + e.id;
}
const sameEvidence = (a: readonly ExamOrderEvidence[], b: readonly ExamOrderEvidence[]) =>
  a.length === b.length &&
  a.every(
    (e, i) => e.kind === b[i]?.kind && e.id === b[i]?.id && e.sourceHead === b[i]?.sourceHead,
  );

export function trackExamIssue(
  ctx: ClinicalContext,
  order: ClinicalRecord<"examRequest">,
  enable?: { requestId: string; expectedSourceHead: string },
) {
  const { entity } = order;
  const source = ctx.clinicalSourceFact(order);
  if (entity.requestedExams.length > 256) invalid("Divida o pedido em até 256 exames por emissão.");
  // Independent first writes have no common stream ancestor. Only the device owning
  // this exact historical revision can start its missing tracking streams.
  const canStart = !enable || ctx.vault.factDeviceId(source.factId) === ctx.vault.deviceId;
  entity.requestedExams.forEach((label, occurrence) => {
    const id = examOccurrenceId(entity.id, source.head, occurrence);
    const previous = ctx.find("examOrderItem", id);
    if (previous) {
      if (
        previous.entity.issuedSourceHead !== source.head ||
        previous.entity.orderId !== entity.id ||
        previous.entity.occurrence !== occurrence
      )
        invalid("Identidade de acompanhamento divergente.");
      return;
    }
    if (!canStart)
      invalid(
        "Inicie o acompanhamento no dispositivo que registrou esta versão do pedido e sincronize os dados.",
      );
    const now = ctx.now();
    const item: ExamOrderItem = {
      id,
      patientId: entity.patientId,
      consultationId: entity.consultationId,
      orderId: entity.id,
      issuedSourceHead: source.head,
      occurrence,
      label,
      createdAt: now,
      updatedAt: now,
      createdByUserId: ctx.actor.id,
      assigneeUserId: ctx.actor.id,
      dueAt: null,
      receipt: "awaiting",
      evidence: [],
      review: null,
      cancellation: null,
    };
    ctx.save(
      "examOrderItem",
      id,
      item,
      {
        orderId: entity.id,
        head: enable ? enable.expectedSourceHead : source.head,
        occurrence,
        enable: enable ?? null,
      },
      {
        reason: "Acompanhamento de exame iniciado",
        ...(enable && occurrence === 0 ? { requestId: enable.requestId } : {}),
      },
    );
  });
}

function viewReader(ctx: ClinicalContext) {
  const orderCache = new Map<string, ClinicalRecord<"examRequest"> | null>();
  const orderClinicalHead = new Map<string, string>();
  const evidenceCache = new Map<string, string | null>();
  const conflicts = new Map<string, boolean>();
  const conflicted = (id: string) => {
    if (!conflicts.has(id)) conflicts.set(id, Boolean(ctx.vault.readStreamConflict(id)));
    return conflicts.get(id) === true;
  };
  const clinicalHead = (order: ClinicalRecord<"examRequest">) => {
    let head = orderClinicalHead.get(order.streamId);
    if (head === undefined) {
      head = ctx.clinicalSourceHead(order);
      orderClinicalHead.set(order.streamId, head);
    }
    return head;
  };
  return (record: ClinicalRecord<"examOrderItem">): ExamOrderItemView => {
    const item = record.entity;
    if (!orderCache.has(item.orderId))
      orderCache.set(item.orderId, ctx.find("examRequest", item.orderId));
    const order = orderCache.get(item.orderId);
    const conflict =
      conflicted(record.streamId) ||
      conflicted(item.patientId) ||
      !order ||
      order.deleted ||
      conflicted(order.streamId);
    const changed = item.evidence.some((e) => {
      const k = JSON.stringify([item.patientId, key(e)]);
      if (!evidenceCache.has(k)) {
        const current = ctx.find(e.kind, e.id);
        evidenceCache.set(
          k,
          current &&
            !current.deleted &&
            current.entity.patientId === item.patientId &&
            !conflicted(current.streamId)
            ? current.revision.head
            : null,
        );
      }
      return evidenceCache.get(k) !== e.sourceHead;
    });
    const freshReview =
      item.review &&
      item.review.receipt === item.receipt &&
      sameEvidence(item.review.resultHeads, item.evidence);
    const trackingStatus = conflict
      ? "needs_review"
      : (item.cancellation?.kind ??
        (changed
          ? "needs_review"
          : freshReview
            ? "reviewed"
            : item.receipt === "complete"
              ? "awaiting_review"
              : item.receipt === "partial"
                ? "partial_result"
                : "awaiting_result"));
    return {
      ...item,
      sourceHead: record.revision.head,
      priorIssue: order ? clinicalHead(order) !== item.issuedSourceHead : true,
      trackingStatus,
      conflict,
      open:
        conflict ||
        (!item.cancellation &&
          (changed || !freshReview || !item.review?.completed || item.receipt !== "complete")),
    };
  };
}

export function examTrackingItems(ctx: ClinicalContext, patientId?: string) {
  return listClinicalRecords(ctx.vault, "examOrderItem", patientId).map(viewReader(ctx));
}

export function examTrackingPending(ctx: ClinicalContext, patientId?: string): PendingItem[] {
  return examTrackingItems(ctx, patientId).map((item) => {
    return {
      id: item.id,
      title: item.label,
      description: [
        examOrderStatusLabels[item.trackingStatus],
        item.priorIssue ? "Revisão anterior do pedido" : null,
        "Item " + (item.occurrence + 1) + " do pedido",
      ]
        .filter(Boolean)
        .join(" · "),
      origin: {
        kind: "examOrderItem",
        orderId: item.orderId,
        itemId: item.id,
        issuedSourceHead: item.issuedSourceHead,
      },
      trackingStatus: item.trackingStatus,
      area: "clinical",
      status: item.open ? "open" : "done",
      priority: "medium",
      assigneeUserId: item.assigneeUserId,
      patientId: item.patientId,
      consultationId: item.consultationId,
      dueAt: item.dueAt,
      createdByUserId: item.createdByUserId,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  });
}

export class NativeExamTracking {
  constructor(
    private readonly ctx: ClinicalContext,
    private readonly sessionId?: string,
  ) {}
  private human() {
    this.ctx.writePermission();
    if (!this.sessionId || !hasVaultSession(this.ctx.vault, this.sessionId, this.ctx.actor.id))
      throw new AppError("Sessão clínica autenticada necessária.", 401);
  }
  private assignees() {
    return readLocalAuthStateReadonly(this.ctx.vault)
      .state.users.filter((u) => roleHasPermission(u.role, "clinical:write"))
      .map(({ id, name }) => ({ id, name }));
  }
  list(patientId: string): ExamOrderList {
    const ctx = this.ctx;
    ctx.patient(patientId);
    const candidates: ExamOrderList["candidates"][number][] = [];
    for (const record of ctx.list("labResult", patientId)) {
      if (ctx.vault.readStreamConflict(record.streamId)) continue;
      const lab = record.entity,
        source = lab.ocrSource?.evidence.sourceId;
      candidates.push({
        kind: "labResult",
        id: lab.id,
        sourceHead: record.revision.head,
        label: lab.analyte,
        measurement: { value: lab.value, unit: lab.unit },
        occurredAt: lab.measuredAt,
        ...(source ? { archivedOriginId: source } : {}),
      });
    }
    for (const record of ctx.list("patientDocument", patientId)) {
      if (!validFile(record.entity) || ctx.vault.readStreamConflict(record.streamId)) continue;
      candidates.push({
        kind: "patientDocument",
        id: record.entity.id,
        sourceHead: record.revision.head,
        label: record.entity.title + " (" + record.entity.fileName + ")",
        occurredAt: record.entity.createdAt,
      });
    }
    const items = examTrackingItems(ctx, patientId);
    const tracked = new Set(items.map((item) => item.issuedSourceHead));
    const historical = ctx
      .list("examRequest", patientId)
      .map((order) => ({ order, source: ctx.clinicalSourceFact(order) }))
      .filter(({ source }) => !tracked.has(source.head));
    const patientConflict =
      historical.length > 0 && Boolean(ctx.vault.readStreamConflict(patientId));
    return {
      items,
      activation: Object.fromEntries(
        historical.map(
          ({ order: r, source }) =>
            [
              r.revision.head,
              patientConflict || ctx.vault.readStreamConflict(r.streamId)
                ? "conflict"
                : ctx.vault.factDeviceId(source.factId) === ctx.vault.deviceId
                  ? "ready"
                  : "original_device",
            ] as const,
        ),
      ),
      candidates,
      assignees: this.assignees(),
      visits: ctx
        .list("consultation", patientId)
        .filter((r) => !ctx.vault.readStreamConflict(r.streamId))
        .map((r) => ({ id: r.entityId, startedAt: r.entity.startedAt })),
    };
  }
  enable(
    patientId: string,
    orderId: string,
    input: { requestId: string; expectedSourceHead: string },
  ) {
    this.human();
    const ctx = this.ctx,
      order = ctx.require("examRequest", orderId);
    if (order.entity.patientId !== patientId) throw new AppError("Pedido não encontrado.", 404);
    const intent = { orderId, head: input.expectedSourceHead, occurrence: 0, enable: input };
    // An acknowledged activation remains the same operation after its order is amended.
    if (ctx.replay("examOrderItem", input.requestId, intent)) return { ok: true };
    if (ctx.vault.readStreamConflict(order.streamId) || ctx.vault.readStreamConflict(patientId))
      invalid("Resolva primeiro o conflito do pedido ou paciente.");
    ctx.expected(order.revision.head, input.expectedSourceHead);
    trackExamIssue(ctx, order, input);
    return { ok: true };
  }
  private currentEvidence(patientId: string, selected: readonly ExamOrderEvidence[]) {
    const keys = new Set(selected.map(key));
    if (keys.size !== selected.length) invalid("Evidência duplicada.");
    for (const e of selected) {
      const r = this.ctx.require(e.kind, e.id);
      if (r.entity.patientId !== patientId || this.ctx.vault.readStreamConflict(r.streamId))
        invalid("Evidência indisponível neste paciente ou em conflito.");
      this.ctx.expected(r.revision.head, e.sourceHead);
      if ("documentType" in r.entity && !validFile(r.entity))
        invalid("O arquivo não é um laudo de exame.");
      if ("analyte" in r.entity && r.entity.ocrSource) {
        const source = r.entity.ocrSource.evidence.sourceId;
        if (!source || !selected.some((doc) => doc.kind === "patientDocument" && doc.id === source))
          invalid("Selecione também o laudo original da transcrição.");
      }
    }
  }
  command(patientId: string, itemId: string, command: ExamOrderCommand) {
    this.human();
    const ctx = this.ctx,
      record = ctx.require("examOrderItem", itemId),
      item = record.entity;
    if (item.patientId !== patientId)
      throw new AppError("Item não encontrado neste paciente.", 404);
    const intent = { patientId, itemId, command };
    const replay = ctx.replay("examOrderItem", command.requestId, intent);
    if (replay) return { ok: true };
    ctx.expected(record.revision.head, command.expectedSourceHead);
    const current = viewReader(ctx)(record);
    if (current.conflict || item.cancellation)
      invalid("Item cancelado, substituído ou com conflito pendente.");
    const now = ctx.now(item.updatedAt),
      actor = ctx.actor.id;
    let update: Partial<ExamOrderItem>, reason: string;
    switch (command.kind) {
      case "assign":
        if (
          command.assigneeUserId &&
          !this.assignees().some((u) => u.id === command.assigneeUserId)
        )
          invalid("Responsável clínico inválido.");
        update = { assigneeUserId: command.assigneeUserId, dueAt: command.dueAt };
        reason = "Responsável ou prazo atualizado";
        break;
      case "receive":
        if ((command.evidence.length === 0) !== (command.receipt === "awaiting"))
          invalid("O recebimento exige ao menos um resultado.");
        this.currentEvidence(patientId, command.evidence);
        update = { receipt: command.receipt, evidence: command.evidence, review: null };
        reason = command.reason;
        break;
      case "review": {
        if (
          command.receipt === "awaiting" ||
          command.receipt !== item.receipt ||
          !item.evidence.length ||
          !sameEvidence(item.evidence, command.evidence)
        )
          invalid("Revise exatamente os resultados recebidos.");
        if (command.completed && command.receipt !== "complete")
          invalid("O painel parcial ainda está pendente.");
        this.currentEvidence(patientId, command.evidence);
        if (command.returnConsultationId) {
          const visit = ctx.require("consultation", command.returnConsultationId);
          if (
            visit.entity.patientId !== patientId ||
            visit.entityId === item.consultationId ||
            Date.parse(visit.entity.startedAt) < Date.parse(item.createdAt) ||
            ctx.vault.readStreamConflict(visit.streamId)
          )
            invalid("Escolha um atendimento de retorno posterior do mesmo paciente.");
        }
        update = {
          review: {
            resultHeads: item.evidence,
            receipt: item.receipt,
            reviewedAt: now,
            reviewedByUserId: actor,
            note: command.note,
            completed: command.completed,
            returnConsultationId: command.returnConsultationId,
          },
        };
        reason = command.note;
        break;
      }
      case "cancelled":
      case "superseded":
        if (command.kind === "superseded" && !current.priorIssue)
          invalid("Esta é a versão atual do pedido; não há revisão posterior para substituí-la.");
        update = {
          cancellation: { at: now, byUserId: actor, reason: command.reason, kind: command.kind },
        };
        reason = command.reason;
        break;
    }
    ctx.save("examOrderItem", itemId, { ...item, ...update, updatedAt: now }, intent, {
      reason,
      requestId: command.requestId,
    });
    return { ok: true };
  }
}
