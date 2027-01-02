import { useClinicalAlert } from "../clinical-alert";
import {
  appointmentConflictsWithGoogle,
  googleBlockLabel,
  googleBlockOnDay,
  googleCalendarConflictLabel,
  googleCalendarReadOnlyLabel,
} from "@pluma/client-runtime/google-calendar";
import { useLayoutEffect, useRef, useState } from "react";
import { useDisplayClock } from "../display-clock";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { consultationSchema } from "@pluma/contracts/consultation";
import {
  calendarDays,
  calendarDayWindow,
  clinicLocalDateTime,
  clinicTimeZone,
  localCalendarDay,
  parseClinicDateTime,
  civilDate,
  moveCalendarPeriod,
} from "@pluma/shared/agenda-calendar";
import { formatDate } from "@pluma/shared/patient-display";
import {
  appointmentSchema,
  type Appointment,
  type AppointmentStatus,
} from "@pluma/contracts/appointment";
import {
  availableSlotSchema,
  clinicLocationSchema,
  clinicServiceSchema,
  scheduleBlockSchema,
  holidayOverrideSchema,
  type WaitlistEntry,
} from "@pluma/contracts/clinical/schedule";
import type { ScreenProps } from "../navigation";
import { Icon } from "../icons";
import { useTheme } from "../theme";
import {
  Action,
  ActionRow,
  Avatar,
  Badge,
  Dialog,
  EmptyState,
  Field,
  FilterChip,
  IconButton,
  Message,
  Screen,
  SearchField,
  Section,
  SelectField,
  SegmentedControl,
  type BadgeTone,
} from "../ui";
import { DateField } from "../date-field";
import { Choices, dateTime, Load, Row, Save, useSubmittedSearch } from "./controls";
import { WaitingList } from "./waitlist";
import { saveReviewedAppointment } from "./appointment-save";
import { CalendarGrid } from "./calendar";
import { Skeleton } from "../skeleton";

const appointmentDateTimeFormatter = new Intl.DateTimeFormat("pt-BR", {
  timeZone: clinicTimeZone,
  dateStyle: "short",
  timeStyle: "short",
});

const todayHeadingFormatter = new Intl.DateTimeFormat("pt-BR", {
  timeZone: clinicTimeZone,
  weekday: "long",
  day: "numeric",
  month: "long",
});

