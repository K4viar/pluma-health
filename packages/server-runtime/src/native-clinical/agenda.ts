import { Schema } from "effect";
import {
  type Appointment,
  createAppointmentInputSchema,
  updateAppointmentInputSchema,
  appointmentListQuerySchema,
} from "@pluma/contracts/appointment";
import { roleHasPermission, type Role } from "@pluma/contracts/permissions";
import { listClinicalRecords } from "@pluma/projections/record";
import { newId } from "@pluma/shared/ids";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalContext } from "./context";
import { NativeScheduleConfig } from "./schedule-config";
import { clinicDayBoundary } from "@pluma/clinical-domain/clinic-calendar";

export function projectAppointmentForActor(appointment: Appointment, role: Role): Appointment {
  if (roleHasPermission(role, "records:read")) return appointment;
  return { ...appointment, teamContext: "" };
}

export class NativeAgenda {
  constructor(private readonly context: ClinicalContext) {}
  list(input: unknown) {
    const query = Schema.decodeUnknownSync(appointmentListQuerySchema)(input);
    const startDate = query.date ?? query.from;
    const endDate = query.date ?? query.to;
    const since = query.startsFrom
      ? Date.parse(query.startsFrom)
      : startDate
        ? clinicDayBoundary(startDate, "start")
        : -Infinity;
    const until = query.startsBefore
      ? Date.parse(query.startsBefore)
      : endDate
        ? clinicDayBoundary(endDate, "end") + 1
        : Infinity;
    const order = Number.isFinite(since) || Number.isFinite(until) ? 1 : -1;
    const matches: { appointment: Appointment; timestamp: number }[] = [];
    // This is an optional collection filter, not a patient resource lookup:
    // a valid but unknown patient ID should return an empty page.
    const records = listClinicalRecords(this.context.vault, "appointment", query.patientId);
    for (const { entity: appointment } of records) {
      if (query.clinicianUserId && appointment.clinicianUserId !== query.clinicianUserId) continue;
      if (query.status && appointment.status !== query.status) continue;
      const timestamp = Date.parse(appointment.startsAt);
      if (timestamp < since || timestamp >= until) continue;
      matches.push({ appointment, timestamp });
    }
    matches.sort(
      (a, b) =>
        order * (a.timestamp - b.timestamp) || a.appointment.id.localeCompare(b.appointment.id),
    );
    return {
      appointments: matches
        .slice(query.offset, query.offset + (query.windowLimit ?? query.limit))
        .map(({ appointment }) => projectAppointmentForActor(appointment, this.context.actor.role)),
      total: matches.length,
    };
  }
  create(input: unknown) {
    const data = Schema.decodeUnknownSync(createAppointmentInputSchema)(input);
    const canClinicalWrite = roleHasPermission(this.context.actor.role, "clinical:write");
    if (!canClinicalWrite && data.teamContext !== undefined && data.teamContext.trim().length > 0) {
      throw new AppError("Permissão insuficiente para registrar contexto clínico da equipe.", 403);
    }
    const replay = this.context.replay("appointment", data.requestId, data);
    if (replay) return projectAppointmentForActor(replay.entity, this.context.actor.role);
    const patient = data.patientId ? this.context.patient(data.patientId) : null;
    if (patient && data.patientName !== patient.fullName)
      throw new AppError("Confira o paciente selecionado no cadastro.", 409);
    const clinicianUserId =
      data.clinicianUserId ?? (canClinicalWrite ? this.context.actor.id : null);
    if (!clinicianUserId) {
      throw new AppError("Selecione o profissional responsável pelo agendamento.", 400);
    }
    const now = this.context.now();
    const id = newId();
    const appointment: Appointment = {
      id,
      patientId: data.patientId,
      patientName: data.patientName,
      startsAt: data.startsAt,
      durationMinutes: data.durationMinutes,
      reason: data.reason,
      notes: data.notes,
      clinicianUserId,
      serviceId: data.serviceId ?? null,
      locationId: data.locationId ?? null,
      modality: data.modality ?? "in_person",
      teamContext: canClinicalWrite ? (data.teamContext ?? "") : "",
      status: "scheduled",
      statusReason: "",
      createdAt: now,
      updatedAt: now,
    };
    new NativeScheduleConfig(this.context).requireBookingReview(appointment, data.conflictReview);
    const saved = this.context.save("appointment", id, appointment, data, {
      reason: data.conflictReview
        ? "Agendamento registrado com encaixe: " + data.conflictReview.reason
        : "Agendamento registrado",
      ...(data.requestId ? { requestId: data.requestId } : {}),
    });
    return projectAppointmentForActor(saved, this.context.actor.role);
  }
  update(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updateAppointmentInputSchema)(input);
    const canClinicalWrite = roleHasPermission(this.context.actor.role, "clinical:write");
    if (!canClinicalWrite && data.teamContext !== undefined && data.teamContext.trim().length > 0) {
      throw new AppError("Permissão insuficiente para alterar contexto clínico da equipe.", 403);
    }
    const intent = { appointmentId: id, ...data };
    const replay = this.context.replay("appointment", data.requestId, intent);
    if (replay) return projectAppointmentForActor(replay.entity, this.context.actor.role);
    const current = this.context.require("appointment", id).entity;
    const patientId = data.patientId === undefined ? current.patientId : data.patientId;
    const patient = patientId ? this.context.patient(patientId) : null;
    if (patient && data.patientName !== undefined && data.patientName !== patient.fullName)
      throw new AppError("Confira o paciente selecionado no cadastro.", 409);
    if (data.status && data.status !== current.status) {
      const rescheduled =
        (current.status === "cancelled" || current.status === "no_show") &&
        data.status === "scheduled";
      if (
        !rescheduled &&
        (current.status !== "scheduled" ||
          (data.status !== "cancelled" && data.status !== "no_show"))
      )
        throw new AppError(
          "Agendamentos em andamento ou finalizados só mudam pelo fluxo do atendimento.",
          409,
        );
    }
    if (data.patientId !== undefined && data.patientId !== current.patientId && current.patientId) {
      if (
        this.context
          .list("consultation", current.patientId)
          .some((record) => record.entity.appointmentId === id)
      ) {
        throw new AppError(
          "O paciente de um agendamento com atendimento não pode ser alterado.",
          409,
        );
      }
      if (
        this.context
          .list("returnRequest", current.patientId)
          .some(
            (record) => record.entity.appointmentId === id && record.entity.status !== "cancelled",
          )
      ) {
        throw new AppError(
          "O paciente deste agendamento não pode ser alterado porque já possui vínculo clínico ativo.",
          409,
        );
      }
    }
    let nextClinicianUserId = current.clinicianUserId;
    if (data.clinicianUserId !== undefined) {
      const resolved = data.clinicianUserId ?? (canClinicalWrite ? this.context.actor.id : null);
      if (!resolved) {
        throw new AppError("Selecione o profissional responsável pelo agendamento.", 400);
      }
      if (resolved !== this.context.actor.id || !canClinicalWrite) {
        new NativeScheduleConfig(this.context).requireProfessional(resolved);
      }
      nextClinicianUserId = resolved;
    }
    const appointment: Appointment = {
      ...current,
      patientId,
      patientName: patient ? patient.fullName : (data.patientName ?? current.patientName),
      startsAt: data.startsAt ?? current.startsAt,
      durationMinutes: data.durationMinutes ?? current.durationMinutes,
      reason: data.reason ?? current.reason,
      notes: data.notes ?? current.notes,
      clinicianUserId: nextClinicianUserId,
      serviceId: data.serviceId === undefined ? current.serviceId : data.serviceId,
      locationId: data.locationId === undefined ? current.locationId : data.locationId,
      modality: data.modality ?? current.modality,
      teamContext: canClinicalWrite
        ? (data.teamContext ?? current.teamContext)
        : current.teamContext,
      status: data.status ?? current.status,
      statusReason: data.statusReason ?? current.statusReason,
      updatedAt: this.context.now(current.updatedAt),
    };
    const active =
      appointment.status === "scheduled" ||
      appointment.status === "in_progress" ||
      appointment.status === "completed";
    const rescheduling =
      Date.parse(current.startsAt) !== Date.parse(appointment.startsAt) ||
      current.durationMinutes !== appointment.durationMinutes ||
      current.clinicianUserId !== appointment.clinicianUserId ||
      current.serviceId !== appointment.serviceId ||
      current.locationId !== appointment.locationId ||
      (current.status !== "scheduled" && appointment.status === "scheduled");
    if (active && rescheduling) {
      // Match creation: an unspecified professional uses the current actor only when clinical.
      // Legacy unassigned rows retain their identity until deliberately rebooked.
      if (!appointment.clinicianUserId) {
        if (!canClinicalWrite) {
          throw new AppError("Selecione o profissional responsável pelo agendamento.", 400);
        }
        appointment.clinicianUserId = this.context.actor.id;
      }
      new NativeScheduleConfig(this.context).requireBookingReview(
        appointment,
        data.conflictReview,
        id,
      );
    } else if (data.conflictReview)
      throw new AppError("O agendamento mudou. Verifique o encaixe novamente.", 409);
    const saved = this.context.save("appointment", id, appointment, intent, {
      reason: data.conflictReview
        ? "Agendamento atualizado com encaixe: " + data.conflictReview.reason
        : data.statusReason?.trim() || "Agendamento atualizado",
      ...(data.requestId ? { requestId: data.requestId } : {}),
    });
    return projectAppointmentForActor(saved, this.context.actor.role);
  }
}
