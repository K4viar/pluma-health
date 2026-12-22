import type { Appointment } from "@pluma/contracts/appointment";
import type { ScheduleBlock } from "@pluma/contracts/clinical/schedule";
import {
  bucketCalendarAppointments,
  calendarHours as hours,
  civilDate,
  minutesOfTime as timeMinutes,
} from "@pluma/shared/agenda-calendar";
import { useEffect, useState } from "react";
import { localDateTimeInput } from "./appointment-editor";
import { weekdayTitle, type AgendaView } from "./calendar-dates";
import { CalendarDay } from "./calendar-day";

export function CalendarGrid({
  view,
  date,
  days,
  appointments,
  blocks,
  holidays,
  onCreate,
  onInspect,
}: {
  view: Exclude<AgendaView, "Lista">;
  date: string;
  days: string[];
  appointments: Appointment[];
  blocks: readonly ScheduleBlock[];
  holidays: readonly { date: string; name: string; blocked: boolean }[];
  onCreate: ((startsAt: string) => void) | undefined;
  onInspect: (id: string, anchor: HTMLElement) => void;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const interval = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(interval);
  }, []);
  const localNow = localDateTimeInput(now);
  const today = localNow.slice(0, 10);
  const currentMinute = timeMinutes(localNow.slice(11));
  const appointmentsByDay = bucketCalendarAppointments(days, appointments, (start) =>
    localDateTimeInput(start).slice(0, 10),
  );
  const month = view === "Mês";
  const gridColumns = month
    ? "repeat(7, minmax(0, 1fr))"
    : `3.5rem repeat(${days.length}, minmax(0, 1fr))`;

  return (
    <section
      className="min-w-0 overflow-x-auto rounded-xl border border-clinical-border bg-clinical-surface"
      aria-label={`Agenda em ${view.toLowerCase()}`}
      tabIndex={0}
    >
      <div className={view === "Dia" ? "min-w-0" : month ? "min-w-[42rem]" : "min-w-[52rem]"}>
        <div
          className="grid bg-clinical-surface-subtle"
          style={{ gridTemplateColumns: gridColumns }}
        >
          {!month ? <span aria-hidden="true" /> : null}
          {days.slice(0, 7).map((day) => (
            <div
              key={day}
              className="border-b border-clinical-border px-2 py-2 text-center text-xs font-medium text-clinical-muted"
            >
              <span className="capitalize">{weekdayTitle.format(civilDate(day))}</span>
              {!month ? (
                <span
                  className={`ml-1 inline-flex size-7 items-center justify-center rounded-full text-sm font-semibold ${day === today ? "bg-clinical-primary text-clinical-primary-foreground" : "text-clinical-text"}`}
                >
                  {Number(day.slice(-2))}
                </span>
              ) : null}
            </div>
          ))}
        </div>
        <div className="grid" style={{ gridTemplateColumns: gridColumns }}>
          {!month ? (
            <div aria-hidden="true" className="relative text-right text-[11px] text-clinical-muted">
              {hours.map((hour) => (
                <div key={hour} className="h-12 pr-2 pt-1">
                  {String(hour).padStart(2, "0")}:00
                </div>
              ))}
              <span className="block pr-2">20:00</span>
            </div>
          ) : null}
          {days.map((day) => (
            <CalendarDay
              key={day}
              day={day}
              date={date}
              month={month}
              today={today}
              currentMinute={currentMinute}
              dayAppointments={appointmentsByDay.get(day) ?? []}
              blocks={blocks}
              holidays={holidays}
              onCreate={onCreate}
              onInspect={onInspect}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
