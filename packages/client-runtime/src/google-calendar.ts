import type { Appointment } from "@pluma/contracts/appointment";
import type { ScheduleBlock } from "@pluma/contracts/clinical/schedule";
import type {
  GoogleCalendarDirection,
  GoogleCalendarIntegration,
} from "@pluma/contracts/clinical/workspace-ops";

export const googleCalendarPrivacy =
  "O Google recebe apenas os horários ocupados. Dados de pacientes, motivos e anotações ficam no Pluma Health. Ao desconectar, os blocos de horários ocupados já enviados continuam no Google Agenda. Para excluí-los, abra o calendário no Google.";
export const googleCalendarDirectionLabels: Record<GoogleCalendarDirection, string> = {
  pull_busy_blocks: "Importar horários do Google",
  push_busy_blocks: "Enviar horários ao Google",
  bidirectional_busy_only: "Sincronizar nos dois sentidos",
};
export const googleCalendarStatusLabels: Record<GoogleCalendarIntegration["status"], string> = {
  disconnected: "Desconectado",
  connected: "Conectado",
  token_expired: "Autorização expirada",
  error: "Falha na integração",
};

export const googleCalendarConflictLabel = "Conflito com o Google Agenda";
export const googleCalendarReadOnlyLabel = "Somente leitura";

export function appointmentConflictsWithGoogle(
  appointment: Appointment,
  blocks: readonly ScheduleBlock[],
) {
  if (appointment.status === "cancelled" || appointment.status === "no_show") return false;
  const start = Date.parse(appointment.startsAt);
  const end = start + appointment.durationMinutes * 60_000;
  return blocks.some(
    (block) =>
      block.external &&
      block.clinicianUserId === appointment.clinicianUserId &&
      Date.parse(block.external.startsAt) < end &&
      start < Date.parse(block.external.endsAt),
  );
}

export function googleBlockOnDay(block: ScheduleBlock, day: string) {
  const external = block.external;
  if (!external) return false;
  const start = new Date(day + "T00:00:00");
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return Date.parse(external.startsAt) < +end && +start < Date.parse(external.endsAt);
}

export function googleBlockLabel(block: ScheduleBlock) {
  if (!block.external) return block.reason;
  const format = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
  return (
    format.format(new Date(block.external.startsAt)) +
    " – " +
    format.format(new Date(block.external.endsAt))
  );
}

export function googleBlockMinutes(block: ScheduleBlock, day: string) {
  if (!block.external) return null;
  const minute = (value: string) => {
    const date = new Date(value);
    const beginning = new Date(day + "T00:00:00");
    const ending = new Date(beginning);
    ending.setDate(ending.getDate() + 1);
    if (date <= beginning) return 0;
    if (date >= ending) return 24 * 60;
    return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
  };
  return { start: minute(block.external.startsAt), end: minute(block.external.endsAt) };
}
