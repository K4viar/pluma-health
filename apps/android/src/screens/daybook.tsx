import { useClinicalAlert } from "../clinical-alert";
import {
  appointmentConflictsWithGoogle,
  googleBlockLabel,
  googleBlockOnDay,
  googleCalendarConflictLabel,
  googleCalendarReadOnlyLabel,
} from "@medsuite/client-runtime/google-calendar";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import { roleHasPermission } from "@medsuite/contracts/permissions";
import { consultationSchema } from "@medsuite/contracts/consultation";
import {
  calendarDays,
  calendarDayWindow,
  civilDate,
  moveCalendarPeriod,
} from "@medsuite/shared/agenda-calendar";
import {
  appointmentSchema,
  type Appointment,
  type AppointmentStatus,
} from "@medsuite/contracts/appointment";
import {
  availableSlotSchema,
  clinicLocationSchema,
  clinicServiceSchema,
  scheduleConflictSchema,
  scheduleBlockSchema,
  holidayOverrideSchema,
  waitlistEntrySchema,
  type WaitlistEntry,
} from "@medsuite/contracts/clinical/schedule";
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
  StatCard,
  type BadgeTone,
} from "../ui";
import {
  Choices,
  dateTime,
  Load,
  localDay,
  Row,
  Save,
  timeOfDay,
  useSubmittedSearch,
} from "./controls";
import { WaitingList } from "./waitlist";
import { CalendarGrid } from "./calendar";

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
  { id: "other", label: "Cancelados", statuses: ["cancelled", "no_show"] },
];

const encounterList = Schema.Struct({
  encounters: Schema.Array(
    consultationSchema.pipe(Schema.fieldsAssign({ patientName: Schema.String })),
  ),
});

