import { Schema } from "effect";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import { maskCpf } from "@pluma/clinical-domain/patient-import";
import {
  cancelReturnRequestInputSchema,
  createReturnRequestInputSchema,
  returnRequestListQuerySchema,
  returnRequestViewSchema,
  scheduleReturnRequestInputSchema,
  updateReturnRequestInputSchema,
  type ReturnAppointmentLinkState,
  type ReturnRequest,
  type ReturnRequestStatus,
  type ReturnRequestView,
} from "@pluma/contracts/clinical/return-request";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { readNativePatient } from "@pluma/projections/patient";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import type { NativeAgenda } from "./agenda";
import type { ClinicalContext } from "./context";
import { NativeScheduleConfig } from "./schedule-config";

function assertUnconflicted(context: ClinicalContext, streamId: string) {
  if (context.vault.readStreamConflict(streamId)) {
    throw new AppError("Conflito pendente de revisão neste registro.", 409);
  }
}

function resolveReturnRequestView(
  context: ClinicalContext,
  record: ClinicalRecord<"returnRequest">,
): ReturnRequestView {
  const entity = record.entity;
  const patient = readNativePatient(context.vault, entity.patientId);
  if (!patient) throw new AppError("Paciente da solicitação de retorno não encontrado.", 409);

  const appointmentRecord = entity.appointmentId
    ? context.find("appointment", entity.appointmentId)
    : null;

  let appointmentLinkState: ReturnAppointmentLinkState = "none";
  let appointmentSummary: ReturnRequestView["appointment"] = null;
  let effectiveStatus: ReturnRequestStatus = entity.status;

  if (entity.appointmentId) {
    if (!appointmentRecord) {
      appointmentLinkState = "missing";
    } else if (appointmentRecord.deleted) {
      appointmentLinkState = "trashed";
    } else {
      const appt = appointmentRecord.entity;
      appointmentLinkState = appt.status;
      appointmentSummary = {
        id: appt.id,
        startsAt: appt.startsAt,
        durationMinutes: appt.durationMinutes,
        status: appt.status,
        clinicianUserId: appt.clinicianUserId ?? null,
      };
    }

    if (entity.status === "scheduled") {
      if (appointmentLinkState === "completed") {
        effectiveStatus = "completed";
      } else if (appointmentLinkState === "scheduled" || appointmentLinkState === "in_progress") {
        effectiveStatus = "scheduled";
      } else {
        // A cancelled, missed, or trashed appointment leaves the clinical return unscheduled again.
        effectiveStatus = "requested";
      }
    }
  }

  return Schema.decodeUnknownSync(returnRequestViewSchema)({
    ...entity,
    patientName: patient.fullName,
    patientDateOfBirth: patient.dateOfBirth,
    patientCpfMasked: maskCpf(patient.documentId),
    effectiveStatus,
    appointmentLinkState,
    appointment: appointmentSummary,
  });
}

export function countPendingReturnRequests(
  context: ClinicalContext,
  archivedPatients: ReadonlySet<string>,
): number {
  let count = 0;
  for (const record of context.list("returnRequest")) {
    if (archivedPatients.has(record.entity.patientId)) continue;
    const view = resolveReturnRequestView(context, record);
    if (view.effectiveStatus === "requested") count++;
  }
  return count;
}

const statusOrder: Record<ReturnRequestStatus, number> = {
  requested: 0,
  scheduled: 1,
  completed: 2,
  cancelled: 3,
};

