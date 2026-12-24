import {
  appointmentConflictsWithGoogle,
  googleBlockMinutes,
  googleBlockOnDay,
  googleCalendarConflictLabel,
  googleCalendarReadOnlyLabel,
} from "@pluma/client-runtime/google-calendar";
import { useDisplayClock } from "../display-clock";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ViewStyle,
} from "react-native";
import type { Appointment, AppointmentStatus } from "@pluma/contracts/appointment";
import type { ScheduleBlock, Weekday } from "@pluma/contracts/clinical/schedule";
import {
  bucketCalendarAppointments,
  calendarHours,
  civilDate,
  layoutDayAppointments,
  localCalendarDay,
  clinicLocalDateTime,
  minuteOfDay,
  minutesOfTime,
  timelineEnd,
  timelineFraction,
  timelineStart,
  type CalendarPeriod,
} from "@pluma/shared/agenda-calendar";
import { useTheme } from "../theme";
import { Icon } from "../icons";
const timeOfDay = (instant: string) => clinicLocalDateTime(new Date(instant)).slice(11, 16);

const weekdays: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const weekdayLabel = new Intl.DateTimeFormat("pt-BR", { weekday: "short" });
const fullDateLabel = new Intl.DateTimeFormat("pt-BR", {
  weekday: "long",
  day: "numeric",
  month: "long",
});
const gutter = 56;
const hourHeight = 48;
const timelineHeight = calendarHours.length * hourHeight;

type CalendarHoliday = { date: string; name: string; blocked: boolean };

