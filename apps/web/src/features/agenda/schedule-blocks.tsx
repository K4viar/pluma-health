import {
  googleBlockLabel,
  googleCalendarReadOnlyLabel,
} from "@pluma/client-runtime/google-calendar";
import type { ClinicLocation, CreateScheduleBlockInput } from "@pluma/contracts/clinical/schedule";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarOff, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  Button,
  EmptyState,
  Field,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
  Select,
} from "../../components/ui/primitives";
import { useConfirmDialog } from "../../components/confirm-dialog";
import { queryKeys } from "../../lib/api";
import * as schedule from "../../lib/api/schedule";
import { todayLocalDate } from "./appointment-editor";
import { formatScheduleDate } from "./calendar-dates";
import { weekdays, WeekdayChips } from "./schedule-controls";

function emptyBlock(): CreateScheduleBlockInput {
  const today = todayLocalDate();
  return {
    clinicianUserId: null,
    locationId: null,
    kind: "full_period",
    startDate: today,
    endDate: today,
    startTime: "08:00",
    endTime: "18:00",
    weekdays: [],
    reason: "",
    showReasonToPatient: false,
  };
}

export function BlocksPanel({
  canWrite,
  canManage,
  actorId,
  locations,
}: {
  canWrite: boolean;
  canManage: boolean;
  actorId: string | undefined;
  locations: readonly ClinicLocation[];
}) {
  const client = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [ended, setEnded] = useState(false);
  const [localOnly, setLocalOnly] = useState(false);
  const [block, setBlock] = useState(emptyBlock);
  const blockScope = ended ? "ended" : "active";
  const blocks = useQuery({
    queryKey: schedule.scheduleKeys.resource("blocks", blockScope),
    queryFn: () => schedule.listScheduleBlocks(blockScope),
    enabled: !showForm,
  });
  const invalidate = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: schedule.scheduleKeys.resource("blocks") }),
      client.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
    ]);
  const create = useMutation({
    mutationFn: () =>
      schedule.createScheduleBlock({
        ...block,
        clinicianUserId: canManage ? null : (actorId ?? null),
        locationId: localOnly ? block.locationId : null,
      }),
    onSuccess: async () => {
      setShowForm(false);
      setEnded(false);
      setLocalOnly(false);
      setBlock(emptyBlock());
      await invalidate();
    },
  });
  const remove = useMutation({ mutationFn: schedule.removeScheduleBlock, onSuccess: invalidate });
  const { confirm, dialog } = useConfirmDialog();
  return (
    <Panel>
      {dialog}
      <SectionHeader title="Bloqueios de agenda" />
      <fieldset aria-label="Bloqueios de agenda" className="min-w-0 border-0 mb-3 flex gap-2">
        {canWrite ? (
          <Button
            type="button"
            variant={showForm ? "primary" : "secondary"}
            aria-pressed={showForm}
            onClick={() => setShowForm(true)}
          >
            Novo bloqueio
          </Button>
        ) : null}
        <Button
          type="button"
          variant={!showForm ? "primary" : "secondary"}
          aria-pressed={!showForm}
          onClick={() => setShowForm(false)}
        >
          Bloqueios
        </Button>
      </fieldset>
      {showForm ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Local do bloqueio">
              <Select
                value={localOnly ? "location" : "all"}
                onChange={(event) => setLocalOnly(event.target.value === "location")}
              >
                <option value="all">Agenda inteira</option>
                <option value="location">Só um local</option>
              </Select>
            </Field>
            {localOnly ? (
              <Field label="Local">
                <Select
                  required
                  value={block.locationId ?? ""}
                  onChange={(event) =>
                    setBlock({ ...block, locationId: event.target.value || null })
                  }
                >
                  <option value="">Selecione</option>
                  {locations
                    .filter(({ active }) => active)
                    .map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                </Select>
              </Field>
            ) : null}
            <Field label="Tipo de bloqueio">
              <Select
                value={block.kind}
                onChange={(event) =>
                  setBlock({
                    ...block,
                    kind: event.target.value === "daily_window" ? "daily_window" : "full_period",
                  })
                }
              >
                <option value="full_period">Período inteiro</option>
                <option value="daily_window">Faixa de horário por dia</option>
              </Select>
            </Field>
            <Field label="Data inicial">
              <Input
                type="date"
                required
                value={block.startDate}
                onChange={(event) => setBlock({ ...block, startDate: event.target.value })}
              />
            </Field>
            <Field label="Data final">
              <Input
                type="date"
                required
                min={block.startDate}
                value={block.endDate}
                onChange={(event) => setBlock({ ...block, endDate: event.target.value })}
              />
            </Field>
          </div>
          {block.kind === "daily_window" ? (
            <>
              <WeekdayChips
                value={block.weekdays}
                onChange={(weekdaysLocal) => setBlock({ ...block, weekdays: weekdaysLocal })}
              />

              <div className="grid grid-cols-2 gap-2">
                <Field label="Início">
                  <Input
                    type="time"
                    required
                    value={block.startTime ?? ""}
                    onChange={(event) => setBlock({ ...block, startTime: event.target.value })}
                  />
                </Field>
                <Field label="Fim">
                  <Input
                    type="time"
                    required
                    value={block.endTime ?? ""}
                    onChange={(event) => setBlock({ ...block, endTime: event.target.value })}
                  />
                </Field>
              </div>
            </>
          ) : null}
          <Field label="Motivo">
            <Input
              required
              maxLength={300}
              value={block.reason}
              onChange={(event) => setBlock({ ...block, reason: event.target.value })}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={block.showReasonToPatient}
              onChange={(event) =>
                setBlock({ ...block, showReasonToPatient: event.target.checked })
              }
            />
            Mostrar o motivo ao paciente
          </label>
          <Button
            type="submit"
            disabled={create.isPending || (block.kind === "daily_window" && !block.weekdays.length)}
          >
            <CalendarOff size={16} aria-hidden="true" /> Salvar bloqueio
          </Button>
          {create.error ? (
            <p role="alert" className="text-sm text-clinical-danger">
              {create.error.message}
            </p>
          ) : null}
        </form>
      ) : (
        <div className="grid gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={ended}
              onChange={(event) => setEnded(event.target.checked)}
            />
            Encerrados
          </label>
          {blocks.isPending ? (
            <LoadingNotice kind="load">Carregando bloqueios...</LoadingNotice>
          ) : null}
          {blocks.data?.length === 0 ? (
            <EmptyState>
              {ended ? "Nenhum bloqueio encerrado." : "Nenhum bloqueio ativo."}
            </EmptyState>
          ) : null}
          {blocks.data?.map((item) => (
            <article
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-clinical-border p-3"
              key={item.id}
            >
              <div>
                <h3 className="text-sm font-semibold">{item.reason || "Horário bloqueado"}</h3>
                <p className="text-xs text-clinical-muted">
                  {item.external
                    ? googleBlockLabel(item) + " · " + googleCalendarReadOnlyLabel
                    : formatScheduleDate(item.startDate) +
                      " a " +
                      formatScheduleDate(item.endDate)}{" "}
                  ·{" "}
                  {item.locationId
                    ? (locations.find(({ id }) => id === item.locationId)?.name ?? "Local removido")
                    : "Agenda inteira"}
                </p>
                {item.kind === "daily_window" ? (
                  <p className="text-xs text-clinical-muted">
                    {weekdays
                      .filter(([id]) => item.weekdays.includes(id))
                      .map(([, label]) => label)
                      .join(", ")}{" "}
                    · {item.startTime}–{item.endTime}
                  </p>
                ) : null}
              </div>
              {!item.external && (canManage || (canWrite && item.clinicianUserId === actorId)) ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={remove.isPending}
                  onClick={async () => {
                    const confirmed = await confirm({
                      title: "Remover bloqueio?",
                      description: "O período voltará a ficar disponível para agendamentos.",
                      confirmLabel: "Remover bloqueio",
                      tone: "danger",
                    });
                    if (confirmed) remove.mutate(item.id);
                  }}
                >
                  <Trash2 size={15} aria-hidden="true" /> Remover bloqueio
                </Button>
              ) : null}
            </article>
          ))}
          {blocks.error || remove.error ? (
            <p role="alert" className="text-sm text-clinical-danger">
              {(blocks.error ?? remove.error)?.message}
            </p>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
