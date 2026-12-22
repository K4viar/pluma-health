import { Schema } from "effect";
import {
  type Appointment,
  createAppointmentInputSchema,
  updateAppointmentInputSchema,
  appointmentListQuerySchema,
} from "@pluma/contracts/appointment";
import { listClinicalRecords } from "@pluma/projections/record";
import { newId } from "@pluma/shared/ids";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalContext } from "./context";
export class NativeAgenda {
  constructor(private readonly context: ClinicalContext) {}
  list(input: unknown) {
    const query = Schema.decodeUnknownSync(appointmentListQuerySchema)(input);
    const startDate = query.date ?? query.from;
    const endDate = query.date ?? query.to;
    const start = query.startsFrom
      ? new Date(query.startsFrom)
      : startDate
        ? new Date(startDate + "T00:00:00")
        : null;
    const end = query.startsBefore
      ? new Date(query.startsBefore)
      : endDate
        ? new Date(endDate + "T00:00:00")
        : null;
    if (end && !query.startsBefore) end.setDate(end.getDate() + 1);
    const order = start || end ? 1 : -1;
    const since = start?.getTime() ?? -Infinity;
    const until = end?.getTime() ?? Infinity;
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
        .map(({ appointment }) => appointment),
      total: matches.length,
    };
  }
  create(input: unknown) {
    const data = Schema.decodeUnknownSync(createAppointmentInputSchema)(input);
    const replay = this.context.replay("appointment", data.requestId, data);
    if (replay) return replay.entity;
    if (data.patientId) this.context.patient(data.patientId);
    const now = this.context.now();
    const id = newId();
    return this.context.save(
      "appointment",
      id,
      {
        id,
        patientId: data.patientId,
        patientName: data.patientName,
        startsAt: data.startsAt,
        durationMinutes: data.durationMinutes,
        reason: data.reason,
        notes: data.notes,
        clinicianUserId: data.clinicianUserId ?? this.context.actor.id,
        serviceId: data.serviceId ?? null,
        locationId: data.locationId ?? null,
        modality: data.modality ?? "in_person",
        teamContext: data.teamContext ?? "",
        status: "scheduled",
        statusReason: "",
        createdAt: now,
        updatedAt: now,
      },
      data,
      {
        reason: "Agendamento registrado",
        ...(data.requestId ? { requestId: data.requestId } : {}),
      },
    );
  }
  update(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updateAppointmentInputSchema)(input);
    const current = this.context.require("appointment", id).entity;
    if (data.patientId) this.context.patient(data.patientId);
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
    if (
      data.patientId !== undefined &&
      data.patientId !== current.patientId &&
      (current.patientId ? this.context.list("consultation", current.patientId) : []).some(
        (record) => record.entity.appointmentId === id,
      )
    )
      throw new AppError(
        "O paciente de um agendamento com atendimento não pode ser alterado.",
        409,
      );
    return this.context.save(
      "appointment",
      id,
      {
        ...current,
        patientId: data.patientId === undefined ? current.patientId : data.patientId,
        patientName: data.patientName ?? current.patientName,
        startsAt: data.startsAt ?? current.startsAt,
        durationMinutes: data.durationMinutes ?? current.durationMinutes,
        reason: data.reason ?? current.reason,
        notes: data.notes ?? current.notes,
        clinicianUserId:
          data.clinicianUserId === undefined ? current.clinicianUserId : data.clinicianUserId,
        serviceId: data.serviceId === undefined ? current.serviceId : data.serviceId,
        locationId: data.locationId === undefined ? current.locationId : data.locationId,
        modality: data.modality ?? current.modality,
        teamContext: data.teamContext ?? current.teamContext,
        status: data.status ?? current.status,
        statusReason: data.statusReason ?? current.statusReason,
        updatedAt: this.context.now(current.updatedAt),
      },
      data,
      { reason: data.statusReason?.trim() || "Agendamento atualizado" },
    );
  }
}
