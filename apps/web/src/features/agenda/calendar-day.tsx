import {
  appointmentConflictsWithGoogle,
  googleBlockLabel,
  googleBlockMinutes,
  googleBlockOnDay,
  googleCalendarConflictLabel,
  googleCalendarReadOnlyLabel,
} from "@pluma/client-runtime/google-calendar";
import type { Appointment, AppointmentStatus } from "@pluma/contracts/appointment";
import type { ScheduleBlock, Weekday } from "@pluma/contracts/clinical/schedule";
import {
  civilDate,
  calendarHours as hours,
  timelineStart,
  timelineEnd,
  minutesOfTime as timeMinutes,
  timelineFraction,
  layoutDayAppointments,
} from "@pluma/shared/agenda-calendar";
import type { CSSProperties } from "react";
import { appointmentStatuses } from "./appointment-actions";
import { formatAppointmentTime } from "./appointment-editor";
import { dateHeader } from "./calendar-dates";

const weekdayIds: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function percent(minutes: number) {
  return timelineFraction(minutes) * 100;
}

const appointmentColors: Record<AppointmentStatus, string> = {
  scheduled: "border-clinical-border bg-clinical-surface-subtle text-clinical-text",
  in_progress: "border-clinical-info/40 bg-clinical-info-surface text-clinical-info",
  completed: "border-clinical-border bg-clinical-surface-subtle text-clinical-muted",
  no_show: "border-clinical-warning/40 bg-clinical-warning-surface text-clinical-warning",
  cancelled: "border-clinical-danger/40 bg-clinical-danger-surface text-clinical-danger",
};

