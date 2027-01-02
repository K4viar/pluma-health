import { Schema } from "effect";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import { maskCpf } from "@pluma/clinical-domain/patient-import";
import type { Appointment } from "@pluma/contracts/appointment";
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
import type { Patient } from "@pluma/contracts/patient";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { readNativePatient } from "@pluma/projections/patient";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import type { NativeAgenda } from "./agenda";
import type { ClinicalContext } from "./context";
import { NativeScheduleConfig } from "./schedule-config";

const CLINIC_RETURN_LIST_LIMIT = 200;

function assertUnconflicted(context: ClinicalContext, streamId: string) {
  if (context.vault.readStreamConflict(streamId)) {
    throw new AppError("Conflito pendente de revisão neste registro.", 409);
  }
}

function resolveEffectiveReturnStatus(
  entity: ReturnRequest,
  appointmentRecord: ClinicalRecord<"appointment"> | Appointment | null | undefined,
): {
  effectiveStatus: ReturnRequestStatus;
  appointmentLinkState: ReturnAppointmentLinkState;
  appointmentSummary: ReturnRequestView["appointment"];
} {
  let appointmentLinkState: ReturnAppointmentLinkState = "none";
  let appointmentSummary: ReturnRequestView["appointment"] = null;
  let effectiveStatus: ReturnRequestStatus = entity.status;

  if (entity.appointmentId) {
    if (!appointmentRecord) {
      appointmentLinkState = "missing";
    } else if ("deleted" in appointmentRecord && appointmentRecord.deleted) {
      appointmentLinkState = "trashed";
    } else {
      const appt = "entity" in appointmentRecord ? appointmentRecord.entity : appointmentRecord;
      if (appt.patientId !== entity.patientId) {
        appointmentLinkState = "missing";
      } else {
        appointmentLinkState = appt.status;
        appointmentSummary = {
          id: appt.id,
          startsAt: appt.startsAt,
          durationMinutes: appt.durationMinutes,
          status: appt.status,
          clinicianUserId: appt.clinicianUserId ?? null,
        };
      }
    }

    if (entity.status === "scheduled") {
      if (appointmentLinkState === "completed") {
        effectiveStatus = "completed";
      } else if (appointmentLinkState === "scheduled" || appointmentLinkState === "in_progress") {
        effectiveStatus = "scheduled";
      } else {
        // A cancelled, missed, trashed, or reassigned appointment leaves the clinical return unscheduled again.
        effectiveStatus = "requested";
      }
    }
  }

  return { effectiveStatus, appointmentLinkState, appointmentSummary };
}

function resolveReturnRequestView(
  context: ClinicalContext,
  record: { readonly entity: ReturnRequest },
  patientCache?: Map<string, Patient>,
): ReturnRequestView {
  const entity = record.entity;
  let patient = patientCache?.get(entity.patientId);
  if (!patient) {
    const loaded = readNativePatient(context.vault, entity.patientId);
    if (!loaded) throw new AppError("Paciente da solicitação de retorno não encontrado.", 409);
    patient = loaded;
    patientCache?.set(entity.patientId, loaded);
  }

  const appointmentRecord = entity.appointmentId
    ? context.find("appointment", entity.appointmentId)
    : null;
  const { effectiveStatus, appointmentLinkState, appointmentSummary } =
    resolveEffectiveReturnStatus(entity, appointmentRecord);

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
  appointmentsById?: ReadonlyMap<string, Appointment>,
): number {
  let count = 0;
  for (const record of context.list("returnRequest")) {
    const entity = record.entity;
    if (archivedPatients.has(entity.patientId)) continue;
    if (entity.status === "cancelled" || entity.status === "completed") continue;
    const appointment = entity.appointmentId
      ? appointmentsById
        ? (appointmentsById.get(entity.appointmentId) ?? null)
        : context.find("appointment", entity.appointmentId)
      : null;
    if (resolveEffectiveReturnStatus(entity, appointment).effectiveStatus === "requested") count++;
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
    const patientCache = new Map<string, Patient>();
    const views: ReturnRequestView[] = [];
    for (const record of records) {
      if (archivedPatients?.has(record.entity.patientId)) continue;
      if (query.consultationId && record.entity.consultationId !== query.consultationId) continue;
      if (query.status === "requested" && record.entity.status === "cancelled") continue;
      const view = resolveReturnRequestView(this.context, record, patientCache);
      if (query.status && view.effectiveStatus !== query.status) continue;
      views.push(view);
    }
    const sorted = views.toSorted(compareReturnViews);
    return query.patientId ? sorted : sorted.slice(0, CLINIC_RETURN_LIST_LIMIT);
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
      const replayedView = resolveReturnRequestView(this.context, replay);
      const appointmentId = replay.entity.appointmentId;
      const appointmentRecord = appointmentId
        ? this.context.find("appointment", appointmentId)
        : null;
      if (!appointmentRecord || appointmentRecord.deleted) {
        throw new AppError("Agendamento vinculado à solicitação de retorno indisponível.", 409);
      }
      return { returnRequest: replayedView, appointment: appointmentRecord.entity };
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
    // Never copy clinical return reason/notes into the calendar Appointment, which reception reads.
    const appointment = this.agenda.create({
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: data.startsAt,
      durationMinutes: data.durationMinutes,
      reason: "Retorno",
      notes: data.notes ?? "",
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
    if (view.appointmentLinkState === "in_progress") {
      throw new AppError(
        "Não é possível cancelar uma solicitação de retorno com atendimento em andamento.",
        409,
      );
    }
    if (view.appointmentLinkState === "scheduled" && record.entity.appointmentId) {
      const linkedAppointment = this.context.find("appointment", record.entity.appointmentId);
      if (
        linkedAppointment &&
        !linkedAppointment.deleted &&
        linkedAppointment.entity.patientId === record.entity.patientId &&
        linkedAppointment.entity.status === "scheduled"
      ) {
        this.agenda.update(linkedAppointment.entity.id, {
          status: "cancelled",
          statusReason: "Retorno cancelado pela equipe clínica",
        });
      }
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
