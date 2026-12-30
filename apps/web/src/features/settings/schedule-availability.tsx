import type {
  AvailabilityRange,
  ClinicLocation,
  ClinicService,
  ScheduleAvailability,
} from "@pluma/contracts/clinical/schedule";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { Button, EmptyState, Field, Input, Select } from "../../components/ui/primitives";
import { queryKeys } from "../../lib/api";
import * as schedule from "../../lib/api/schedule";
import { ScheduleDialog, weekdays, WeekdayChips } from "../agenda/schedule-controls";
import { ErrorNotice } from "../ui-feedback";

export function AvailabilityEditor({
  clinicianUserId,
  saved,
  canEdit,
  locations,
  services,
}: {
  clinicianUserId: string;
  saved: ScheduleAvailability | undefined;
  canEdit: boolean;
  locations: readonly ClinicLocation[];
  services: readonly ClinicService[];
}) {
  const client = useQueryClient();
  const [ranges, setRanges] = useState(saved?.ranges ?? []);
  const [maxBookingDaysAhead, setMaxDays] = useState(saved?.maxBookingDaysAhead ?? 60);
  const [draft, setDraft] = useState<AvailabilityRange | null>(null);
  const [removedRange, setRemovedRange] = useState<{
    range: AvailabilityRange;
    index: number;
  } | null>(null);
  const save = useMutation({
    mutationFn: () =>
      schedule.updateScheduleAvailability({ clinicianUserId, maxBookingDaysAhead, ranges }),
    onSuccess: () => {
      setRemovedRange(null);
      return Promise.all([
        client.invalidateQueries({ queryKey: schedule.scheduleKeys.resource("availability") }),
        client.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
      ]);
    },
  });
  return (
    <>
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Antecedência máxima para agendar (dias)">
          <Input
            type="number"
            min={1}
            max={365}
            required
            value={maxBookingDaysAhead || ""}
            disabled={!canEdit}
            onChange={(event) => setMaxDays(Number(event.target.value))}
          />
        </Field>
        {ranges.length === 0 ? (
          <EmptyState>Nenhuma faixa de atendimento cadastrada.</EmptyState>
        ) : null}
        {ranges.map((range) => (
          <div
            key={range.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-clinical-border p-3"
          >
            <div>
              <p className="text-sm font-semibold">
                {weekdays
                  .filter(([id]) => range.weekdays.includes(id))
                  .map(([, label]) => label)
                  .join(", ")}{" "}
                · {range.startTime}–{range.endTime}
              </p>
              <p className="text-xs text-clinical-muted">
                {range.locationIds.length
                  ? range.locationIds
                      .map(
                        (id) =>
                          locations.find((location) => location.id === id)?.name ??
                          "Local removido",
                      )
                      .join(", ")
                  : "Todos os locais"}
                {" · "}
                {range.serviceIds.length
                  ? range.serviceIds
                      .map(
                        (id) =>
                          services.find((service) => service.id === id)?.name ?? "Serviço removido",
                      )
                      .join(", ")
                  : "Todos os serviços"}
              </p>
            </div>
            {canEdit ? (
              <div className="flex gap-1">
                <Button type="button" variant="ghost" onClick={() => setDraft(range)}>
                  Editar faixa
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    // Draft state until Salvar: remove directly, with undo.
                    setRemovedRange({ range, index: ranges.indexOf(range) });
                    setRanges(ranges.filter(({ id }) => id !== range.id));
                  }}
                >
                  Remover faixa
                </Button>
              </div>
            ) : null}
          </div>
        ))}
        {removedRange ? (
          <output className="flex flex-wrap items-center gap-2 text-sm">
            Faixa removida.
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                const next = [...ranges];
                next.splice(Math.min(removedRange.index, next.length), 0, removedRange.range);
                setRanges(next);
                setRemovedRange(null);
              }}
            >
              Desfazer
            </Button>
          </output>
        ) : null}
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                setDraft({
                  id: crypto.randomUUID(),
                  weekdays: [],
                  startTime: "08:00",
                  endTime: "18:00",
                  locationIds: [],
                  serviceIds: [],
                })
              }
            >
              <Plus size={16} aria-hidden="true" /> Nova faixa
            </Button>
            <Button type="submit" disabled={save.isPending}>
              Salvar
            </Button>
          </div>
        ) : null}
        <ErrorNotice
          error={save.error}
          message="Não foi possível salvar os horários. Eles continuam como estavam."
        />
      </form>
      {draft ? (
        <ScheduleDialog
          title={ranges.some(({ id }) => id === draft.id) ? "Editar faixa" : "Nova faixa"}
          onClose={() => setDraft(null)}
        >
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const next = ranges.some(({ id }) => id === draft.id)
                ? ranges.map((range) => (range.id === draft.id ? draft : range))
                : [...ranges, draft];
              setRanges(next);
              setDraft(null);
            }}
          >
            <WeekdayChips
              value={draft.weekdays}
              onChange={(days) => setDraft({ ...draft, weekdays: days })}
            />

            <div className="grid grid-cols-2 gap-2">
              <Field label="Início">
                <Input
                  type="time"
                  lang="pt-BR"
                  required
                  value={draft.startTime}
                  onChange={(event) => setDraft({ ...draft, startTime: event.target.value })}
                />
              </Field>
              <Field label="Fim">
                <Input
                  type="time"
                  lang="pt-BR"
                  required
                  value={draft.endTime}
                  onChange={(event) => setDraft({ ...draft, endTime: event.target.value })}
                />
              </Field>
            </div>
            <Field label="Locais">
              {locations.some(({ active }) => active) ? (
                <Select
                  multiple
                  value={draft.locationIds}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      locationIds: Array.from(event.target.selectedOptions, ({ value }) => value),
                    })
                  }
                >
                  {locations
                    .filter(({ active }) => active)
                    .map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                </Select>
              ) : (
                <p className="text-sm text-clinical-muted">
                  Nenhum local cadastrado — a faixa vale para todos.
                </p>
              )}
            </Field>
            <Field label="Serviços">
              {services.some(({ active }) => active) ? (
                <Select
                  multiple
                  value={draft.serviceIds}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      serviceIds: Array.from(event.target.selectedOptions, ({ value }) => value),
                    })
                  }
                >
                  {services
                    .filter(({ active }) => active)
                    .map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                </Select>
              ) : (
                <p className="text-sm text-clinical-muted">
                  Nenhum serviço cadastrado — a faixa vale para todos.
                </p>
              )}
            </Field>
            <p className="text-xs text-clinical-muted">
              Deixe a seleção vazia para incluir todos os locais ou serviços.
            </p>
            {draft.locationIds.length || draft.serviceIds.length ? (
              <div className="flex flex-wrap gap-2">
                {draft.locationIds.length ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setDraft({ ...draft, locationIds: [] })}
                  >
                    Limpar locais
                  </Button>
                ) : null}
                {draft.serviceIds.length ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setDraft({ ...draft, serviceIds: [] })}
                  >
                    Limpar serviços
                  </Button>
                ) : null}
              </div>
            ) : null}
            <Button
              type="submit"
              disabled={!draft.weekdays.length || draft.startTime >= draft.endTime}
            >
              Confirmar faixa
            </Button>
          </form>
        </ScheduleDialog>
      ) : null}
    </>
  );
}