const conflicts = Schema.Array(scheduleConflictSchema);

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
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const today = localDay(new Date(nowMs));
  const [queueFilter, setQueueFilter] = useState("all");
  const canWrite = roleHasPermission(user.role, "clinical:write");
  const canRegister = roleHasPermission(user.role, "patients:write");
  const data = useQuery({
    queryKey: ["dashboard", today],
    queryFn: () => {
      const begin = new Date(today + "T00:00:00");
      const end = new Date(begin);
      end.setDate(end.getDate() + 1);
      return hub.agenda.getDashboard({
        startsFrom: begin.toISOString(),
        startsBefore: end.toISOString(),
      });
    },
  });
  const formattedToday = new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());

  return (
    <Screen
      title="Painel do dia"
      subtitle={`Agenda, pacientes recentes e atalhos de atendimento. · ${formattedToday}`}
      action={
        <Action
          size="sm"
          icon="search"
          label="Pacientes"
          onPress={() => open({ name: "patients" })}
        />
      }
    >
      <Load query={data}>
        {({ stats, todayAppointments, recentPatients }) => {
          const activeFilter =
            queueFilters.find((item) => item.id === queueFilter) ?? queueFilters[0];
          const visibleAppointments = todayAppointments.filter(
            (item) => !activeFilter?.statuses || activeFilter.statuses.includes(item.status),
          );
          const nextId = todayAppointments.find(
            (item) => item.status === "in_progress" || item.status === "scheduled",
          )?.id;
          return (
            <>
              <View style={styles.statGrid}>
                <StatCard
                  icon="users"
                  label="Pacientes"
                  value={stats.totalPatients}
                  onPress={() => open({ name: "patients" })}
                />
                <StatCard
                  icon="calendar-clock"
                  label="Hoje"
                  value={stats.todayAppointments}
                  onPress={() => open({ name: "agenda" })}
                />
                <StatCard
                  icon="circle-check"
                  label="Consultas"
                  value={stats.totalConsultations}
                  onPress={() => open({ name: "encounters" })}
                />
                <StatCard icon="file-text" label="Receitas" value={stats.totalPrescriptions} />
                <StatCard icon="flask-conical" label="Exames" value={stats.totalExamRequests} />
                <StatCard
                  icon="scroll-text"
                  label="Atestados"
                  value={stats.totalMedicalCertificates}
                />
              </View>

              <Section
                title="Agenda de hoje"
                description="Fluxo principal: iniciar atendimento, concluir e acompanhar a fila."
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
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.filterRow}
                >
                  {queueFilters.map((filter) => {
                    const count = todayAppointments.filter(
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
                </ScrollView>

                {visibleAppointments.length > 0 ? (
                  <View style={styles.listStack}>
                    {visibleAppointments.map((appointment) => {
                      const isNext = appointment.id === nextId;
                      const isLate =
                        appointment.status === "scheduled" &&
                        Date.parse(appointment.startsAt) + 5 * 60_000 < nowMs;
                      const statusMeta = statuses[appointment.status];
                      return (
                        <Pressable
                          key={appointment.id}
                          accessibilityRole="button"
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
                                {timeOfDay(appointment.startsAt)}
                              </Text>
                              <Text style={[styles.durationText, { color: colors.muted }]}>
                                · {appointment.durationMinutes} min
                              </Text>
                            </View>
                            <View style={styles.badgeCluster}>
                              {isNext ? <Badge tone="blue">Próximo</Badge> : null}
                              {isLate ? <Badge tone="amber">Atrasado</Badge> : null}
                              <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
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
                          (appointment.status === "scheduled" ||
                            appointment.status === "in_progress") ? (
                            <ActionRow>
                              <Save
                                size="sm"
                                icon="clipboard-list"
                                label={appointment.status === "scheduled" ? "Atender" : "Retomar"}
                                run={() => {
                                  if (!appointment.patientId)
                                    throw new Error("Vincule um paciente.");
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
                              <Action
                                size="sm"
                                variant="secondary"
                                label="Prontuário"
                                onPress={() => {
                                  if (appointment.patientId)
                                    open({ name: "chart", patientId: appointment.patientId });
                                }}
                              />
                            </ActionRow>
                          ) : null}
                        </Pressable>
                      );
                    })}
                  </View>
                ) : (
                  <EmptyState
                    icon="calendar-days"
                    title={
                      todayAppointments.length
                        ? "Nenhum agendamento neste filtro"
                        : "Agenda de hoje livre"
                    }
                    action={
                      canWrite ? (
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
                      ? "Altere o filtro acima para ver outros horários do dia."
                      : "Nenhum atendimento agendado para hoje."}
                  </EmptyState>
                )}
              </Section>

              <Section
                title="Pacientes recentes"
                description="Últimos prontuários acessados ou cadastrados."
                icon="users"
                action={
                  <Action
                    size="sm"
                    variant="secondary"
                    label="Diretório"
                    onPress={() => open({ name: "patients" })}
                  />
                }
              >
                {recentPatients.length > 0 ? (
                  recentPatients.map((patient, index) => (
                    <Row
                      key={patient.id}
                      avatar={patient.fullName}
                      title={patient.fullName}
                      detail={`Nascimento ${patient.dateOfBirth}${patient.phone ? ` · ${patient.phone}` : ""}`}
                      last={index === recentPatients.length - 1}
                      onPress={() => open({ name: "chart", patientId: patient.id })}
                    />
                  ))
                ) : (
                  <EmptyState
                    icon="users"
                    title="Nenhum paciente cadastrado"
                    action={
                      canRegister ? (
                        <Action
                          size="sm"
                          icon="user-plus"
                          label="Novo paciente"
                          onPress={() => open({ name: "patients", startNew: true })}
                        />
                      ) : undefined
                    }
                  >
                    Cadastre o primeiro paciente para iniciar atendimentos e prescrições.
                  </EmptyState>
                )}
              </Section>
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
  const [name, setName] = useState(
    appointment?.patientName ?? seed?.patientName ?? returnPatient?.fullName ?? "",
  );
  const [patientId, setId] = useState<string | null>(
    appointment?.patientId ?? seed?.patientId ?? returnPatient?.id ?? null,
  );
  const [day, setDay] = useState(
    appointment ? localDay(new Date(appointment.startsAt)) : (initialStart?.day ?? localDay()),
  );
  const [time, setTime] = useState(
    appointment
      ? new Date(appointment.startsAt).toTimeString().slice(0, 5)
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
  const [clinicianUserId, setClinician] = useState(
    appointment?.clinicianUserId ?? seed?.clinicianUserId ?? initialClinician ?? user.id,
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
  const services = useQuery({
    queryKey: ["services"],
    queryFn: () => hub.request("/api/schedule/services", Schema.Array(clinicServiceSchema)),
  });
  const locations = useQuery({
    queryKey: ["locations"],
    queryFn: () => hub.request("/api/schedule/locations", Schema.Array(clinicLocationSchema)),
  });
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const slots = useQuery({
    queryKey: ["schedule-slots", day, length, clinicianUserId, locationId, serviceId],
    enabled: showSlots,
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
    const start = new Date(day + "T" + time + ":00");
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !/^\d{2}:\d{2}$/.test(time) ||
      !Number.isFinite(start.getTime()) ||
      localDay(start) !== day
    )
      throw new Error("Confira a data e o horário local.");
    const duration = Number(length);
    if (!Number.isInteger(duration) || duration < 5 || duration > 480)
      throw new Error("A duração deve ser de 5 a 480 minutos.");
    const startsAt = start.toISOString();

    if (
      status === "scheduled" &&
      (!appointment ||
        appointment.startsAt !== startsAt ||
        appointment.durationMinutes !== duration ||
        clinicianUserId !== appointment.clinicianUserId ||
        locationId !== (appointment.locationId ?? "") ||
        serviceId !== (appointment.serviceId ?? ""))
    ) {
      const warnings = await hub.request("/api/schedule/conflicts", conflicts, {
        method: "POST",
        body: {
          startsAt,
          durationMinutes: duration,
          clinicianUserId,
          locationId: locationId || null,
          serviceId: serviceId || null,
          timeZone: zone,
          ...(appointment ? { appointmentId: appointment.id } : {}),
        },
      });
      if (warnings.length) {
        const proceed = await new Promise<boolean>((resolve) =>
          showAlert(
            "Conflito de agenda",
            warnings.map((w) => w.message).join("\n"),
            [
              { text: "Voltar", style: "cancel", onPress: () => resolve(false) },
              { text: "Confirmar agendamento", onPress: () => resolve(true) },
            ],
            { cancelable: true, onDismiss: () => resolve(false) },
          ),
        );
        if (!proceed) throw new Error("O agendamento foi cancelado.");
      }
    }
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
      teamContext,
    };
    const result = appointment
      ? hub.agenda.updateAppointment(appointment.id, { ...data, status, statusReason })
      : hub.agenda.createAppointment({ ...data, requestId: key });
    const saved = await result;
    if (seed)
      await hub.request("/api/schedule/waitlist/" + seed.id, waitlistEntrySchema, {
        method: "PATCH",
        body: { status: "booked" },
      });
    return saved;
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
      {patientId ? (
        <Badge tone="green" icon="check">
          Paciente vinculado ao prontuário
        </Badge>
      ) : null}
      {!patientId && matches.data?.patients.length ? (
        <Section subtle title="Pacientes encontrados">
          {matches.data.patients.map((p, index) => (
            <Row
              key={p.id}
              avatar={p.fullName}
              title={p.fullName}
              detail={p.dateOfBirth}
              last={index === matches.data.patients.length - 1}
              onPress={() => {
                setName(p.fullName);
                setId(p.id);
              }}
            />
          ))}
        </Section>
      ) : null}
      <View style={styles.fieldRow}>
        <View style={styles.fieldHalf}>
          <Field label="Data (AAAA-MM-DD)" value={day} onChangeText={setDay} />
        </View>
        <View style={styles.fieldHalf}>
          <Field label="Horário (HH:MM)" placeholder="09:00" value={time} onChangeText={setTime} />
        </View>
      </View>
      <Field
        label="Duração (minutos)"
        value={length}
        keyboardType="number-pad"
        onChangeText={setLength}
      />
      {staff.data?.length ? (
        <View style={styles.choiceGroup}>
          <Message strong>Profissional</Message>
          <SelectField
            label="Profissional"
            value={clinicianUserId}
            options={staff.data.map((p) => [p.id, p.name] as const)}
            onChange={setClinician}
          />
        </View>
      ) : null}
      <View style={styles.choiceGroup}>
        <Message strong>Serviço</Message>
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
      </View>
      <View style={styles.choiceGroup}>
        <Message strong>Local</Message>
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
      </View>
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
                    const slotLabel = timeOfDay(slot.startsAt);
                    return (
                      <FilterChip
                        key={slot.startsAt + (slot.locationId ?? "")}
                        label={slotLabel}
                        active={time === slotLabel}
                        onPress={() => {
                          setDay(localDay(t));
                          setTime(t.toTimeString().slice(0, 5));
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
      <Field label="Contexto para a equipe" value={teamContext} onChangeText={setContext} />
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
  const [day, setDay] = useState(localDay());
  const [listScope, setListScope] = useState<"upcoming" | "day" | "all">("upcoming");
  const [status, setStatus] = useState<AppointmentStatus | "">("");
  const [clinician, setClinician] = useState("");
  const canWrite = roleHasPermission(user.role, "clinical:write");
  const [editing, setEditing] = useState<Appointment | "new" | null>(() =>
    startNew && canWrite ? "new" : null,
  );
  const [inspected, setInspected] = useState<Appointment | null>(null);
  const [seed, setSeed] = useState<WaitlistEntry | null>(null);
  const [initialStart, setInitialStart] = useState<{ day: string; time: string } | undefined>(() =>
    startNew ? { day: localDay(), time: "09:00" } : undefined,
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
        ? { startsFrom: calendarDayWindow(localDay()).startsFrom }
        : {};
  const data = useQuery({
    queryKey: ["agenda", period, day, listScope, status, clinician, visual ? 0 : offset],
    enabled: period !== "wait",
    queryFn: async () => {
      const query = {
        ...dateInput,
        ...(status ? { status } : {}),
        ...(clinician ? { clinicianUserId: clinician } : {}),
        limit: visual ? 100 : 50,
        offset: visual ? 0 : offset,
      };
      const response = await hub.agenda.listAppointments(query);
      if (!visual) return response;
      const rest = await Promise.all(
        Array.from({ length: Math.ceil(response.total / 100) - 1 }, (_, i) =>
          hub.agenda.listAppointments({ ...query, offset: (i + 1) * 100 }),
        ),
      );
      const all = [...response.appointments, ...rest.flatMap((r) => r.appointments)];
      return { appointments: all, total: all.length };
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
            timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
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
        : listScope !== "upcoming" || Date.parse(block.external.endsAt) > +civilDate(localDay())),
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
    if (!canWrite) return;
    const initialTime =
      time ?? (atDay === localDay() ? new Date().toTimeString().slice(0, 5) : "09:00");
    setInitialStart({ day: atDay, time: initialTime });
    setSeed(null);
    setEditing("new");
  }
  function closeEdit() {
    setSeed(null);
    setInitialStart(undefined);
    setEditing(null);
  }
  const periodTitle =
    period === "month"
      ? monthFormatter.format(civilDate(day))
      : period === "week"
        ? shortDateFormatter.format(civilDate(first)) +
          " – " +
          shortDateFormatter.format(civilDate(last))
        : new Intl.DateTimeFormat("pt-BR", {
            weekday: "long",
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
          }).format(civilDate(day));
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
              {period === "day" ? timeOfDay(a.startsAt) : dateTime(a.startsAt)}
            </Text>
            <Text style={[styles.durationText, { color: colors.muted }]}>
              · {a.durationMinutes} min
            </Text>
          </View>
          <View style={styles.badgeCluster}>
            {a.modality === "telemedicine" ? <Badge tone="accent">Telemedicina</Badge> : null}
            <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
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
        {canWrite ? (
          <ActionRow>
            {a.patientId && (a.status === "scheduled" || a.status === "in_progress") ? (
              <Save
                size="sm"
                icon="clipboard-list"
                label={a.status === "scheduled" ? "Atender" : "Retomar"}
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
      subtitle="Consultas agendadas, disponibilidade e lista de espera."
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
          {canWrite ? (
            <Action icon="calendar-plus" label="Novo agendamento" onPress={() => create()} />
          ) : null}
        </ActionRow>
      }
    >
      {period === "wait" ? (
        <WaitingList
          {...props}
          canWrite={canWrite}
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
              <View style={styles.dateBar}>
                <IconButton icon="chevron-left" label="Período anterior" onPress={() => move(-1)} />
                <Action
                  size="sm"
                  variant="secondary"
                  label="Hoje"
                  onPress={() => {
                    setDay(localDay());
                    setOffset(0);
                  }}
                />
                <IconButton icon="chevron-right" label="Próximo período" onPress={() => move(1)} />
                <View style={styles.dateBarCenter}>
                  <Text style={[styles.dateBarTitle, { color: colors.text }]}>{periodTitle}</Text>
                </View>
              </View>
            ) : null}
            {!visual ? (
              <Choices
                label="Período da lista"
                value={listScope}
                values={[
                  ["upcoming", "Próximos"],
                  ["day", "Dia"],
                  ["all", "Todos"],
                ]}
                change={(value) => {
                  setListScope(value);
                  setOffset(0);
                }}
              />
            ) : null}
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
                      <Message activity="load">Carregando bloqueios e feriados…</Message>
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
                        onCreate={canWrite ? create : undefined}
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
      subtitle="Histórico de consultas em andamento, concluídas e arquivadas."
      icon="clipboard-list"
      action={
        canWrite ? (
          <Action size="sm" icon="plus" label="Novo" onPress={() => open({ name: "patients" })} />
        ) : undefined
      }
    >
      <Section>
        <View style={styles.searchRow}>
          <View style={styles.searchFlex}>
            <SearchField
              label="Buscar atendimento ou paciente"
              placeholder="Buscar atendimento ou paciente…"
              value={term.text}
              onChangeText={term.setText}
              onSubmitEditing={term.submit}
            />
          </View>
          <Action size="sm" variant="secondary" label="Buscar" onPress={term.submit} />
        </View>
        <Choices
          label="Situação"
          scroll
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
                    detail={`${e.title || "Consulta"} · ${dateTime(e.startedAt)}`}
                    badge={
                      <Badge
                        tone={
                          filter === "trash" ? "red" : e.status === "in_progress" ? "blue" : "green"
                        }
                      >
                        {filter === "trash"
                          ? "Lixeira"
                          : e.status === "in_progress"
                            ? "Em andamento"
                            : "Concluído"}
                      </Badge>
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
  statGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  filterRow: { flexDirection: "row", gap: 8, paddingVertical: 2 },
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
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 6,
    gap: 6,
  },
  dateBarCenter: { flex: 1, alignItems: "center" },
  dateBarTitle: { fontSize: 14, fontWeight: "600", textTransform: "capitalize" },
  fieldRow: { flexDirection: "row", gap: 10 },
  fieldHalf: { flex: 1 },
  choiceGroup: { gap: 6 },
  slotGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  searchFlex: { flex: 1 },
  encounterRow: { gap: 6 },
});
