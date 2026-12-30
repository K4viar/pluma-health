import type { AppointmentStatus } from "@pluma/contracts/appointment";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button, Field, Select } from "../../components/ui/primitives";
import type { ScheduleProfessional } from "../../lib/api/schedule";
import { appointmentStatuses, isAppointmentStatus } from "./appointment-actions";
import { todayLocalDate } from "./appointment-editor";
import { movePeriod, periodLabel, type AgendaSearch, type AgendaView } from "./calendar-dates";

const views: readonly AgendaView[] = ["Lista", "Dia", "Semana", "Mês"];

export function AgendaFilters({
  status,
  view,
  selectedDate,
  dateFilter,
  hasDate,
  days,
  clinician,
  professionals,
  updateSearch,
  setView,
  setClinician,
}: {
  status: AgendaSearch["status"];
  view: AgendaView;
  selectedDate: string;
  dateFilter: string | null;
  hasDate: boolean;
  days: string[];
  clinician: string;
  professionals: readonly ScheduleProfessional[] | undefined;
  updateSearch: (next: { date?: string | null; status?: AppointmentStatus | null }) => void;
  setView: (view: AgendaView) => void;
  setClinician: (clinician: string) => void;
}) {
  return (
    <div className="flex w-fit max-w-full flex-wrap items-end gap-3 rounded-xl border border-clinical-border bg-clinical-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <fieldset
          aria-label="Visualização da agenda"
          className="min-w-0 border-0 inline-flex rounded-lg bg-clinical-surface-subtle p-1"
        >
          {views.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={view === option}
              className={`min-h-10 rounded-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary ${view === option ? "bg-clinical-surface text-clinical-primary shadow-sm" : "text-clinical-muted hover:text-clinical-text"}`}
              onClick={() => {
                setView(option);
                if (option === "Lista") updateSearch({ date: null });
                else if (!hasDate) updateSearch({ date: selectedDate });
              }}
            >
              {option}
            </button>
          ))}
        </fieldset>
        {view !== "Lista" ? (
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              aria-label="Período anterior"
              onClick={() => updateSearch({ date: movePeriod(view, selectedDate, -1) })}
            >
              <ChevronLeft size={17} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => updateSearch({ date: todayLocalDate() })}
            >
              Hoje
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-label="Próximo período"
              onClick={() => updateSearch({ date: movePeriod(view, selectedDate, 1) })}
            >
              <ChevronRight size={17} aria-hidden="true" />
            </Button>
            <span className="px-1 text-sm font-semibold text-clinical-text">
              {periodLabel(view, selectedDate, days)}
            </span>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {view === "Lista" && dateFilter ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-clinical-muted">
              Mostrando apenas {periodLabel("Dia", dateFilter, [dateFilter])}.
            </span>
            <Button type="button" variant="secondary" onClick={() => updateSearch({ date: null })}>
              Ver próximos horários
            </Button>
          </div>
        ) : null}
        {(professionals?.length ?? 0) > 1 ? (
          <Field label="Profissionais">
            <Select value={clinician} onChange={(event) => setClinician(event.target.value)}>
              <option value="">Todos</option>
              {professionals?.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Status">
          <Select
            value={status ?? ""}
            onChange={(event) =>
              updateSearch({
                status: isAppointmentStatus(event.target.value) ? event.target.value : null,
              })
            }
          >
            <option value="">Todos</option>
            {Object.entries(appointmentStatuses).map(([value, { label }]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </div>
  );
}
