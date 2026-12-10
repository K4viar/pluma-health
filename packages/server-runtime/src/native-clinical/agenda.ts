import { Schema } from "effect";
import {
  createAppointmentInputSchema,
  updateAppointmentInputSchema,
  appointmentListQuerySchema,
} from "@medsuite/contracts/appointment";
import { newId } from "@medsuite/shared/ids";
import { AppError } from "@medsuite/shared/errors";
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
    const appointments = this.context
      .list("appointment")
      .map((record) => record.entity)
      .filter((value) => {
        if (query.clinicianUserId && value.clinicianUserId !== query.clinicianUserId) return false;
        if (query.status && value.status !== query.status) return false;
        if (query.patientId && value.patientId !== query.patientId) return false;
        const timestamp = Date.parse(value.startsAt);
        if (start && timestamp < start.getTime()) return false;
        if (end && timestamp >= end.getTime()) return false;
        return true;
      })
      .toSorted(
        (a, b) =>
          order * (Date.parse(a.startsAt) - Date.parse(b.startsAt)) || a.id.localeCompare(b.id),
      );
    return {
      appointments: appointments.slice(query.offset, query.offset + query.limit),
      total: appointments.length,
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
      this.context.list("consultation").some((record) => record.entity.appointmentId === id)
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
