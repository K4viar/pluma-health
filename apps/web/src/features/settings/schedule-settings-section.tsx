import type { ClinicLocation, ServiceModality } from "@pluma/contracts/clinical/schedule";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  Button,
  EmptyState,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
} from "../../components/ui/primitives";
import { useConfirmDialog } from "../../components/confirm-dialog";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { getSession, queryKeys } from "../../lib/api";
import * as schedule from "../../lib/api/schedule";
import { todayLocalDate } from "../agenda/appointment-editor";
import { formatScheduleDate } from "../agenda/calendar-dates";
import { BlocksPanel } from "../agenda/schedule-blocks";
import { ScheduleDialog } from "../agenda/schedule-controls";
import { useScheduleCatalog } from "../agenda/schedule-queries";
import { AvailabilityEditor } from "./schedule-availability";

export const modalityLabels: Record<ServiceModality, string> = {
  in_person: "Presencial",
  telemedicine: "Telemedicina",
  both: "Ambos",
};

export function isServiceModality(value: string): value is ServiceModality {
  return Object.hasOwn(modalityLabels, value);
}

export function ScheduleSettingsSection() {
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const actor = session.data?.user;
  const canManage = roleHasPermission(actor?.role ?? "viewer", "settings:manage");
  const canWrite = roleHasPermission(actor?.role ?? "viewer", "clinical:write");
  const [clinician, setClinician] = useState("");
  const professionals = useQuery({
    queryKey: schedule.scheduleKeys.resource("professionals"),
    queryFn: schedule.listScheduleProfessionals,
  });
  const availability = useQuery({
    queryKey: schedule.scheduleKeys.resource("availability"),
    queryFn: () => schedule.listScheduleAvailability(),
    enabled: canWrite,
  });
  const { services, locations } = useScheduleCatalog();
  const selectable = (professionals.data ?? []).filter(({ id }) => canManage || id === actor?.id);
  const selected =
    clinician || selectable.find(({ id }) => id === actor?.id)?.id || selectable[0]?.id || "";
  const saved = availability.data?.find(({ clinicianUserId }) => clinicianUserId === selected);
  const scheduleLoading =
    session.isPending || professionals.isPending || (canWrite && availability.isPending);
  return (
    <div className="grid gap-4">
      <Panel>
        <SectionHeader title="Horários de atendimento" />
        {!session.isPending && !canWrite ? (
          <p className="text-sm text-clinical-muted">
            Seu perfil é somente leitura: os horários de atendimento não podem ser alterados aqui.
            Peça a um profissional com permissão de escrita para ajustá-los.
          </p>
        ) : (
          <div className="grid gap-4">
            <Field label="Profissional">
              <Select
                value={selected}
                disabled={scheduleLoading}
                onChange={(event) => setClinician(event.target.value)}
              >
                <option value="">
                  {scheduleLoading ? "Carregando profissionais…" : "Selecione"}
                </option>
                {selectable.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
            <ErrorNotice
              error={professionals.error ?? availability.error}
              message="Não foi possível carregar os horários de atendimento."
              onRetry={() => {
                void professionals.refetch();
                void availability.refetch();
              }}
            />
            {scheduleLoading ? (
              <RowsSkeleton label="Carregando horários de atendimento" rows={3} />
            ) : null}
            {availability.data && selected ? (
              <AvailabilityEditor
                key={selected + (saved?.updatedAt ?? "")}
                clinicianUserId={selected}
                saved={saved}
                canEdit={canManage || (canWrite && selected === actor?.id)}
                locations={locations.data ?? []}
                services={services.data ?? []}
              />
            ) : null}
          </div>
        )}
      </Panel>
      <BlocksPanel
        canWrite={canWrite}
        canManage={canManage}
        actorId={actor?.id}
        locations={locations.data ?? []}
      />

      <HolidaysPanel canManage={canManage} />
      <LocationsPanel
        canManage={canManage}
        locations={locations.data ?? []}
        loadError={locations.error}
        loading={locations.isPending}
      />
    </div>
  );
}

function HolidaysPanel({ canManage }: { canManage: boolean }) {
  const client = useQueryClient();
  const today = todayLocalDate();
  const [days, setDays] = useState(0);
  const preferenceKey = schedule.scheduleKeys.resource("holidays");
  const preference = useQuery({ queryKey: preferenceKey, queryFn: schedule.getHolidayPreference });
  const upcoming = useQuery({
    queryKey: schedule.scheduleKeys.resource("upcoming", today, days),
    queryFn: () => schedule.listUpcomingHolidays(today, days),
    enabled: days > 0,
  });
  const save = useMutation({
    mutationFn: schedule.updateHolidayPreference,
    onSuccess: async (data) => {
      client.setQueryData(preferenceKey, data);
      await Promise.all([
        client.invalidateQueries({ queryKey: schedule.scheduleKeys.resource("upcoming") }),
        client.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
      ]);
    },
  });
  const blockDefault = preference.data?.blockNationalHolidaysByDefault ?? false;
  const overrides = preference.data?.overrides ?? [];
  return (
    <Panel>
      <SectionHeader title="Feriados nacionais" />
      <div className="grid gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            role="switch"
            aria-checked={blockDefault}
            checked={blockDefault}
            disabled={!canManage || preference.data === undefined || save.isPending}
            onChange={(event) =>
              save.mutate({ blockNationalHolidaysByDefault: event.target.checked, overrides })
            }
          />
          Bloquear feriados nacionais por padrão
        </label>
        <p className="text-xs text-clinical-muted">
          A agenda também inclui Carnaval e Corpus Christi.
        </p>
        <Button type="button" variant="secondary" onClick={() => setDays(days ? 0 : 30)}>
          {days ? "Ocultar feriados" : "Ver próximos feriados"}
        </Button>
        {days > 0 ? (
          <>
            {upcoming.isPending ? <RowsSkeleton label="Carregando feriados" rows={3} /> : null}
            {upcoming.data?.length === 0 ? (
              <EmptyState>Nenhum feriado neste período.</EmptyState>
            ) : null}
            {upcoming.data?.map((holiday) => (
              <div
                key={holiday.date}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-clinical-border p-3"
              >
                <div>
                  <p className="text-sm font-medium">{holiday.name}</p>
                  <p className="text-xs text-clinical-muted">{formatScheduleDate(holiday.date)}</p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  aria-label={`${holiday.name}: ${holiday.blocked ? "Bloqueado" : "Liberado"}`}
                  aria-pressed={holiday.blocked}
                  disabled={!canManage || save.isPending || upcoming.isFetching}
                  onClick={() =>
                    save.mutate({
                      blockNationalHolidaysByDefault: blockDefault,
                      overrides: [
                        ...overrides.filter(({ date }) => date !== holiday.date),
                        { ...holiday, blocked: !holiday.blocked },
                      ],
                    })
                  }
                >
                  {holiday.blocked ? "Bloqueado" : "Liberado"}
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="ghost"
              disabled={days >= 366}
              onClick={() => setDays(Math.min(366, days + 30))}
            >
              Ver mais 30 dias
            </Button>
          </>
        ) : null}
        {preference.error || upcoming.error || save.error ? (
          <p role="alert" className="text-sm text-clinical-danger">
            {(preference.error ?? upcoming.error ?? save.error)?.message}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}

function LocationsPanel({
  canManage,
  locations,
  loadError,
  loading,
}: {
  canManage: boolean;
  locations: readonly ClinicLocation[];
  loadError: Error | null;
  loading: boolean;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<{
    name: string;
    address: string;
    modality: ServiceModality;
  } | null>(null);
  const invalidate = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: schedule.scheduleKeys.resource("locations") }),
      client.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
    ]);
  const create = useMutation({
    mutationFn: schedule.createClinicLocation,
    onSuccess: async () => {
      setDraft(null);
      await invalidate();
    },
  });
  const remove = useMutation({ mutationFn: schedule.removeClinicLocation, onSuccess: invalidate });
  const { confirm, dialog } = useConfirmDialog();
  return (
    <Panel>
      {dialog}
      <SectionHeader
        title="Locais de atendimento"
        action={
          canManage ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => setDraft({ name: "", address: "", modality: "in_person" })}
            >
              <Plus size={16} aria-hidden="true" /> Novo local
            </Button>
          ) : undefined
        }
      />

      <div className="grid gap-2">
        {loading ? <RowsSkeleton label="Carregando locais" rows={3} /> : null}
        {locations.length === 0 && !loadError && !loading ? (
          <EmptyState>Nenhum local cadastrado.</EmptyState>
        ) : null}
        {locations.map((location) => (
          <article
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-clinical-border p-3"
            key={location.id}
          >
            <div className="flex items-start gap-2">
              <MapPin size={17} aria-hidden="true" className="mt-0.5 text-clinical-primary" />
              <div>
                <h3 className="text-sm font-semibold">{location.name}</h3>
                <p className="text-xs text-clinical-muted">
                  {modalityLabels[location.modality]}
                  {location.address ? ` · ${location.address}` : ""}
                </p>
              </div>
            </div>
            {canManage ? (
              <Button
                type="button"
                variant="ghost"
                disabled={remove.isPending}
                onClick={async () => {
                  const confirmed = await confirm({
                    title: "Remover local?",
                    description: `O local "${location.name}" será removido e deixará de estar disponível para novos agendamentos.`,
                    confirmLabel: "Remover local",
                    tone: "danger",
                  });
                  if (confirmed) remove.mutate(location.id);
                }}
              >
                <Trash2 size={15} aria-hidden="true" /> Remover local
              </Button>
            ) : null}
          </article>
        ))}
        {loadError || remove.error ? (
          <p role="alert" className="text-sm text-clinical-danger">
            {(loadError ?? remove.error)?.message}
          </p>
        ) : null}
      </div>
      {draft ? (
        <ScheduleDialog title="Novo local" onClose={() => setDraft(null)}>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              create.mutate({ ...draft, name: draft.name.trim() });
            }}
          >
            <Field label="Nome">
              <Input
                required
                maxLength={160}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </Field>
            <Field label="Endereço">
              <Input
                maxLength={300}
                value={draft.address}
                onChange={(event) => setDraft({ ...draft, address: event.target.value })}
              />
            </Field>
            <Field label="Modalidade">
              <Select
                value={draft.modality}
                onChange={(event) => {
                  if (isServiceModality(event.target.value))
                    setDraft({ ...draft, modality: event.target.value });
                }}
              >
                {Object.entries(modalityLabels).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="submit" disabled={!draft.name.trim() || create.isPending}>
              Salvar local
            </Button>
            <ErrorNotice
              error={create.error}
              message="Não foi possível criar o local de atendimento."
            />
          </form>
        </ScheduleDialog>
      ) : null}
    </Panel>
  );
}