export function CalendarDay({
  day,
  date,
  month,
  today,
  currentMinute,
  dayAppointments,
  blocks,
  holidays,
  onCreate,
  onInspect,
}: {
  day: string;
  date: string;
  month: boolean;
  today: string;
  currentMinute: number;
  dayAppointments: readonly Appointment[];
  blocks: readonly ScheduleBlock[];
  holidays: readonly { date: string; name: string; blocked: boolean }[];
  onCreate: ((startsAt: string) => void) | undefined;
  onInspect: (id: string, anchor: HTMLElement) => void;
}) {
  function chip(appointment: Appointment, style?: CSSProperties) {
    const conflict = appointmentConflictsWithGoogle(appointment, blocks);
    return (
      <button
        key={appointment.id}
        type="button"
        aria-label={`${formatAppointmentTime(appointment.startsAt)}, ${appointment.patientName}, ${appointmentStatuses[appointment.status].label}${conflict ? ", " + googleCalendarConflictLabel : ""}`}
        className={`${style ? "absolute z-10" : "w-full"} block truncate rounded-md border px-1.5 py-0.5 text-left text-xs font-medium hover:brightness-95 focus-visible:z-30 focus-visible:outline-2 focus-visible:outline-clinical-primary ${appointmentColors[appointment.status]}`}
        style={style}
        onClick={(event) => onInspect(appointment.id, event.currentTarget)}
      >
        {formatAppointmentTime(appointment.startsAt)} · {appointment.patientName}
        {appointment.status === "in_progress" ||
        appointment.status === "no_show" ||
        appointment.status === "cancelled"
          ? " · " + appointmentStatuses[appointment.status].label
          : ""}
        {conflict ? " · " + googleCalendarConflictLabel : ""}
      </button>
    );
  }

  const holiday = holidays.find((item) => item.date === day);
  const weekday = weekdayIds[civilDate(day).getDay()];
  const dayBlocks = blocks.filter((block) =>
    block.external
      ? googleBlockOnDay(block, day)
      : day >= block.startDate &&
        day <= block.endDate &&
        (block.kind === "full_period" ||
          (weekday !== undefined && block.weekdays.includes(weekday))),
  );
  const markers = (
    <>
      {holiday ? (
        <p
          className="truncate rounded bg-clinical-warning-surface px-1.5 py-0.5 text-xs text-clinical-warning"
          title={holiday.name}
        >
          {holiday.name}
          {holiday.blocked ? " · Bloqueado" : ""}
        </p>
      ) : null}
      {dayBlocks.map((block) => (
        <p
          key={block.id}
          className="truncate rounded bg-clinical-surface-subtle px-1.5 py-0.5 text-xs text-clinical-muted"
          title={block.external ? googleBlockLabel(block) : block.reason}
        >
          {block.reason || "Bloqueio"}
          {block.external && " · " + googleCalendarReadOnlyLabel}
          {block.kind === "daily_window" ? ` · ${block.startTime}–${block.endTime}` : ""}
        </p>
      ))}
    </>
  );

  if (month)
    return (
      <div
        className={`group grid min-h-28 content-start gap-1 border-t border-l border-clinical-border p-1.5 ${day.slice(0, 7) !== date.slice(0, 7) ? "bg-clinical-surface-subtle" : ""}`}
      >
        <div className="flex items-center justify-between">
          <time
            dateTime={day}
            className={`inline-flex size-7 items-center justify-center rounded-full text-sm ${day === today ? "bg-clinical-primary text-clinical-primary-foreground" : "text-clinical-text"}`}
          >
            {Number(day.slice(-2))}
          </time>
          {onCreate ? (
            <button
              type="button"
              aria-label={`Novo agendamento em ${dateHeader.format(civilDate(day))}`}
              className="size-8 rounded text-lg text-clinical-primary opacity-0 transition-opacity hover:bg-clinical-accent-surface focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-clinical-primary group-hover:opacity-100 [@media(hover:none)]:opacity-100"
              onClick={() => onCreate(day + "T09:00")}
            >
              +
            </button>
          ) : null}
        </div>
        {markers}
        {dayAppointments.map((appointment) => chip(appointment))}
      </div>
    );

  const shaded =
    holiday?.blocked || dayBlocks.some((block) => !block.external && block.kind === "full_period");
  const { timed, outside } = layoutDayAppointments(dayAppointments);
  return (
    <div key={day} className="min-w-0 border-l border-clinical-border">
      <div className={`relative h-[39rem] ${shaded ? "bg-clinical-warning-surface/60" : ""}`}>
        <div className="absolute inset-0">
          {hours.map((hour) => {
            const time = String(hour).padStart(2, "0") + ":00";
            return onCreate ? (
              <button
                key={hour}
                type="button"
                className="block h-12 w-full border-b border-clinical-border/70 text-sm text-transparent hover:bg-clinical-accent-surface hover:text-clinical-primary focus-visible:relative focus-visible:z-20 focus-visible:bg-clinical-accent-surface focus-visible:text-clinical-primary focus-visible:outline-2 focus-visible:outline-clinical-primary"
                aria-label={`Agendar em ${dateHeader.format(civilDate(day))} às ${time}`}
                onClick={() => onCreate(`${day}T${time}`)}
              >
                +
              </button>
            ) : (
              <div key={hour} className="h-12 border-b border-clinical-border/70" />
            );
          })}
        </div>
        {dayBlocks.map((block) => {
          const external = googleBlockMinutes(block, day);
          const window =
            external ??
            (block.kind === "daily_window" && block.startTime && block.endTime
              ? { start: timeMinutes(block.startTime), end: timeMinutes(block.endTime) }
              : null);
          if (!window) return null;
          const top = Math.max(0, percent(window.start));
          const bottom = Math.min(100, percent(window.end));
          return bottom > top ? (
            <div
              key={block.id}
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 border-y border-clinical-warning/40 bg-clinical-warning-surface/80"
              style={{ top: `${top}%`, height: `${bottom - top}%` }}
            />
          ) : null;
        })}
        {timed.map(({ appointment, start, end, lane, columns }) => {
          return chip(appointment, {
            top: `${percent(start)}%`,
            height: `max(1.4rem, ${percent(Math.min(timelineEnd, end)) - percent(start)}%)`,
            left: `calc(${(lane * 100) / columns}% + 2px)`,
            width: `calc(${100 / columns}% - 4px)`,
          });
        })}
        {day === today && currentMinute >= timelineStart && currentMinute < timelineEnd ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 z-20 border-t-2 border-clinical-danger before:absolute before:-top-1 before:left-0 before:size-2 before:rounded-full before:bg-clinical-danger"
            style={{ top: `${percent(currentMinute)}%` }}
          />
        ) : null}
      </div>
      <div className="grid gap-1 p-1">
        {markers}
        {outside.map((appointment) => chip(appointment))}
      </div>
    </div>
  );
}
