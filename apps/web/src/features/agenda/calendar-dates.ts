import type { AppointmentStatus } from "@medsuite/contracts/appointment";
import {
  calendarDays as sharedCalendarDays,
  civilDate,
  moveCalendarPeriod,
} from "@medsuite/shared/agenda-calendar";

export type AgendaView = "Lista" | "Dia" | "Semana" | "Mês";

export type AgendaSearch = {
  date?: string | undefined;
  status?: AppointmentStatus | undefined;
};

export const dateHeader = new Intl.DateTimeFormat("pt-BR", {
  weekday: "long",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});
const shortDate = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short" });
const monthTitle = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" });
export const weekdayTitle = new Intl.DateTimeFormat("pt-BR", { weekday: "short" });

export function calendarDays(view: AgendaView, date: string) {
  return sharedCalendarDays(view === "Semana" ? "week" : view === "Mês" ? "month" : "day", date);
}

export function movePeriod(view: AgendaView, date: string, direction: number) {
  return moveCalendarPeriod(
    view === "Semana" ? "week" : view === "Mês" ? "month" : "day",
    date,
    direction,
  );
}

export function periodLabel(view: AgendaView, date: string, days: string[]) {
  if (view === "Mês") return monthTitle.format(civilDate(date));
  if (view === "Semana") {
    const first = days[0] ?? date;
    const last = days.at(-1) ?? date;
    const endDate = civilDate(last);
    if (first.slice(0, 7) === last.slice(0, 7)) {
      return `${Number(first.slice(-2))}–${Number(last.slice(-2))} de ${monthTitle.format(endDate)}`;
    }
    return `${shortDate.format(civilDate(first))} a ${shortDate.format(endDate)} · ${last.slice(0, 4)}`;
  }
  return dateHeader.format(civilDate(date));
}

export function formatScheduleDate(date: string) {
  return new Intl.DateTimeFormat("pt-BR").format(new Date(date + "T12:00:00"));
}
