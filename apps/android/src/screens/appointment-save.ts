import { Schema } from "effect";
import type {
  AppointmentConflictReview,
  AppointmentStatus,
  CreateAppointmentInput,
} from "@pluma/contracts/appointment";
import {
  scheduleConflictSchema,
  waitlistEntrySchema,
  type ScheduleConflict,
} from "@pluma/contracts/clinical/schedule";
import { clinicTimeZone } from "@pluma/shared/agenda-calendar";
import type { Hub } from "../hub";

interface AppointmentSubmission {
  appointmentId?: string;
  status: AppointmentStatus;
  statusReason: string;
  requiresReview: boolean;
  overlapReason: string;
  waitlistId?: string;
  confirm: (warnings: readonly ScheduleConflict[], reason: string) => Promise<boolean>;
  isCurrent: () => boolean;
  accessEpoch: number | null;
}

export async function saveReviewedAppointment(
  hub: Hub,
  data: CreateAppointmentInput,
  options: AppointmentSubmission,
) {
  const assertCurrent = () => {
    if (
      options.accessEpoch === null ||
      hub.http.accessEpoch() !== options.accessEpoch ||
      !options.isCurrent()
    )
      throw new Error("O contexto de acesso mudou. Reabra o agendamento.");
  };
  assertCurrent();
  let conflictReview: AppointmentConflictReview | undefined;
  if (options.requiresReview) {
    const warnings = await hub.request(
      "/api/schedule/conflicts",
      Schema.Array(scheduleConflictSchema),
      {
        method: "POST",
        body: {
          startsAt: data.startsAt,
          durationMinutes: data.durationMinutes,
          clinicianUserId: data.clinicianUserId,
          locationId: data.locationId,
          serviceId: data.serviceId,
          timeZone: clinicTimeZone,
          status: options.status,
          ...(options.appointmentId && { appointmentId: options.appointmentId }),
        },
      },
    );
    assertCurrent();
    if (warnings.length) {
      const token = warnings[0]?.reviewKey;
      if (!token || !warnings.every((warning) => warning.reviewKey === token))
        throw new Error(
          "Não foi possível validar os conflitos. Atualize o servidor e tente novamente.",
        );
      const reason = options.overlapReason.trim();
      if (reason.length < 3)
        throw new Error(
          warnings.map((warning) => warning.message).join(" ") +
            " Informe o motivo do encaixe para revisar os conflitos antes de confirmar.",
        );
      const proceed = await options.confirm(warnings, reason);
      assertCurrent();
      if (!proceed) throw new Error("O agendamento foi cancelado.");
      conflictReview = { reviewKey: token, reason };
    }
  }
  assertCurrent();
  const command = { ...data, ...(conflictReview && { conflictReview }) };
  const saved = await (options.appointmentId
    ? hub.agenda.updateAppointment(options.appointmentId, {
        ...command,
        status: options.status,
        statusReason: options.statusReason,
      })
    : hub.agenda.createAppointment(command));
  assertCurrent();
  if (options.waitlistId) {
    await hub.request("/api/schedule/waitlist/" + options.waitlistId, waitlistEntrySchema, {
      method: "PATCH",
      body: { status: "booked" },
    });
    assertCurrent();
  }
  return saved;
}