const fullDayFormatter = new Intl.DateTimeFormat("pt-BR", {
  weekday: "long",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

function appointmentTime(instant: string) {
  return clinicLocalDateTime(new Date(instant)).slice(11, 16);
}
function appointmentDateTime(instant: string) {
  return appointmentDateTimeFormatter.format(new Date(instant));
}
const statuses: Record<AppointmentStatus, { label: string; tone: BadgeTone }> = {
  scheduled: { label: "Agendado", tone: "blue" },
  in_progress: { label: "Em atendimento", tone: "primary" },
  completed: { label: "Concluído", tone: "green" },
  cancelled: { label: "Cancelado", tone: "red" },
  no_show: { label: "Faltou", tone: "amber" },
};

const statusOptions: ReadonlyArray<readonly [AppointmentStatus | "", string]> = [
  ["", "Todos"],
  ...Object.entries(statuses).map(
    ([id, item]) =>
      [Schema.decodeUnknownSync(appointmentSchema.fields.status)(id), item.label] as const,
  ),
];

const queueFilters: ReadonlyArray<{
  id: string;
  label: string;
  statuses: readonly AppointmentStatus[] | null;
}> = [
  { id: "all", label: "Todos", statuses: null },
  { id: "waiting", label: "Aguardando", statuses: ["scheduled"] },
  { id: "active", label: "Em atendimento", statuses: ["in_progress"] },
  { id: "done", label: "Concluídos", statuses: ["completed"] },
];

const encounterList = Schema.Struct({
  encounters: Schema.Array(
    consultationSchema.pipe(Schema.fieldsAssign({ patientName: Schema.String })),
  ),
});

const shortDateFormatter = new Intl.DateTimeFormat("pt-BR", {
  weekday: "short",
  day: "2-digit",
  month: "short",
});

const monthFormatter = new Intl.DateTimeFormat("pt-BR", {
  month: "long",
  year: "numeric",
});

export function Dashboard({ hub, open, user }: ScreenProps) {
  const { colors } = useTheme();
  const nowMs = useDisplayClock(30_000);
  const today = localCalendarDay(new Date(nowMs));
  const [queueFilter, setQueueFilter] = useState("all");
  const canWrite = roleHasPermission(user.role, "clinical:write");
  const canSchedule = roleHasPermission(user.role, "schedule:write");
  const canReadRecords = roleHasPermission(user.role, "records:read");
  const canReadPatients = roleHasPermission(user.role, "patients:read");
  const data = useQuery({
    queryKey: ["dashboard", today],
    queryFn: ({ signal }) => hub.agenda.getDashboardQueue(calendarDayWindow(today), signal),
  });
  const formattedToday = todayHeadingFormatter.format(new Date(nowMs));

  return (
    <Screen
      title="Painel do dia"
      subtitle={formattedToday}
      action={
        <ActionRow>
          {canReadPatients ? (
            <Action
              size="sm"
              variant="secondary"
              icon="search"
              label="Buscar paciente"
              onPress={() => open({ name: "patients" })}
            />
          ) : null}
          {canReadRecords ? (
            <Action
              size="sm"
              variant="secondary"
              icon="list-todo"
              label="Pendências"
              onPress={() => open({ name: "pending" })}
            />
          ) : null}
        </ActionRow>
      }
    >
      <Load query={data}>
        {({ todayAppointments, worklist }) => {
          const hasWorklistItems =
            Boolean(worklist) &&
            (worklist!.openEncounters > 0 ||
              worklist!.undeliveredDocuments > 0 ||
              worklist!.pendingExams > 0 ||
              worklist!.pendingReturns > 0);
          const activeFilter =
            queueFilters.find((item) => item.id === queueFilter) ?? queueFilters[0];
          const next = todayAppointments.find(
            (item) => item.status === "in_progress" || item.status === "scheduled",
          );
          const remainingAppointments = todayAppointments.filter((item) => item.id !== next?.id);
          const visibleAppointments = remainingAppointments.filter(
            (item) => !activeFilter?.statuses || activeFilter.statuses.includes(item.status),
          );
          const renderAppointment = (appointment: (typeof todayAppointments)[number]) => {
            const isNext = appointment.id === next?.id;
            const isLate =
              appointment.status === "scheduled" &&
              Date.parse(appointment.startsAt) + 5 * 60_000 < nowMs;
            const statusMeta = statuses[appointment.status];
            return (
              <Pressable
                key={appointment.id}
                accessibilityRole="button"
                accessibilityLabel={
                  appointment.patientId
                    ? "Abrir prontuário de " + appointment.patientName
                    : "Abrir agenda"
                }
                onPress={() =>
                  open(
                    appointment.patientId
                      ? { name: "chart", patientId: appointment.patientId }
                      : { name: "agenda" },
                  )
                }
                style={({ pressed }) => [
                  styles.appointmentCard,
                  {
                    backgroundColor: isNext
                      ? colors.primaryTintSubtle
                      : pressed
                        ? colors.surfaceSubtle
                        : colors.surface,
                    borderColor: isNext ? colors.primaryBorder : colors.border,
                  },
                ]}
              >
                <View style={styles.appointmentTop}>
                  <View style={styles.timeBadgeRow}>
                    <Icon name="clock-3" size={14} color={colors.primary} />
                    <Text style={[styles.timeText, { color: colors.text }]}>
                      {appointmentTime(appointment.startsAt)}
                    </Text>
                    <Text style={[styles.durationText, { color: colors.muted }]}>
                      · {appointment.durationMinutes} min
                      {appointment.status === "cancelled" || appointment.status === "no_show"
                        ? ""
                        : ` · ${statusMeta.label}`}
                    </Text>
                  </View>
                  <View style={styles.badgeCluster}>
                    {isLate ? <Badge tone="amber">Atrasado</Badge> : null}
                    {appointment.status === "cancelled" || appointment.status === "no_show" ? (
                      <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                    ) : null}
                  </View>
                </View>

                <View style={styles.appointmentBody}>
                  <Avatar name={appointment.patientName} size={36} />
                  <View style={styles.appointmentCopy}>
                    <Text style={[styles.appointmentPatient, { color: colors.text }]}>
                      {appointment.patientName}
                    </Text>
                    <Text
                      numberOfLines={2}
                      style={[styles.appointmentReason, { color: colors.muted }]}
                    >
                      {appointment.reason || "Sem motivo informado"}
                    </Text>
                  </View>
                </View>

                {canWrite &&
                appointment.patientId &&
                (appointment.status === "scheduled" || appointment.status === "in_progress") ? (
                  <ActionRow>
                    <Save
                      size="sm"
                      icon="clipboard-list"
                      label={
                        appointment.status === "scheduled"
                          ? "Iniciar atendimento"
                          : "Retomar atendimento"
                      }
                      run={() => {
                        if (!appointment.patientId) throw new Error("Vincule um paciente.");
                        return hub.consultations.startConsultation({
                          appointmentId: appointment.id,
                          patientId: appointment.patientId,
                        });
                      }}
                      done={(r) =>
                        open({
                          name: "chart",
                          patientId: r.consultation.patientId,
                          encounterId: r.consultation.id,
                          initialTab: "consultation",
                        })
                      }
                    />
                  </ActionRow>
                ) : null}
              </Pressable>
            );
          };
          return (
            <>
              {hasWorklistItems && worklist ? (
                <Section title="Resumo do dia" icon="clipboard-list">
                  <View style={styles.filterRow}>
                    <FilterChip
                      label="Atendimentos abertos"
                      count={worklist.openEncounters}
                      active={false}
                      onPress={() => open({ name: "encounters" })}
                    />
                    <FilterChip
                      label="Docs não entregues"
                      count={worklist.undeliveredDocuments}
                      active={false}
                      onPress={() => open({ name: "encounters" })}
                    />
                    <FilterChip
                      label="Exames pendentes"
                      count={worklist.pendingExams}
                      active={false}
                      onPress={() => open({ name: "pending" })}
                    />
                    <FilterChip
                      label="Retornos pendentes"
                      count={worklist.pendingReturns}
                      active={false}
                      onPress={() => open({ name: "pending", tab: "returns" })}
                    />
                  </View>
                </Section>
              ) : null}
              {next ? (
                <Section
                  title="Próximo atendimento"
                  icon="calendar-clock"
                  action={
                    remainingAppointments.length === 0 ? (
                      <Action
                        size="sm"
                        variant="secondary"
                        label="Ver agenda"
                        onPress={() => open({ name: "agenda" })}
                      />
                    ) : undefined
                  }
                >
                  <View style={styles.listStack}>{renderAppointment(next)}</View>
                </Section>
              ) : (
                <Section
                  title="Próximo atendimento"
                  icon="calendar-clock"
                  action={
                    remainingAppointments.length === 0 ? (
                      <Action
                        size="sm"
                        variant="secondary"
                        label="Ver agenda"
                        onPress={() => open({ name: "agenda" })}
                      />
                    ) : undefined
                  }
                >
                  <EmptyState
                    icon={todayAppointments.length ? "circle-check" : "calendar-days"}
                    title={
                      todayAppointments.length ? "Fila do dia concluída" : "Agenda de hoje livre"
                    }
                    action={
                      canSchedule ? (
                        <Action
                          size="sm"
                          icon="calendar-plus"
                          label="Agendar horário"
                          onPress={() => open({ name: "agenda", startNew: true })}
                        />
                      ) : undefined
                    }
                  >
                    {todayAppointments.length
                      ? "Nenhum atendimento aguardando ou em andamento hoje."
                      : "Nenhum atendimento agendado para hoje."}
                  </EmptyState>
                </Section>
              )}

              {remainingAppointments.length > 0 ? (
                <Section
                  title="Fila do dia"
                  icon="calendar-days"
                  action={
                    <Action
                      size="sm"
                      variant="secondary"
                      label="Ver agenda"
                      onPress={() => open({ name: "agenda" })}
                    />
                  }
                >
                  <View style={styles.filterRow}>
                    {queueFilters.map((filter) => {
                      const count = remainingAppointments.filter(
                        (item) => !filter.statuses || filter.statuses.includes(item.status),
                      ).length;
                      return (
                        <FilterChip
                          key={filter.id}
                          label={filter.label}
                          count={count}
                          active={queueFilter === filter.id}
                          onPress={() => setQueueFilter(filter.id)}
                        />
                      );
                    })}
                  </View>

                  {visibleAppointments.length > 0 ? (
                    <View style={styles.listStack}>
                      {visibleAppointments.map(renderAppointment)}
                    </View>
                  ) : (
                    <EmptyState icon="calendar-days" title="Nenhum agendamento neste filtro">
                      Altere o filtro acima para ver outros horários do dia.
                    </EmptyState>
                  )}
                </Section>
              ) : null}
            </>
          );
        }}
      </Load>
    </Screen>
  );
}

export function AppointmentForm({
  hub,
  user,
  appointment,
  seed,
  initialStart,
  initialClinician,
  returnPatient,
  close,
}: Pick<ScreenProps, "hub" | "user"> & {
  appointment?: Appointment;
  seed?: WaitlistEntry;
  initialStart?: { day: string; time: string };
  initialClinician?: string;
  returnPatient?: { id: string; fullName: string };
  close: () => void;
}) {
  const showAlert = useClinicalAlert();
  const [access] = useState(() => ({ hub, userId: user.id, epoch: hub.http.accessEpoch() }));
  const live = useRef<Pick<typeof access, "hub" | "userId"> | null>(null);
  useLayoutEffect(() => {
    live.current = { hub, userId: user.id };
    return () => {
      live.current = null;
    };
  }, [hub, user.id]);
  const [name, setName] = useState(
    appointment?.patientName ?? seed?.patientName ?? returnPatient?.fullName ?? "",
  );
  const [patientId, setId] = useState<string | null>(
    appointment?.patientId ?? seed?.patientId ?? returnPatient?.id ?? null,
  );
  const [day, setDay] = useState(
    appointment
      ? localCalendarDay(new Date(appointment.startsAt))
      : (initialStart?.day ?? localCalendarDay(new Date())),
  );
  const [time, setTime] = useState(
    appointment
      ? clinicLocalDateTime(new Date(appointment.startsAt)).slice(11, 16)
      : (initialStart?.time ?? ""),
  );
  const [length, setLength] = useState(String(appointment?.durationMinutes ?? 30));
  const [reason, setReason] = useState(appointment?.reason ?? (returnPatient ? "Retorno" : ""));
  const [note, setNote] = useState(
    appointment?.notes ?? (returnPatient ? "Criado a partir do prontuário." : ""),
  );
  const [status, setStatus] = useState<AppointmentStatus>(appointment?.status ?? "scheduled");
  const [statusReason, setStatusReason] = useState(appointment?.statusReason ?? "");
  const [key] = useState(() => hub.newRequestId());
  const [overlapReason, setOverlapReason] = useState("");
  const canClinical = roleHasPermission(user.role, "clinical:write");
  const [selectedClinician, setClinician] = useState(
    appointment?.clinicianUserId ??
      seed?.clinicianUserId ??
      initialClinician ??
      (canClinical ? user.id : ""),
  );
  const [locationId, setLocation] = useState(appointment?.locationId ?? "");
  const [serviceId, setService] = useState(appointment?.serviceId ?? seed?.serviceId ?? "");
  const [modality, setModality] = useState<"in_person" | "telemedicine">(
    appointment?.modality ?? "in_person",
  );
  const [teamContext, setContext] = useState(appointment?.teamContext ?? "");
  const [showSlots, setShowSlots] = useState(false);
  const staff = useQuery({
    queryKey: ["schedule-professionals"],
    queryFn: () =>
      hub.request(
        "/api/schedule/professionals",
        Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
      ),
  });
  const clinicianUserId =
    selectedClinician || (canClinical ? user.id : (staff.data?.[0]?.id ?? ""));
  const services = useQuery({
    queryKey: ["services"],
    queryFn: () => hub.request("/api/schedule/services", Schema.Array(clinicServiceSchema)),
  });
  const locations = useQuery({
    queryKey: ["locations"],
    queryFn: () => hub.request("/api/schedule/locations", Schema.Array(clinicLocationSchema)),
  });
  const zone = clinicTimeZone;
  const slots = useQuery({
    queryKey: ["schedule-slots", day, length, clinicianUserId, locationId, serviceId],
    enabled: showSlots && Boolean(clinicianUserId),
    queryFn: () =>
      hub.request(
        "/api/schedule/slots?" +
          new URLSearchParams({
            fromDate: day,
            toDate: day,
            durationMinutes: length,
            clinicianUserId,
            timeZone: zone,
            ...(locationId ? { locationId } : {}),
            ...(serviceId ? { serviceId } : {}),
          }),
        Schema.Array(availableSlotSchema),
      ),
  });
  const matches = useQuery({
    queryKey: ["match", name],
    queryFn: () => hub.patients.listPatients(name, { limit: 5 }),
    enabled: name.trim().length >= 2 && !patientId,
  });
  const save = async () => {
    if (!patientId && (appointment?.patientId || !appointment || name !== appointment.patientName))
      throw new Error("Selecione o paciente correto no cadastro antes de salvar.");
    const wall = day + "T" + time;
    const start =
      appointment && wall === clinicLocalDateTime(new Date(appointment.startsAt)).slice(0, 16)
        ? new Date(appointment.startsAt)
        : parseClinicDateTime(wall);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !/^\d{2}:\d{2}$/.test(time) ||
      !start ||
      localCalendarDay(start) !== day
    )
      throw new Error("Confira a data e o horário local.");
    const duration = Number(length);
    if (!Number.isInteger(duration) || duration < 5 || duration > 480)
      throw new Error("A duração deve ser de 5 a 480 minutos.");
    const startsAt = start.toISOString();

    const requiresReview =
      (status === "scheduled" || status === "in_progress" || status === "completed") &&
      (!appointment ||
        Date.parse(appointment.startsAt) !== start.getTime() ||
        (appointment.status !== "scheduled" && status === "scheduled") ||
        appointment.durationMinutes !== duration ||
        clinicianUserId !== appointment.clinicianUserId ||
        locationId !== (appointment.locationId ?? "") ||
        serviceId !== (appointment.serviceId ?? ""));
    const data = {
      patientName: name,
      patientId,
      startsAt,
      durationMinutes: duration,
      reason,
      notes: note,
      clinicianUserId,
      serviceId: serviceId || null,
      locationId: locationId || null,
      modality,
      ...(canClinical ? { teamContext } : {}),
    };
    return saveReviewedAppointment(
      hub,
      { ...data, requestId: key },
      {
        ...(appointment && { appointmentId: appointment.id }),
        ...(seed && { waitlistId: seed.id }),
        status,
        statusReason,
        requiresReview,
        overlapReason,
        accessEpoch: access.epoch,
        isCurrent: () =>
          hub === access.hub &&
          live.current?.hub === access.hub &&
          live.current.userId === access.userId,
        confirm: (warnings, reviewedReason) =>
          new Promise<boolean>((resolve) =>
            showAlert(
              "Conflito de agenda",
              warnings.map((warning) => warning.message).join("\n") +
                "\nMotivo do encaixe: " +
                reviewedReason,
              [
                { text: "Voltar", style: "cancel", onPress: () => resolve(false) },
                { text: "Confirmar agendamento", onPress: () => resolve(true) },
              ],
              { cancelable: true, onDismiss: () => resolve(false) },
            ),
          ),
      },
    );
  };
  return (
    <>
      <Field
        label="Nome do paciente"
        placeholder="Digite para buscar no cadastro"
        value={name}
        editable={!returnPatient}
        onChangeText={(v) => {
          setName(v);
          setId(null);
        }}
      />
      {patientId ? <Message muted>Paciente vinculado ao prontuário.</Message> : null}
      {!patientId && matches.data?.patients.length ? (
        <Section subtle title="Pacientes encontrados">
          {matches.data.patients.map((p, index) => (
            <Row
              key={p.id}
              avatar={p.fullName}
              title={p.fullName}
              detail={formatDate(p.dateOfBirth) + " · " + p.documentId}
              last={index === matches.data.patients.length - 1}
              onPress={() => {
                setName(p.fullName);
                setId(p.id);
              }}
            />
          ))}
        </Section>
      ) : null}
      <Message>Horário de Brasília.</Message>
      <View style={styles.fieldRow}>
        <View style={styles.fieldHalf}>
          <DateField label="Data" value={day} onChangeText={setDay} clearable={false} />
        </View>
        <View style={styles.fieldHalf}>
          <DateField
            label="Horário"
            format="time"
            value={time}
            onChangeText={setTime}
            clearable={false}
          />
        </View>
      </View>
      <Field
        label="Motivo do encaixe (se houver conflito)"
        value={overlapReason}
        onChangeText={setOverlapReason}
      />
      <Field
        label="Duração (minutos)"
        value={length}
        keyboardType="number-pad"
        onChangeText={setLength}
      />
      {staff.data?.length ? (
        <SelectField
          label="Profissional"
          value={clinicianUserId}
          options={staff.data.map((p) => [p.id, p.name] as const)}
          onChange={setClinician}
        />
      ) : null}
      <SelectField
        label="Serviço"
        value={serviceId}
        options={[
          ["", "Sem serviço"],
          ...(services.data ?? [])
            .filter((s) => s.active || s.id === serviceId)
            .map((s) => [s.id, s.name] as const),
        ]}
        onChange={(id) => {
          setService(id);
          const service = services.data?.find((s) => s.id === id);
          if (service) setLength(String(service.durationMinutes));
        }}
      />
      <SelectField
        label="Local"
        value={locationId}
        options={[
          ["", "Sem local"],
          ...(locations.data ?? [])
            .filter((l) => l.active || l.id === locationId)
            .map((l) => [l.id, l.name] as const),
        ]}
        onChange={setLocation}
      />
      <View style={styles.choiceGroup}>
        <Message strong>Modalidade</Message>
        <Choices
          label="Modalidade"
          variant="segmented"
          value={modality}
          values={[
            ["in_person", "Presencial"],
            ["telemedicine", "Telemedicina"],
          ]}
          change={setModality}
        />
      </View>
      <Action
        variant="soft"
        size="sm"
        icon="clock-3"
        label={showSlots ? "Ocultar horários sugeridos" : "Ver horários disponíveis"}
        onPress={() => setShowSlots(!showSlots)}
      />
      {showSlots ? (
        <Section subtle title="Horários disponíveis">
          <Load query={slots}>
            {(r) =>
              r.length ? (
                <View style={styles.slotGrid}>
                  {r.map((slot) => {
                    const t = new Date(slot.startsAt);
                    const slotLabel = appointmentTime(slot.startsAt);
                    return (
                      <FilterChip
                        key={slot.startsAt + (slot.locationId ?? "")}
                        label={slotLabel}
                        active={time === slotLabel}
                        onPress={() => {
                          setDay(localCalendarDay(t));
                          setTime(clinicLocalDateTime(t).slice(11, 16));
                          setLocation(slot.locationId ?? "");
                          setShowSlots(false);
                        }}
                      />
                    );
                  })}
                </View>
              ) : (
                <Message muted>Nenhum horário disponível nesta data.</Message>
              )
            }
          </Load>
        </Section>
      ) : null}
      {canClinical ? (
        <Field label="Contexto para a equipe" value={teamContext} onChangeText={setContext} />
      ) : null}
      <Field label="Motivo" value={reason} onChangeText={setReason} />
      <Field label="Observações" value={note} onChangeText={setNote} multiline />
      {appointment && appointment.status !== "in_progress" && appointment.status !== "completed" ? (
        <View style={styles.choiceGroup}>
          <Message strong>Situação</Message>
          <Choices
            label="Situação"
            variant="segmented"
            value={status}
            change={setStatus}
            values={[
              ["scheduled", "Agendado"],
              ["no_show", "Falta"],
              ["cancelled", "Cancelado"],
            ]}
          />
        </View>
      ) : null}
      {status === "no_show" || status === "cancelled" ? (
        <Field label="Justificativa" value={statusReason} onChangeText={setStatusReason} />
      ) : null}
      <ActionRow>
        <Save
          icon="check"
          label="Salvar agendamento"
          run={save}
          done={close}
          disabled={!name.trim() || !time}
        />
        <Action label="Cancelar" variant="secondary" onPress={close} />
      </ActionRow>
    </>
  );
}

type Period = "day" | "week" | "month" | "all" | "wait";

export function Agenda(props: ScreenProps & { startNew?: boolean }) {
  const { hub, user, open, startNew } = props;
  const { colors } = useTheme();
  const [period, setPeriod] = useState<Period>("all");
  const [day, setDay] = useState(localCalendarDay(new Date()));
  const [listScope, setListScope] = useState<"upcoming" | "day" | "all">("upcoming");
  const [status, setStatus] = useState<AppointmentStatus | "">("");
  const [clinician, setClinician] = useState("");
  const canWrite = roleHasPermission(user.role, "clinical:write");
  const canSchedule = roleHasPermission(user.role, "schedule:write");
  const [editing, setEditing] = useState<Appointment | "new" | null>(() =>
    startNew && canSchedule ? "new" : null,
  );
  const [inspected, setInspected] = useState<Appointment | null>(null);
  const [seed, setSeed] = useState<WaitlistEntry | null>(null);
  const [initialStart, setInitialStart] = useState<{ day: string; time: string } | undefined>(() =>
    startNew ? { day: localCalendarDay(new Date()), time: "09:00" } : undefined,
  );
  const [offset, setOffset] = useState(0);
  const visual = period === "day" || period === "week" || period === "month";
  const days = calendarDays(visual ? period : "day", day);
  const first = days[0] ?? day;
  const last = days.at(-1) ?? day;
  const dateInput =
    visual || listScope === "day"
      ? {
          startsFrom: calendarDayWindow(first).startsFrom,
          startsBefore: calendarDayWindow(last).startsBefore,
        }
      : listScope === "upcoming"
        ? { startsFrom: calendarDayWindow(localCalendarDay(new Date())).startsFrom }
        : {};
  const data = useQuery({
    queryKey: ["agenda", period, day, listScope, status, clinician, visual ? 0 : offset],
    enabled: period !== "wait",
    queryFn: async ({ signal }) => {
      const query = {
        ...dateInput,
        ...(status ? { status } : {}),
        ...(clinician ? { clinicianUserId: clinician } : {}),
      };
      if (!visual) return hub.agenda.listAppointments({ ...query, limit: 50, offset }, signal);
      const appointments = await hub.agenda.listCalendarAppointments(query, signal);
      return { appointments, total: appointments.length };
    },
  });
  const professionals = useQuery({
    queryKey: ["schedule-professionals"],
    queryFn: () =>
      hub.request(
        "/api/schedule/professionals",
        Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
      ),
  });
  const blocks = useQuery({
    queryKey: ["schedule-blocks", "all"],
    enabled: period !== "wait",
    queryFn: () =>
      hub.request(
        "/api/schedule/blocks?" +
          new URLSearchParams({
            scope: "all",
            timeZone: clinicTimeZone,
          }),
        Schema.Array(scheduleBlockSchema),
      ),
  });
  const holidays = useQuery({
    queryKey: ["upcoming-holidays", first, days.length],
    enabled: visual,
    queryFn: () =>
      hub.request(
        "/api/schedule/holidays/upcoming?" +
          new URLSearchParams({ fromDate: first, days: String(days.length) }),
        Schema.Array(holidayOverrideSchema),
      ),
  });
  const visibleBlocks = (blocks.data ?? []).filter(
    (block) => !clinician || !block.clinicianUserId || block.clinicianUserId === clinician,
  );
  const googleBlocks = visibleBlocks.filter(
    (block) =>
      block.external &&
      (listScope === "day"
        ? googleBlockOnDay(block, day)
        : listScope !== "upcoming" ||
          Date.parse(block.external.endsAt) >
            Date.parse(calendarDayWindow(localCalendarDay(new Date())).startsFrom)),
  );
  function changePeriod(next: Period) {
    setPeriod(next);
    setOffset(0);
    setInspected(null);
  }
  function move(direction: number) {
    setDay(moveCalendarPeriod(visual ? period : "day", day, direction));
    setOffset(0);
  }
  function create(atDay = day, time?: string) {
    if (!canSchedule) return;
    const initialTime =
      time ??
      (atDay === localCalendarDay(new Date())
        ? clinicLocalDateTime(new Date()).slice(11, 16)
        : "09:00");
    setInitialStart({ day: atDay, time: initialTime });
    setSeed(null);
    setEditing("new");
  }
  function closeEdit() {
    setSeed(null);
    setInitialStart(undefined);
    setEditing(null);
  }
  const rawPeriodTitle =
    period === "month"
      ? monthFormatter.format(civilDate(day))
      : period === "week"
        ? shortDateFormatter.format(civilDate(first)) +
          " – " +
          shortDateFormatter.format(civilDate(last))
        : fullDayFormatter.format(civilDate(day));
  const periodTitle = rawPeriodTitle.charAt(0).toLocaleUpperCase("pt-BR") + rawPeriodTitle.slice(1);
  function renderAppointment(a: Appointment) {
    const statusMeta = statuses[a.status];
    return (
      <View
        key={a.id}
        style={[
          styles.appointmentCard,
          { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
        ]}
      >
        <View style={styles.appointmentTop}>
          <View style={styles.timeBadgeRow}>
            <Icon name="clock-3" size={14} color={colors.primary} />
            <Text style={[styles.timeText, { color: colors.text }]}>
              {period === "day" ? appointmentTime(a.startsAt) : appointmentDateTime(a.startsAt)}
            </Text>
            <Text style={[styles.durationText, { color: colors.muted }]}>
              · {a.durationMinutes} min · {statusMeta.label}
              {a.modality === "telemedicine" ? " · Telemedicina" : ""}
            </Text>
          </View>
          <View style={styles.badgeCluster}>
            {a.status === "cancelled" || a.status === "no_show" ? (
              <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
            ) : null}
            {appointmentConflictsWithGoogle(a, visibleBlocks) && (
              <Badge tone="amber">{googleCalendarConflictLabel}</Badge>
            )}
          </View>
        </View>
        <Pressable
          disabled={!a.patientId}
          onPress={() => {
            if (a.patientId) open({ name: "chart", patientId: a.patientId });
          }}
          style={styles.appointmentBody}
        >
          <Avatar name={a.patientName} size={36} />
          <View style={styles.appointmentCopy}>
            <Text style={[styles.appointmentPatient, { color: colors.text }]}>{a.patientName}</Text>
            <Text style={[styles.appointmentReason, { color: colors.muted }]}>
              {a.reason || "Sem motivo informado"}
            </Text>
          </View>
          {a.patientId ? <Icon name="chevron-right" size={17} color={colors.muted} /> : null}
        </Pressable>
        {canSchedule ? (
          <ActionRow>
            {canWrite && a.patientId && (a.status === "scheduled" || a.status === "in_progress") ? (
              <Save
                size="sm"
                icon="clipboard-list"
                label={a.status === "scheduled" ? "Iniciar atendimento" : "Retomar atendimento"}
                run={() => {
                  if (!a.patientId) throw new Error("Vincule um paciente.");
                  return hub.consultations.startConsultation({
                    appointmentId: a.id,
                    patientId: a.patientId,
                  });
                }}
                done={(r) =>
                  open({
                    name: "chart",
                    patientId: r.consultation.patientId,
                    encounterId: r.consultation.id,
                    initialTab: "consultation",
                  })
                }
              />
            ) : null}
            <Action
              size="sm"
              variant="secondary"
              label="Alterar"
              onPress={() => {
                setInspected(null);
                setEditing(a);
              }}
            />
          </ActionRow>
        ) : null}
      </View>
    );
  }
  return (
    <Screen
      title="Agenda"
      hideTitle
      action={
        <ActionRow>
          <Action
            variant="secondary"
            icon="list-todo"
            label={period === "wait" ? "Voltar à agenda" : "Lista de espera"}
            onPress={() => changePeriod(period === "wait" ? "all" : "wait")}
          />
          {roleHasPermission(user.role, "settings:read") ? (
            <Action
              variant="secondary"
              icon="sliders-horizontal"
              label="Configurações da agenda"
              onPress={() => open({ name: "settings", section: "schedule" })}
            />
          ) : null}
          {canSchedule ? (
            <Action icon="calendar-plus" label="Novo agendamento" onPress={() => create()} />
          ) : null}
        </ActionRow>
      }
    >
      {period === "wait" ? (
        <WaitingList
          {...props}
          canWrite={canSchedule}
          book={(entry) => {
            setSeed(entry);
            setInitialStart(undefined);
            setEditing("new");
          }}
        />
      ) : (
        <>
          <Section>
            <SegmentedControl
              label="Visualização da agenda"
              options={
                [
                  ["all", "Lista"],
                  ["day", "Dia"],
                  ["week", "Semana"],
                  ["month", "Mês"],
                ] as const
              }
              value={period}
              onChange={changePeriod}
            />
            {visual || listScope === "day" ? (
              <View
                style={[
                  styles.dateBar,
                  { borderColor: colors.border, backgroundColor: colors.surfaceSubtle },
                ]}
              >
                <View style={styles.dateBarNav}>
                  <IconButton
                    icon="chevron-left"
                    label="Período anterior"
                    onPress={() => move(-1)}
                  />
                  <Action
                    size="sm"
                    variant="secondary"
                    label="Hoje"
                    onPress={() => {
                      setDay(localCalendarDay(new Date()));
                      setOffset(0);
                    }}
                  />
                  <IconButton
                    icon="chevron-right"
                    label="Próximo período"
                    onPress={() => move(1)}
                  />
                </View>
                <Text style={[styles.dateBarTitle, { color: colors.text }]}>{periodTitle}</Text>
              </View>
            ) : null}
            {!visual ? (
              <Choices
                label="Período da lista"
                value={listScope}
                values={[
                  ["upcoming", "Próximos"],
                  ["day", "Por dia"],
                  ["all", "Todos"],
                ]}
                change={(value) => {
                  setListScope(value);
                  setOffset(0);
                }}
              />
            ) : null}
            {(professionals.data?.length ?? 0) > 1 || clinician ? (
              <SelectField
                label="Profissionais"
                value={clinician}
                options={[
                  ["", "Todos"],
                  ...(professionals.data ?? []).map((p) => [p.id, p.name] as const),
                ]}
                onChange={(value) => {
                  setClinician(value);
                  setOffset(0);
                }}
              />
            ) : null}
            {professionals.isError && (
              <Message error>Não foi possível carregar profissionais.</Message>
            )}
            <SelectField<AppointmentStatus | "">
              label="Status"
              value={status}
              options={statusOptions}
              onChange={(value) => {
                setStatus(value);
                setOffset(0);
              }}
            />
          </Section>
          <Load query={data}>
            {({ appointments, total }) => {
              return (
                <>
                  {visual ? (
                    blocks.isPending || holidays.isPending ? (
                      <Skeleton format="list" rows={2} />
                    ) : blocks.isError || holidays.isError ? (
                      <Section title="Agenda incompleta">
                        <Message error>
                          Não foi possível verificar bloqueios ou feriados. Nenhum horário é
                          apresentado como disponível.
                        </Message>
                        <Action
                          variant="secondary"
                          label="Tentar novamente"
                          onPress={() => {
                            void blocks.refetch();
                            void holidays.refetch();
                          }}
                        />
                      </Section>
                    ) : (
                      <CalendarGrid
                        period={period}
                        selectedDate={day}
                        days={days}
                        appointments={appointments}
                        blocks={visibleBlocks}
                        holidays={holidays.data}
                        statusLabels={statuses}
                        onCreate={canSchedule ? create : undefined}
                        onInspect={setInspected}
                      />
                    )
                  ) : null}
                  {!visual && googleBlocks.length > 0 && (
                    <Section title="Bloqueios do Google Agenda">
                      {googleBlocks.map((block) => (
                        <Row
                          key={block.id}
                          title={block.reason}
                          detail={googleBlockLabel(block) + " · " + googleCalendarReadOnlyLabel}
                        />
                      ))}
                    </Section>
                  )}
                  {!visual && blocks.isError && (
                    <Message error>Não foi possível carregar os bloqueios da agenda.</Message>
                  )}
                  <Section title={total === 1 ? "1 agendamento" : total + " agendamentos"}>
                    {!appointments.length ? (
                      <EmptyState icon="calendar-days" title="Nenhum agendamento neste período">
                        Escolha outra data ou cadastre um novo horário.
                      </EmptyState>
                    ) : (
                      <View style={styles.listStack}>{appointments.map(renderAppointment)}</View>
                    )}
                    {!visual && (offset > 0 || total > offset + 50) ? (
                      <ActionRow spread>
                        <Action
                          size="sm"
                          variant="secondary"
                          icon="chevron-left"
                          label="Anterior"
                          disabled={offset === 0}
                          onPress={() => setOffset(Math.max(0, offset - 50))}
                        />
                        <Message muted>
                          {offset + 1}–{Math.min(offset + 50, total)} de {total}
                        </Message>
                        <Action
                          size="sm"
                          variant="secondary"
                          icon="chevron-right"
                          label="Próxima"
                          disabled={total <= offset + 50}
                          onPress={() => setOffset(offset + 50)}
                        />
                      </ActionRow>
                    ) : null}
                  </Section>
                </>
              );
            }}
          </Load>
        </>
      )}
      {inspected && (
        <Dialog title="Detalhes do agendamento" onClose={() => setInspected(null)}>
          {renderAppointment(inspected)}
        </Dialog>
      )}
      {editing && (
        <Dialog
          title={editing === "new" ? "Novo agendamento" : "Alterar agendamento"}
          onClose={closeEdit}
        >
          <AppointmentForm
            key={editing === "new" ? "new" : editing.id}
            {...props}
            {...(editing === "new" ? {} : { appointment: editing })}
            {...(seed ? { seed } : {})}
            {...(initialStart ? { initialStart } : {})}
            {...(clinician ? { initialClinician: clinician } : {})}
            close={closeEdit}
          />
        </Dialog>
      )}
    </Screen>
  );
}

export function Encounters({ hub, user, open }: ScreenProps) {
  const term = useSubmittedSearch();
  const [filter, setFilter] = useState<"all" | "completed" | "in_progress" | "trash">("all");
  const params = new URLSearchParams();
  if (term.search) params.set("search", term.search);
  if (filter === "trash") params.set("trashed", "1");
  else if (filter !== "all") params.set("status", filter);
  const data = useQuery({
    queryKey: ["encounters", term.search, filter],
    queryFn: () => hub.request("/api/encounters?" + params.toString(), encounterList),
  });
  const canWrite = roleHasPermission(user.role, "clinical:write");
  return (
    <Screen
      title="Atendimentos"
      hideTitle
      icon="clipboard-list"
      action={
        canWrite ? (
          <Action
            size="sm"
            icon="plus"
            label="Novo atendimento"
            onPress={() => open({ name: "patients" })}
          />
        ) : undefined
      }
    >
      <Section>
        <View style={styles.searchRow}>
          <View style={styles.searchFlex}>
            <SearchField
              label="Buscar atendimento"
              placeholder="Buscar…"
              value={term.text}
              onChangeText={term.setText}
              onSubmitEditing={term.submit}
            />
          </View>
          <Action size="sm" variant="secondary" label="Buscar" onPress={term.submit} />
        </View>
        <Choices
          label="Situação"
          value={filter}
          change={setFilter}
          values={[
            ["all", "Todos"],
            ["in_progress", "Em andamento"],
            ["completed", "Concluídos"],
            ["trash", "Lixeira"],
          ]}
        />
      </Section>
      <Load query={data}>
        {({ encounters }) => (
          <Section
            title={encounters.length === 1 ? "1 atendimento" : `${encounters.length} atendimentos`}
          >
            {!encounters.length ? (
              <EmptyState icon="clipboard-list" title="Nenhum atendimento encontrado">
                Ajuste os filtros ou inicie um atendimento a partir de um paciente.
              </EmptyState>
            ) : (
              encounters.map((e, index) => (
                <View key={e.id} style={styles.encounterRow}>
                  <Row
                    avatar={e.patientName}
                    title={e.patientName}
                    detail={`${e.title || "Consulta"} · ${dateTime(e.startedAt)}${filter !== "trash" && e.status === "completed" ? " · Concluído" : ""}`}
                    badge={
                      filter === "trash" ? (
                        <Badge tone="red">Lixeira</Badge>
                      ) : e.status === "in_progress" ? (
                        <Badge tone="blue">Em andamento</Badge>
                      ) : undefined
                    }
                    last={index === encounters.length - 1 && !(canWrite && filter === "trash")}
                    onPress={
                      filter !== "trash"
                        ? () =>
                            open({
                              name: "chart",
                              patientId: e.patientId,
                              encounterId: e.id,
                              initialTab: "consultation",
                            })
                        : undefined
                    }
                  />
                  {canWrite && filter === "trash" ? (
                    <Save
                      size="sm"
                      variant="soft"
                      icon="rotate-ccw"
                      label="Restaurar atendimento"
                      confirm={e.title}
                      run={() =>
                        hub.request(
                          "/api/consultations/" + e.id + "/restore",
                          Schema.Struct({ consultation: consultationSchema }),
                          { method: "POST" },
                        )
                      }
                    />
                  ) : null}
                </View>
              ))
            )}
          </Section>
        )}
      </Load>
    </Screen>
  );
}

const styles = StyleSheet.create({
  filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingVertical: 2 },
  listStack: { gap: 10 },
  appointmentCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 13,
    gap: 10,
  },
  appointmentTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  timeBadgeRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  timeText: { fontSize: 14, fontWeight: "700", fontVariant: ["tabular-nums"] },
  durationText: { fontSize: 12, fontVariant: ["tabular-nums"] },
  badgeCluster: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  appointmentBody: { flexDirection: "row", alignItems: "center", gap: 10 },
  appointmentCopy: { flex: 1, minWidth: 0, gap: 2 },
  appointmentPatient: { fontSize: 15, fontWeight: "600" },
  appointmentReason: { fontSize: 13, lineHeight: 18 },
  dateBar: {
    flexDirection: "column",
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  dateBarNav: { flexDirection: "row", alignItems: "center", gap: 6 },
  dateBarTitle: { fontSize: 14, fontWeight: "600", textAlign: "center" },
  fieldRow: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  fieldHalf: { flex: 1 },
  choiceGroup: { gap: 6 },
  slotGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  searchFlex: { flex: 1 },
  encounterRow: { gap: 6 },
});
