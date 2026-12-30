import { clinicTimeZone } from "@pluma/shared/agenda-calendar";
import {
  googleBlockLabel,
  googleCalendarReadOnlyLabel,
} from "@pluma/client-runtime/google-calendar";
import { Fragment, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { roleHasPermission } from "@pluma/contracts/permissions";
import {
  clinicLocationSchema,
  clinicServiceSchema,
  holidayOverrideSchema,
  holidayPreferenceSchema,
  scheduleAvailabilitySchema,
  scheduleBlockSchema,
  type AvailabilityRange,
  type ClinicService,
  type ServiceModality,
  type Weekday,
} from "@pluma/contracts/clinical/schedule";
import type { ScreenProps } from "../../navigation";
import type { Hub } from "../../hub";
import { Action, ActionRow, EmptyState, Field, Message, Section, SwitchRow } from "../../ui";
import { DateField } from "../../date-field";
import { Choices, Load, Row, Save, localDay } from "../controls";
const path = "/api/schedule/";
const removed = Schema.Struct({ deleted: Schema.Literal(true) });
const staffSchema = Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }));
const modalities: ReadonlyArray<readonly [ServiceModality, string]> = [
  ["in_person", "Presencial"],
  ["telemedicine", "Telemedicina"],
  ["both", "Ambas"],
];
const days: ReadonlyArray<readonly [Weekday, string]> = [
  ["mon", "Seg"],
  ["tue", "Ter"],
  ["wed", "Qua"],
  ["thu", "Qui"],
  ["fri", "Sex"],
  ["sat", "Sáb"],
  ["sun", "Dom"],
];
type Option = readonly [string, string];
function SelectMany<T extends string>({
  options,
  selected,
  change,
}: {
  options: ReadonlyArray<readonly [T, string]>;
  selected: T[];
  change: (v: T[]) => void;
}) {
  return (
    <>
      {options.map(([id, label]) => (
        <Action
          key={id}
          secondary
          checked={selected.includes(id)}
          label={label}
          onPress={() =>
            change(selected.includes(id) ? selected.filter((v) => v !== id) : [...selected, id])
          }
        />
      ))}
    </>
  );
}
function useResources(hub: Hub) {
  const staff = useQuery({
    queryKey: ["schedule-professionals"],
    queryFn: () => hub.request(path + "professionals", staffSchema),
  });
  const locations = useQuery({
    queryKey: ["locations"],
    queryFn: () => hub.request(path + "locations", Schema.Array(clinicLocationSchema)),
  });
  const services = useQuery({
    queryKey: ["services"],
    queryFn: () => hub.request(path + "services", Schema.Array(clinicServiceSchema)),
  });
  return { staff, locations, services };
}
function ServiceEditor({
  hub,
  item,
  staff,
  close,
}: {
  hub: Hub;
  item?: ClinicService | undefined;
  staff: Option[];
  close: () => void;
}) {
  const [name, setName] = useState(item?.name ?? ""),
    [category, setCategory] = useState(item?.category ?? "Consulta"),
    [duration, setDuration] = useState(String(item?.durationMinutes ?? 30)),
    [instructions, setInstructions] = useState(item?.preparationInstructions ?? ""),
    [modality, setModality] = useState<ServiceModality>(item?.modality ?? "both"),
    [ids, setIds] = useState(item?.clinicianUserIds ?? []);
  return (
    <Section title={item ? "Editar serviço" : "Novo serviço"}>
      <Field label="Serviço" value={name} onChangeText={setName} />
      <Field label="Categoria" value={category} onChangeText={setCategory} />
      <Field
        label="Duração em minutos"
        value={duration}
        keyboardType="number-pad"
        onChangeText={setDuration}
      />
      <Field
        label="Instruções de preparo"
        value={instructions}
        onChangeText={setInstructions}
        multiline
      />
      <Choices label="Modalidade" values={modalities} value={modality} change={setModality} />
      <Message>Profissionais</Message>
      <SelectMany options={staff} selected={ids} change={setIds} />
      <Save
        label="Salvar serviço"
        disabled={!name.trim() || !category.trim() || +duration < 5 || +duration > 480}
        run={() =>
          hub.request(path + "services" + (item ? "/" + item.id : ""), clinicServiceSchema, {
            method: item ? "PATCH" : "POST",
            body: {
              name,
              category,
              durationMinutes: +duration,
              preparationInstructions: instructions,
              modality,
              clinicianUserIds: ids,
            },
          })
        }
        done={close}
      />
      <Action secondary label="Cancelar" onPress={close} />
    </Section>
  );
}
export function Services({ hub, user }: ScreenProps) {
  const { services, staff } = useResources(hub);
  const [edit, setEdit] = useState<ClinicService | "new" | null>(null);
  const write = roleHasPermission(user.role, "settings:manage");
  return (
    <Section title="Serviços">
      <Load query={services}>
        {(r) =>
          r.length ? (
            r.map((s, index) => (
              <Fragment key={s.id}>
                <Row
                  title={s.name}
                  detail={
                    s.category +
                    " · " +
                    s.durationMinutes +
                    " min · " +
                    (s.active ? "Ativo" : "Inativo")
                  }
                  accessibilityLabel={"Editar serviço " + s.name}
                  last={index === r.length - 1 && !write}
                  onPress={write ? () => setEdit(s) : undefined}
                />
                {write && (
                  <ActionRow>
                    <Save
                      size="sm"
                      variant="secondary"
                      label={(s.active ? "Desativar " : "Ativar ") + s.name}
                      run={() =>
                        hub.request(path + "services/" + s.id, clinicServiceSchema, {
                          method: "PATCH",
                          body: { active: !s.active },
                        })
                      }
                    />
                    <Save
                      size="sm"
                      variant="danger"
                      label={"Excluir serviço " + s.name}
                      confirm={"Excluir “" + s.name + "”?"}
                      run={() =>
                        hub.request(path + "services/" + s.id, removed, { method: "DELETE" })
                      }
                    />
                  </ActionRow>
                )}
              </Fragment>
            ))
          ) : (
            <EmptyState title="Nenhum serviço cadastrado">
              Crie o primeiro serviço para liberar agendamentos.
            </EmptyState>
          )
        }
      </Load>
      {write &&
        (edit ? (
          <ServiceEditor
            key={edit === "new" ? "new" : edit.id}
            hub={hub}
            item={edit === "new" ? undefined : edit}
            staff={staff.data?.map((s) => [s.id, s.name]) ?? []}
            close={() => setEdit(null)}
          />
        ) : (
          <Action label="Novo serviço" onPress={() => setEdit("new")} />
        ))}
    </Section>
  );
}
function Availability({
  hub,
  id,
  locations,
  services,
}: {
  hub: Hub;
  id: string;
  locations: Option[];
  services: Option[];
}) {
  const q = useQuery({
    queryKey: ["availability", id],
    queryFn: () =>
      hub.request(
        path + "availability?clinicianUserId=" + encodeURIComponent(id),
        Schema.Array(scheduleAvailabilitySchema),
      ),
  });
  const [edit, setEdit] = useState<AvailabilityRange | null>(null),
    [max, setMax] = useState("");
  return (
    <Section title="Disponibilidade">
      <Load query={q}>
        {(values) => {
          const current = values.find((a) => a.clinicianUserId === id);
          const ranges = current?.ranges ?? [],
            limit = current?.maxBookingDaysAhead ?? 60;
          const save = (arr: AvailabilityRange[]) =>
            hub.request(path + "availability", scheduleAvailabilitySchema, {
              method: "PUT",
              body: {
                clinicianUserId: id,
                maxBookingDaysAhead: max ? Number(max) : limit,
                ranges: arr,
              },
            });
          return (
            <>
              <Field
                label="Antecedência máxima (dias)"
                keyboardType="number-pad"
                value={max || String(limit)}
                onChangeText={setMax}
              />
              <Save
                label="Salvar antecedência"
                successLabel="Antecedência salva"
                disabled={!max || +max < 1 || +max > 365}
                run={() => save(ranges)}
                done={() => setMax("")}
              />
              {ranges.length === 0 && (
                <EmptyState title="Nenhuma faixa de disponibilidade">
                  Adicione uma faixa abaixo para liberar horários.
                </EmptyState>
              )}
              {ranges.map((r) => (
                <Fragment key={r.id}>
                  <Row
                    title={r.startTime + " – " + r.endTime}
                    detail={days
                      .filter(([d]) => r.weekdays.includes(d))
                      .map(([, l]) => l)
                      .join(", ")}
                    accessibilityLabel={"Editar faixa " + r.startTime + " – " + r.endTime}
                    onPress={() => setEdit({ ...r })}
                  />
                  <Save
                    variant="danger"
                    label="Remover faixa"
                    confirm="Remover esta faixa de disponibilidade?"
                    run={() => save(ranges.filter((v) => v.id !== r.id))}
                  />
                </Fragment>
              ))}
              {edit ? (
                <Section title="Faixa de atendimento">
                  <DateField
                    label="Início"
                    format="time"
                    value={edit.startTime}
                    clearable={false}
                    onChangeText={(v) => setEdit({ ...edit, startTime: v })}
                  />
                  <DateField
                    label="Fim"
                    format="time"
                    value={edit.endTime}
                    clearable={false}
                    onChangeText={(v) => setEdit({ ...edit, endTime: v })}
                  />
                  <SelectMany
                    options={days}
                    selected={edit.weekdays}
                    change={(v) => setEdit({ ...edit, weekdays: v })}
                  />
                  <Message>Locais</Message>
                  <SelectMany
                    options={locations}
                    selected={edit.locationIds}
                    change={(v) => setEdit({ ...edit, locationIds: v })}
                  />
                  <Message>Serviços</Message>
                  <SelectMany
                    options={services}
                    selected={edit.serviceIds}
                    change={(v) => setEdit({ ...edit, serviceIds: v })}
                  />
                  <Save
                    label="Salvar faixa"
                    successLabel="Faixa salva"
                    disabled={!edit.weekdays.length || edit.endTime <= edit.startTime}
                    run={() => save([...ranges.filter((r) => r.id !== edit.id), edit])}
                    done={() => setEdit(null)}
                  />
                  <Action secondary label="Cancelar" onPress={() => setEdit(null)} />
                </Section>
              ) : (
                <Action
                  label="Nova faixa"
                  onPress={() =>
                    setEdit({
                      id: hub.newRequestId(),
                      weekdays: [],
                      startTime: "08:00",
                      endTime: "17:00",
                      locationIds: [],
                      serviceIds: [],
                    })
                  }
                />
              )}
            </>
          );
        }}
      </Load>
    </Section>
  );
}
function Blocks({
  hub,
  user,
  manage,
  locations,
  staff,
}: {
  hub: Hub;
  user: ScreenProps["user"];
  manage: boolean;
  locations: Option[];
  staff: Option[];
}) {
  const [scope, setScope] = useState<"active" | "ended" | "all">("active"),
    [start, setStart] = useState(localDay()),
    [end, setEnd] = useState(localDay()),
    [reason, setReason] = useState(""),
    [kind, setKind] = useState<"full_period" | "daily_window">("full_period"),
    [from, setFrom] = useState("08:00"),
    [to, setTo] = useState("17:00"),
    [week, setWeek] = useState<Weekday[]>([]),
    [loc, setLoc] = useState(""),
    [person, setPerson] = useState(manage ? "" : user.id),
    [visible, setVisible] = useState(false),
    [formOpen, setFormOpen] = useState(false);
  const q = useQuery({
    queryKey: ["schedule-blocks", scope],
    queryFn: () =>
      hub.request(
        path +
          "blocks?" +
          new URLSearchParams({
            scope,
            timeZone: clinicTimeZone,
          }),
        Schema.Array(scheduleBlockSchema),
      ),
  });
  const write = roleHasPermission(user.role, "clinical:write");
  return (
    <Section title="Bloqueios de agenda">
      <Choices
        label="Período"
        values={[
          ["active", "Ativos"],
          ["ended", "Encerrados"],
          ["all", "Todos"],
        ]}
        value={scope}
        change={setScope}
      />
      <Load query={q}>
        {(r) =>
          r.length ? (
            r.map((b) => (
              <Fragment key={b.id}>
                <Row
                  title={b.reason}
                  detail={
                    b.external
                      ? googleBlockLabel(b) + " · " + googleCalendarReadOnlyLabel
                      : b.startDate + " a " + b.endDate
                  }
                />
                {!b.external && (manage || (write && b.clinicianUserId === user.id)) && (
                  <Save
                    size="sm"
                    variant="danger"
                    label={"Excluir bloqueio " + b.reason}
                    confirm="Liberar este período?"
                    run={() => hub.request(path + "blocks/" + b.id, removed, { method: "DELETE" })}
                  />
                )}
              </Fragment>
            ))
          ) : (
            <EmptyState title="Nenhum bloqueio">Bloqueios de agenda aparecerão aqui.</EmptyState>
          )
        }
      </Load>
      {write && (
        <Action
          secondary
          label={formOpen ? "Recolher formulário de bloqueio" : "Bloquear período"}
          onPress={() => setFormOpen(!formOpen)}
        />
      )}
      {write && formOpen && (
        <>
          <DateField label="Data inicial" value={start} onChangeText={setStart} clearable={false} />
          <DateField label="Data final" value={end} onChangeText={setEnd} clearable={false} />
          <Field label="Motivo" value={reason} onChangeText={setReason} />
          <SwitchRow
            label="Mostrar motivo ao paciente"
            value={visible}
            onValueChange={setVisible}
          />
          {manage && (
            <Choices
              label="Profissional"
              values={[["", "Toda a clínica"], ...staff]}
              value={person}
              change={setPerson}
            />
          )}
          <Choices
            label="Local"
            values={[["", "Todos os locais"], ...locations]}
            value={loc}
            change={setLoc}
          />
          <Choices
            label="Tipo de bloqueio"
            values={[
              ["full_period", "Período inteiro"],
              ["daily_window", "Faixa diária"],
            ]}
            value={kind}
            change={setKind}
          />
          {kind === "daily_window" && (
            <>
              <DateField
                label="Das"
                format="time"
                value={from}
                onChangeText={setFrom}
                clearable={false}
              />
              <DateField
                label="Até"
                format="time"
                value={to}
                onChangeText={setTo}
                clearable={false}
              />
              <SelectMany options={days} selected={week} change={setWeek} />
            </>
          )}
          <Save
            label="Criar bloqueio"
            disabled={!reason.trim() || end < start}
            confirm="Bloquear os horários neste período?"
            run={() =>
              hub.request(path + "blocks", scheduleBlockSchema, {
                method: "POST",
                body: {
                  clinicianUserId: person || null,
                  locationId: loc || null,
                  kind,
                  startDate: start,
                  endDate: end,
                  startTime: kind === "daily_window" ? from : null,
                  endTime: kind === "daily_window" ? to : null,
                  weekdays: kind === "daily_window" ? week : [],
                  reason,
                  showReasonToPatient: visible,
                },
              })
            }
            done={() => {
              setReason("");
              setFormOpen(false);
            }}
          />
        </>
      )}
    </Section>
  );
}
export function ScheduleSettings({ hub, user }: ScreenProps) {
  const { staff, locations, services } = useResources(hub);
  const manage = roleHasPermission(user.role, "settings:manage"),
    write = roleHasPermission(user.role, "clinical:write");
  const professionalOptions: Option[] = (staff.data ?? [])
    .filter((p) => manage || p.id === user.id)
    .map((p) => [p.id, p.name]);
  const locationOptions: Option[] = (locations.data ?? []).map((l) => [l.id, l.name]);
  const [id, select] = useState(user.id),
    [name, setName] = useState(""),
    [address, setAddress] = useState(""),
    [modality, setModality] = useState<ServiceModality>("in_person"),
    [holidaysOpen, setHolidaysOpen] = useState(false),
    [holidayLimit, setHolidayLimit] = useState(10),
    [locationsOpen, setLocationsOpen] = useState(false),
    [locationFormOpen, setLocationFormOpen] = useState(false);
  const holidays = useQuery({
    queryKey: ["holidays"],
    queryFn: () => hub.request(path + "holidays", Schema.NullOr(holidayPreferenceSchema)),
  });
  const upcoming = useQuery({
    queryKey: ["upcoming-holidays", localDay()],
    queryFn: () =>
      hub.request(
        path + "holidays/upcoming?" + new URLSearchParams({ fromDate: localDay(), days: "365" }),
        Schema.Array(holidayOverrideSchema),
      ),
  });
  const prefs = holidays.data;
  const cache = useQueryClient();
  const toggleHoliday = useMutation({
    mutationFn: (h: typeof holidayOverrideSchema.Type) =>
      hub.request(path + "holidays", holidayPreferenceSchema, {
        method: "PUT",
        body: {
          blockNationalHolidaysByDefault: prefs?.blockNationalHolidaysByDefault ?? true,
          overrides: [
            ...(prefs?.overrides ?? []).filter((x) => x.date !== h.date),
            { ...h, blocked: !h.blocked },
          ],
        },
      }),
    onSuccess: () => cache.invalidateQueries(),
  });
  return (
    <>
      {write && (
        <>
          <Choices label="Profissional" values={professionalOptions} value={id} change={select} />
          <Availability
            key={id}
            hub={hub}
            id={id}
            locations={locationOptions}
            services={services.data?.map((s) => [s.id, s.name]) ?? []}
          />
        </>
      )}
      <Blocks
        hub={hub}
        user={user}
        manage={manage}
        locations={locationOptions}
        staff={professionalOptions}
      />
      <Section title="Feriados nacionais">
        <Load query={holidays}>
          {(p) => (
            <Message>
              {p?.blockNationalHolidaysByDefault ? "Bloqueados por padrão." : "Livres por padrão."}
            </Message>
          )}
        </Load>
        <Action
          secondary
          label={holidaysOpen ? "Recolher feriados" : "Ver feriados e padrão de bloqueio"}
          onPress={() => setHolidaysOpen(!holidaysOpen)}
        />
        {holidaysOpen && (
          <>
            <Load query={holidays}>
              {(p) => (
                <>
                  {manage && (
                    <Save
                      variant="secondary"
                      label={
                        p?.blockNationalHolidaysByDefault
                          ? "Liberar feriados por padrão"
                          : "Bloquear feriados por padrão"
                      }
                      run={() =>
                        hub.request(path + "holidays", holidayPreferenceSchema, {
                          method: "PUT",
                          body: {
                            blockNationalHolidaysByDefault: !p?.blockNationalHolidaysByDefault,
                            overrides: p?.overrides ?? [],
                          },
                        })
                      }
                    />
                  )}
                </>
              )}
            </Load>
            {toggleHoliday.error ? <Message error>{toggleHoliday.error.message}</Message> : null}
            <Load query={upcoming}>
              {(r) =>
                r.length === 0 ? (
                  <EmptyState title="Nenhum feriado próximo">
                    Feriados nacionais futuros aparecerão aqui.
                  </EmptyState>
                ) : (
                  <>
                    {r.slice(0, holidayLimit).map((h, index) => (
                      <Row
                        key={h.date}
                        title={h.name}
                        detail={h.date + " · " + (h.blocked ? "Bloqueado" : "Livre")}
                        accessibilityLabel={
                          (h.blocked ? "Liberar feriado " : "Bloquear feriado ") + h.name
                        }
                        last={index === Math.min(holidayLimit, r.length) - 1}
                        onPress={
                          manage && prefs !== undefined && !toggleHoliday.isPending
                            ? () => toggleHoliday.mutate(h)
                            : undefined
                        }
                      />
                    ))}
                    {r.length > holidayLimit && (
                      <Action
                        secondary
                        label={
                          "Mostrar mais feriados (" + (r.length - holidayLimit) + " restantes)"
                        }
                        onPress={() => setHolidayLimit(holidayLimit + 20)}
                      />
                    )}
                  </>
                )
              }
            </Load>
          </>
        )}
      </Section>
      <Section title="Locais de atendimento">
        <Load query={locations}>
          {(r) => (
            <Message>
              {r.length === 0
                ? "Nenhum local cadastrado."
                : r.length + (r.length === 1 ? " local cadastrado." : " locais cadastrados.")}
            </Message>
          )}
        </Load>
        <Action
          secondary
          label={locationsOpen ? "Recolher locais" : "Ver locais de atendimento"}
          onPress={() => setLocationsOpen(!locationsOpen)}
        />
        {locationsOpen && (
          <>
            <Load query={locations}>
              {(r) =>
                r.length === 0 ? (
                  <EmptyState title="Nenhum local cadastrado">
                    Cadastre o primeiro local de atendimento abaixo.
                  </EmptyState>
                ) : (
                  r.map((l) => (
                    <Fragment key={l.id}>
                      <Row title={l.name} detail={l.address} />
                      {manage && (
                        <Save
                          variant="danger"
                          label={"Excluir local " + l.name}
                          confirm={"Excluir “" + l.name + "”?"}
                          run={() =>
                            hub.request(path + "locations/" + l.id, removed, { method: "DELETE" })
                          }
                        />
                      )}
                    </Fragment>
                  ))
                )
              }
            </Load>
            {manage && (
              <Action
                secondary
                label={locationFormOpen ? "Recolher formulário de local" : "Novo local"}
                onPress={() => setLocationFormOpen(!locationFormOpen)}
              />
            )}
            {manage && locationFormOpen && (
              <>
                <Field label="Nome do local" value={name} onChangeText={setName} />
                <Field label="Endereço" value={address} onChangeText={setAddress} />
                <Choices
                  label="Modalidade"
                  values={modalities}
                  value={modality}
                  change={setModality}
                />
                <Save
                  label="Criar local"
                  disabled={!name.trim()}
                  run={() =>
                    hub.request(path + "locations", clinicLocationSchema, {
                      method: "POST",
                      body: { name, address, modality },
                    })
                  }
                  done={() => {
                    setName("");
                    setAddress("");
                    setLocationFormOpen(false);
                  }}
                />
              </>
            )}
          </>
        )}
      </Section>
    </>
  );
}