function compareReturnViews(a: ReturnRequestView, b: ReturnRequestView): number {
  const rank = statusOrder[a.effectiveStatus] - statusOrder[b.effectiveStatus];
  if (rank !== 0) return rank;
  if (a.effectiveStatus === "requested") {
    if (a.targetDate && b.targetDate && a.targetDate !== b.targetDate) {
      return a.targetDate.localeCompare(b.targetDate);
    }
    if (a.targetDate !== b.targetDate) return a.targetDate ? -1 : 1;
  }
  return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

export class NativeReturnRequests {
  constructor(
    private readonly context: ClinicalContext,
    private readonly agenda: NativeAgenda,
  ) {}

  list(rawQuery: unknown): ReturnRequestView[] {
    if (!roleHasPermission(this.context.actor.role, "records:read")) {
      throw new AppError("Permissão insuficiente.", 403);
    }
    const query = Schema.decodeUnknownSync(returnRequestListQuerySchema)(rawQuery);
    const archivedPatients = query.patientId
      ? null
      : new Set(
          this.context
            .list("patientExtended")
            .filter(({ entity }) => Boolean(entity.archivedAt))
            .map(({ entity }) => entity.patientId),
        );
    const records = this.context.list("returnRequest", query.patientId);
    const views: ReturnRequestView[] = [];
    for (const record of records) {
      if (archivedPatients?.has(record.entity.patientId)) continue;
      if (query.consultationId && record.entity.consultationId !== query.consultationId) continue;
      const view = resolveReturnRequestView(this.context, record);
      if (query.status && view.effectiveStatus !== query.status) continue;
      views.push(view);
    }
    return views.toSorted(compareReturnViews);
  }

  create(rawInput: unknown): ReturnRequestView {
    this.context.writePermission("returnRequest");
    const data = Schema.decodeUnknownSync(createReturnRequestInputSchema, {
      onExcessProperty: "error",
    })(rawInput);
    const intent = { action: "create", ...data };
    const replay = this.context.replay("returnRequest", data.requestId, intent);
    if (replay) {
      return resolveReturnRequestView(
        this.context,
        this.context.require("returnRequest", replay.entity.id),
      );
    }
    this.context.link(data.patientId, data.consultationId);
    assertUnconflicted(this.context, data.patientId);
    let consultationSourceHead: string | null = null;
    if (data.consultationId) {
      const encounter = this.context.require("consultation", data.consultationId);
      assertUnconflicted(this.context, encounter.streamId);
      consultationSourceHead = encounter.revision.head;
    }
    const clinicianUserId =
      data.clinicianUserId === undefined ? this.context.actor.id : data.clinicianUserId;
    if (clinicianUserId && clinicianUserId !== this.context.actor.id) {
      new NativeScheduleConfig(this.context).requireProfessional(clinicianUserId);
    }
    const id = newId();
    const now = this.context.now();
    const entity: ReturnRequest = {
      id,
      patientId: data.patientId,
      consultationId: data.consultationId,
      consultationSourceHead,
      status: "requested",
      reason: data.reason,
      notes: data.notes,
      targetDate: data.targetDate,
      windowDays: data.windowDays,
      clinicianUserId,
      appointmentId: null,
      createdByUserId: this.context.actor.id,
      createdAt: now,
      updatedAt: now,
      cancelledAt: null,
      cancelledByUserId: null,
      cancellationReason: null,
    };
    this.context.save("returnRequest", id, entity, intent, {
      reason: "Retorno clínico solicitado",
      type: "ReturnRequestCreated.v1",
      ...(data.requestId ? { requestId: data.requestId } : {}),
    });
    return resolveReturnRequestView(this.context, this.context.require("returnRequest", id));
  }

  update(id: string, rawInput: unknown): ReturnRequestView {
    this.context.writePermission("returnRequest");
    const data = Schema.decodeUnknownSync(updateReturnRequestInputSchema, {
      onExcessProperty: "error",
    })(rawInput);
    const intent = { action: "update", id, ...data };
    const replay = this.context.replay("returnRequest", data.requestId, intent);
    if (replay) {
      return resolveReturnRequestView(this.context, this.context.require("returnRequest", id));
    }
    const record = this.context.require("returnRequest", id);
    assertUnconflicted(this.context, record.streamId);
    const view = resolveReturnRequestView(this.context, record);
    this.context.expected(record.entity.updatedAt, data.expectedUpdatedAt);
    if (view.effectiveStatus === "cancelled" || view.effectiveStatus === "completed") {
      throw new AppError(
        "Solicitações de retorno concluídas ou canceladas não podem ser editadas.",
        409,
      );
    }
    const clinicianUserId =
      data.clinicianUserId === undefined ? record.entity.clinicianUserId : data.clinicianUserId;
    if (clinicianUserId && clinicianUserId !== this.context.actor.id) {
      new NativeScheduleConfig(this.context).requireProfessional(clinicianUserId);
    }
    const updated: ReturnRequest = {
      ...record.entity,
      reason: data.reason ?? record.entity.reason,
      notes: data.notes ?? record.entity.notes,
      targetDate: data.targetDate === undefined ? record.entity.targetDate : data.targetDate,
      windowDays: data.windowDays === undefined ? record.entity.windowDays : data.windowDays,
      clinicianUserId,
      updatedAt: this.context.now(record.entity.updatedAt),
    };
    this.context.save("returnRequest", id, updated, intent, {
      reason: "Solicitação de retorno revisada",
      type: "ReturnRequestUpdated.v1",
      ...(data.requestId ? { requestId: data.requestId } : {}),
    });
    return resolveReturnRequestView(this.context, this.context.require("returnRequest", id));
  }

  schedule(id: string, rawInput: unknown) {
    this.context.writePermission("returnRequest");
    this.context.writePermission("appointment");
    const data = Schema.decodeUnknownSync(scheduleReturnRequestInputSchema, {
      onExcessProperty: "error",
    })(rawInput);
    const intent = { action: "schedule", id, ...data };
    const replay = this.context.replay("returnRequest", data.requestId, intent);
    if (replay) {
      const replayedView = resolveReturnRequestView(
        this.context,
        this.context.require("returnRequest", id),
      );
      if (!replayedView.appointmentId) {
        throw new AppError("Agendamento vinculado à solicitação de retorno indisponível.", 409);
      }
      const appointment = this.context.require("appointment", replayedView.appointmentId).entity;
      return { returnRequest: replayedView, appointment };
    }
    const record = this.context.require("returnRequest", id);
    assertUnconflicted(this.context, record.streamId);
    assertUnconflicted(this.context, record.entity.patientId);
    const view = resolveReturnRequestView(this.context, record);
    this.context.expected(record.entity.updatedAt, data.expectedUpdatedAt);
    if (view.effectiveStatus !== "requested") {
      throw new AppError("Somente solicitações de retorno pendentes podem ser agendadas.", 409);
    }
    const patient = this.context.patient(record.entity.patientId);
    const clinicianUserId =
      data.clinicianUserId === undefined
        ? (record.entity.clinicianUserId ?? this.context.actor.id)
        : data.clinicianUserId;
    const appointment = this.agenda.create({
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: data.startsAt,
      durationMinutes: data.durationMinutes,
      reason: `Retorno: ${record.entity.reason}`.slice(0, 300),
      notes: data.notes ?? record.entity.notes,
      ...(clinicianUserId ? { clinicianUserId } : {}),
      ...(data.serviceId !== undefined ? { serviceId: data.serviceId } : {}),
      ...(data.locationId !== undefined ? { locationId: data.locationId } : {}),
      ...(data.modality !== undefined ? { modality: data.modality } : {}),
      ...(data.teamContext !== undefined ? { teamContext: data.teamContext } : {}),
      ...(data.conflictReview !== undefined ? { conflictReview: data.conflictReview } : {}),
    });
    const updated: ReturnRequest = {
      ...record.entity,
      status: "scheduled",
      appointmentId: appointment.id,
      clinicianUserId: appointment.clinicianUserId ?? record.entity.clinicianUserId,
      updatedAt: this.context.now(record.entity.updatedAt),
    };
    this.context.save("returnRequest", id, updated, intent, {
      reason: "Retorno clínico agendado",
      type: "ReturnRequestScheduled.v1",
      ...(data.requestId ? { requestId: data.requestId } : {}),
    });
    return {
      returnRequest: resolveReturnRequestView(
        this.context,
        this.context.require("returnRequest", id),
      ),
      appointment,
    };
  }

  cancel(id: string, rawInput: unknown): ReturnRequestView {
    this.context.writePermission("returnRequest");
    const data = Schema.decodeUnknownSync(cancelReturnRequestInputSchema, {
      onExcessProperty: "error",
    })(rawInput);
    const intent = { action: "cancel", id, ...data };
    const replay = this.context.replay("returnRequest", data.requestId, intent);
    if (replay) {
      return resolveReturnRequestView(this.context, this.context.require("returnRequest", id));
    }
    const record = this.context.require("returnRequest", id);
    assertUnconflicted(this.context, record.streamId);
    const view = resolveReturnRequestView(this.context, record);
    this.context.expected(record.entity.updatedAt, data.expectedUpdatedAt);
    if (view.effectiveStatus === "cancelled" || view.effectiveStatus === "completed") {
      throw new AppError("Esta solicitação de retorno já foi concluída ou cancelada.", 409);
    }
    const now = this.context.now(record.entity.updatedAt);
    const updated: ReturnRequest = {
      ...record.entity,
      status: "cancelled",
      cancelledAt: now,
      cancelledByUserId: this.context.actor.id,
      cancellationReason: data.reason,
      updatedAt: now,
    };
    this.context.save("returnRequest", id, updated, intent, {
      reason: data.reason,
      type: "ReturnRequestCancelled.v1",
      ...(data.requestId ? { requestId: data.requestId } : {}),
    });
    return resolveReturnRequestView(this.context, this.context.require("returnRequest", id));
  }
}