export function CalendarGrid({
  period,
  selectedDate,
  days,
  appointments,
  blocks,
  holidays,
  statusLabels,
  onCreate,
  onInspect,
}: {
  period: CalendarPeriod;
  selectedDate: string;
  days: readonly string[];
  appointments: readonly Appointment[];
  blocks: readonly ScheduleBlock[];
  holidays: readonly CalendarHoliday[];
  statusLabels: Record<AppointmentStatus, { label: string }>;
  onCreate?: ((day: string, time: string) => void) | undefined;
  onInspect: (appointment: Appointment) => void;
}) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const now = new Date(useDisplayClock(30_000));
  const today = localCalendarDay(now);
  const minute = minuteOfDay(now);
  const month = period === "month";
  const dayWidth = month
    ? 96
    : period === "week"
      ? 112
      : Math.max(160, Math.min(width - 34, 1046) - gutter);
  const totalWidth = month ? dayWidth * 7 : gutter + dayWidth * days.length;
  const tones = {
    scheduled: { bg: colors.accentSurface, fg: colors.text, border: colors.primaryBorder },
    in_progress: { bg: colors.infoSurface, fg: colors.infoInk, border: colors.infoBorder },
    completed: { bg: colors.successSurface, fg: colors.successInk, border: colors.successBorder },
    no_show: { bg: colors.warningSurface, fg: colors.warningInk, border: colors.warningBorder },
    cancelled: { bg: colors.dangerSurface, fg: colors.dangerInk, border: colors.dangerBorder },
  };
  const appointmentsByDay = bucketCalendarAppointments(days, appointments);
  const groups = days.map((day) => ({
    day,
    holiday: holidays.find((h) => h.date === day),
    blocks: blocks.filter((b) =>
      b.external
        ? googleBlockOnDay(b, day)
        : day >= b.startDate &&
          day <= b.endDate &&
          (b.kind === "full_period" ||
            b.weekdays.some((w) => w === weekdays[civilDate(day).getDay()])),
    ),
    appointments: appointmentsByDay.get(day) ?? [],
  }));
  const appointmentChip = (a: Appointment, placement?: ViewStyle) => {
    const tone = tones[a.status];
    const conflict = appointmentConflictsWithGoogle(a, blocks);
    return (
      <Pressable
        key={a.id}
        accessibilityRole="button"
        accessibilityLabel={
          timeOfDay(a.startsAt) +
          ", " +
          a.patientName +
          ", " +
          statusLabels[a.status].label +
          (conflict ? ", " + googleCalendarConflictLabel : "")
        }
        onPress={() => onInspect(a)}
        style={({ pressed }) => [
          styles.event,
          { backgroundColor: tone.bg, borderColor: tone.border, opacity: pressed ? 0.7 : 1 },
          placement,
        ]}
      >
        <Text numberOfLines={placement ? 2 : 3} style={[styles.eventText, { color: tone.fg }]}>
          {timeOfDay(a.startsAt)} · {a.patientName}
          {conflict ? " · " + googleCalendarConflictLabel : ""}
        </Text>
      </Pressable>
    );
  };
  const dayNumber = (day: string) => (
    <View style={[styles.dayNumber, day === today && { backgroundColor: colors.primary }]}>
      <Text
        style={[
          styles.dayNumberText,
          { color: day === today ? colors.primaryForeground : colors.text },
        ]}
      >
        {Number(day.slice(-2))}
      </Text>
    </View>
  );
  const markers = (group: (typeof groups)[number]) => (
    <>
      {group.holiday ? (
        <Text
          style={[
            styles.marker,
            { backgroundColor: colors.warningSurface, color: colors.warningInk },
          ]}
        >
          {group.holiday.name}
          {group.holiday.blocked ? " · Bloqueado" : ""}
        </Text>
      ) : null}
      {group.blocks.map((b) => (
        <Text
          key={b.id}
          style={[styles.marker, { backgroundColor: colors.surfaceSubtle, color: colors.muted }]}
        >
          {b.reason || "Bloqueio"}
          {b.external && " · " + googleCalendarReadOnlyLabel}
          {b.kind === "daily_window" && b.startTime && b.endTime
            ? " · " + b.startTime + "–" + b.endTime
            : ""}
        </Text>
      ))}
    </>
  );
  return (
    <View style={[styles.frame, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <ScrollView
        horizontal
        style={styles.horizontal}
        contentContainerStyle={{ alignItems: "flex-start" }}
        accessibilityLabel={
          period === "day"
            ? "Agenda em dia"
            : period === "week"
              ? "Agenda em semana"
              : "Agenda em mês"
        }
        showsHorizontalScrollIndicator={period !== "day"}
      >
        <View style={{ width: totalWidth }}>
          <View
            style={[
              styles.row,
              {
                backgroundColor: colors.surfaceSubtle,
                borderBottomColor: colors.border,
                borderBottomWidth: 1,
              },
            ]}
          >
            {!month && <View style={{ width: gutter }} />}
            {days.slice(0, month ? 7 : days.length).map((day) => (
              <View key={day} style={[styles.columnHead, { width: dayWidth }]}>
                <Text style={[styles.weekday, { color: colors.muted }]}>
                  {weekdayLabel.format(civilDate(day))}
                </Text>
                {!month && dayNumber(day)}
              </View>
            ))}
          </View>
          {month ? (
            Array.from({ length: Math.ceil(groups.length / 7) }, (_, index) => (
              <View key={index} style={styles.row}>
                {groups.slice(index * 7, index * 7 + 7).map((group) => (
                  <View
                    key={group.day}
                    style={[
                      styles.monthCell,
                      {
                        width: dayWidth,
                        borderColor: colors.border,
                        backgroundColor:
                          group.day.slice(0, 7) !== selectedDate.slice(0, 7)
                            ? colors.surfaceSubtle
                            : colors.surface,
                      },
                    ]}
                  >
                    <View style={styles.monthHeader}>
                      {dayNumber(group.day)}
                      {onCreate ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={
                            "Novo agendamento em " + fullDateLabel.format(civilDate(group.day))
                          }
                          onPress={() => onCreate(group.day, "09:00")}
                          style={styles.addButton}
                        >
                          <Icon name="plus" size={17} color={colors.primary} />
                        </Pressable>
                      ) : null}
                    </View>
                    {markers(group)}
                    {group.appointments.map((a) => appointmentChip(a))}
                  </View>
                ))}
              </View>
            ))
          ) : (
            <View style={styles.row}>
              <View style={{ width: gutter }}>
                {calendarHours.map((hour) => (
                  <Text key={hour} style={[styles.hour, { color: colors.muted }]}>
                    {String(hour).padStart(2, "0")}:00
                  </Text>
                ))}
                <Text style={[styles.hourEnd, { color: colors.muted }]}>20:00</Text>
              </View>
              {groups.map((group) => {
                const { timed, outside } = layoutDayAppointments(group.appointments);
                const shaded =
                  group.holiday?.blocked ||
                  group.blocks.some((b) => !b.external && b.kind === "full_period");
                return (
                  <View
                    key={group.day}
                    style={{ width: dayWidth, borderLeftWidth: 1, borderLeftColor: colors.border }}
                  >
                    <View
                      style={{
                        height: timelineHeight,
                        backgroundColor: shaded ? colors.warningSurface : colors.surface,
                      }}
                    >
                      {calendarHours.map((hour) => {
                        const time = String(hour).padStart(2, "0") + ":00";
                        const style = [styles.hourSlot, { borderBottomColor: colors.border }];
                        return onCreate ? (
                          <Pressable
                            key={hour}
                            accessibilityRole="button"
                            accessibilityLabel={
                              "Agendar em " +
                              fullDateLabel.format(civilDate(group.day)) +
                              " às " +
                              time
                            }
                            onPress={() => onCreate(group.day, time)}
                            style={({ pressed }) => [
                              ...style,
                              pressed && { backgroundColor: colors.accentSurface },
                            ]}
                          />
                        ) : (
                          <View key={hour} style={style} />
                        );
                      })}
                      {group.blocks.map((block) => {
                        const external = googleBlockMinutes(block, group.day);
                        const window =
                          external ??
                          (block.kind === "daily_window" && block.startTime && block.endTime
                            ? {
                                start: minutesOfTime(block.startTime),
                                end: minutesOfTime(block.endTime),
                              }
                            : null);
                        if (!window) return null;
                        const top = Math.max(0, timelineFraction(window.start)) * timelineHeight;
                        const bottom = Math.min(1, timelineFraction(window.end)) * timelineHeight;
                        return bottom > top ? (
                          <View
                            key={block.id}
                            pointerEvents="none"
                            style={{
                              position: "absolute",
                              left: 0,
                              right: 0,
                              top,
                              height: bottom - top,
                              borderTopWidth: 1,
                              borderBottomWidth: 1,
                              borderColor: colors.warningBorder,
                              backgroundColor: colors.warningSurface,
                              opacity: 0.8,
                            }}
                          />
                        ) : null;
                      })}
                      {timed.map(({ appointment, start, end, lane, columns }) => {
                        const cellWidth = (dayWidth - 1) / columns;
                        const top = timelineFraction(start) * timelineHeight;
                        const height = Math.min(
                          timelineHeight - top,
                          Math.max(
                            24,
                            (timelineFraction(Math.min(end, timelineEnd)) -
                              timelineFraction(start)) *
                              timelineHeight,
                          ),
                        );
                        return appointmentChip(appointment, {
                          position: "absolute",
                          top,
                          height,
                          left: lane * cellWidth + 2,
                          width: Math.max(1, cellWidth - 4),
                        });
                      })}
                      {group.day === today && minute >= timelineStart && minute < timelineEnd ? (
                        <View
                          pointerEvents="none"
                          style={{
                            position: "absolute",
                            top: timelineFraction(minute) * timelineHeight,
                            left: 0,
                            right: 0,
                            borderTopWidth: 2,
                            borderTopColor: colors.danger,
                          }}
                        />
                      ) : null}
                    </View>
                    <View style={styles.markers}>
                      {markers(group)}
                      {outside.map((a) => appointmentChip(a))}
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderWidth: 1, borderRadius: 12, overflow: "hidden" },
  horizontal: { flexGrow: 0 },
  row: { flexDirection: "row", alignItems: "stretch" },
  columnHead: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 4,
    padding: 6,
    minHeight: 44,
  },
  weekday: { fontSize: 12, fontWeight: "500", textTransform: "capitalize" },
  dayNumber: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  dayNumberText: { fontSize: 14, fontWeight: "600" },
  hour: { height: hourHeight, textAlign: "right", paddingTop: 4, paddingRight: 8, fontSize: 11 },
  hourEnd: { textAlign: "right", paddingRight: 8, fontSize: 11 },
  hourSlot: { height: hourHeight, borderBottomWidth: StyleSheet.hairlineWidth },
  event: { borderWidth: 1, borderRadius: 6, padding: 3, overflow: "hidden" },
  eventText: { fontSize: 11, fontWeight: "500", lineHeight: 14 },
  monthCell: {
    minHeight: 112,
    padding: 5,
    gap: 4,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  monthHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 2,
  },
  addButton: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  marker: { borderRadius: 4, fontSize: 11, padding: 4, lineHeight: 15 },
  markers: { padding: 4, gap: 4 },
});
