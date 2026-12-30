import type { ClinicService } from "@pluma/contracts/clinical/schedule";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { getSession, queryKeys } from "../../lib/api";
import * as schedule from "../../lib/api/schedule";
import { DurationStepper, ScheduleDialog } from "../agenda/schedule-controls";
import { isServiceModality, modalityLabels } from "./schedule-settings-section";

type ServiceForm = Pick<
  ClinicService,
  | "name"
  | "category"
  | "durationMinutes"
  | "modality"
  | "preparationInstructions"
  | "clinicianUserIds"
>;

function searchText(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR");
}

export function ServicesSettingsSection() {
  const client = useQueryClient();
  const [term, setTerm] = useState("");
  const [editor, setEditor] = useState<{ id?: string; values: ServiceForm } | null>(null);
  const [removing, setRemoving] = useState<ClinicService | null>(null);
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canManage = roleHasPermission(session.data?.user?.role ?? "viewer", "settings:manage");
  const services = useQuery({
    queryKey: schedule.scheduleKeys.resource("services"),
    queryFn: schedule.listClinicServices,
  });
  const professionals = useQuery({
    queryKey: schedule.scheduleKeys.resource("professionals"),
    queryFn: schedule.listScheduleProfessionals,
  });
  const filtered = services.data?.filter(({ name, category }) =>
    searchText(`${name} ${category}`).includes(searchText(term.trim())),
  );
  const invalidate = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: schedule.scheduleKeys.resource("services") }),
      client.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
    ]);
  const save = useMutation({
    mutationFn: ({ id, values }: NonNullable<typeof editor>) =>
      id ? schedule.updateClinicService(id, values) : schedule.createClinicService(values),
    onSuccess: async () => {
      setEditor(null);
      await invalidate();
    },
  });
  const toggle = useMutation({
    mutationFn: (service: ClinicService) =>
      schedule.updateClinicService(service.id, { active: !service.active }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: schedule.removeClinicService,
    onSuccess: async () => {
      setRemoving(null);
      await invalidate();
    },
  });

  function openEditor(service?: ClinicService) {
    save.reset();
    setEditor(
      service
        ? {
            id: service.id,
            values: {
              name: service.name,
              category: service.category,
              durationMinutes: service.durationMinutes,
              modality: service.modality,
              preparationInstructions: service.preparationInstructions,
              clinicianUserIds: service.clinicianUserIds,
            },
          }
        : {
            values: {
              name: "",
              category: "Consulta",
              durationMinutes: 30,
              modality: "both",
              preparationInstructions: "",
              clinicianUserIds: [],
            },
          },
    );
  }

  const values = editor?.values;
  function change(patch: Partial<ServiceForm>) {
    setEditor((current) =>
      current ? { ...current, values: { ...current.values, ...patch } } : null,
    );
  }

  return (
    <Panel>
      <SectionHeader
        title="Serviços"
        action={
          canManage ? (
            <Button type="button" onClick={() => openEditor()}>
              <Plus size={16} aria-hidden="true" /> Novo serviço
            </Button>
          ) : undefined
        }
      />
      <div className="grid gap-3">
        {(services.data?.length ?? 0) > 8 || term ? (
          <Field label="Buscar serviço">
            <Input
              type="search"
              placeholder="Nome ou categoria"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
            />
          </Field>
        ) : null}
        {services.isPending ? <RowsSkeleton label="Carregando serviços" rows={4} /> : null}
        {filtered?.length === 0 ? <EmptyState>Nenhum serviço encontrado.</EmptyState> : null}
        {filtered?.map((service) => (
          <article
            key={service.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-clinical-border p-3"
          >
            <div className="grid gap-1">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold">{service.name}</h3>
                {!service.active ? <Badge tone="slate">Inativo</Badge> : null}
              </div>
              <p className="text-xs text-clinical-muted">
                {service.category} · {service.durationMinutes} min ·{" "}
                {modalityLabels[service.modality]}
              </p>
            </div>
            {canManage ? (
              <div className="flex flex-wrap items-center gap-1">
                <Button type="button" variant="secondary" onClick={() => openEditor(service)}>
                  Editar
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={toggle.isPending}
                  onClick={() => toggle.mutate(service)}
                >
                  {service.active ? "Desativar" : "Ativar"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={`Remover ${service.name}`}
                  onClick={() => {
                    remove.reset();
                    setRemoving(service);
                  }}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </Button>
              </div>
            ) : null}
          </article>
        ))}
        {services.error || toggle.error ? (
          <p role="alert" className="text-sm text-clinical-danger">
            {(services.error ?? toggle.error)?.message}
          </p>
        ) : null}
      </div>
      {editor && values ? (
        <ScheduleDialog
          title={editor.id ? "Editar serviço" : "Novo serviço"}
          onClose={() => setEditor(null)}
        >
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate({
                ...editor,
                values: { ...values, name: values.name.trim(), category: values.category.trim() },
              });
            }}
          >
            <Field label="Nome">
              <Input
                required
                maxLength={160}
                value={values.name}
                onChange={(event) => change({ name: event.target.value })}
              />
            </Field>
            <Field label="Categoria">
              <Input
                required
                maxLength={120}
                value={values.category}
                onChange={(event) => change({ category: event.target.value })}
              />
            </Field>
            <DurationStepper
              value={values.durationMinutes}
              onChange={(durationMinutes) => change({ durationMinutes })}
            />
            <Field label="Modalidade">
              <Select
                value={values.modality}
                onChange={(event) => {
                  if (isServiceModality(event.target.value))
                    change({ modality: event.target.value });
                }}
              >
                {Object.entries(modalityLabels).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Orientações de preparo">
              <Textarea
                maxLength={2000}
                value={values.preparationInstructions}
                onChange={(event) => change({ preparationInstructions: event.target.value })}
              />
            </Field>
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">Profissionais</legend>
              <p className="text-xs text-clinical-muted">
                Sem seleção, o serviço fica disponível para todos.
              </p>
              {professionals.data?.map(({ id, name }) => (
                <label key={id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.clinicianUserIds.includes(id)}
                    onChange={(event) =>
                      change({
                        clinicianUserIds: event.target.checked
                          ? [...values.clinicianUserIds, id]
                          : values.clinicianUserIds.filter((item) => item !== id),
                      })
                    }
                  />{" "}
                  {name}
                </label>
              ))}
              {professionals.error ? (
                <p role="alert" className="text-sm text-clinical-danger">
                  Não foi possível carregar os profissionais.
                </p>
              ) : null}
            </fieldset>
            <Button
              type="submit"
              disabled={save.isPending || !values.name.trim() || !values.category.trim()}
            >
              Salvar serviço
            </Button>
            <ErrorNotice
              error={save.error}
              message="Não foi possível concluir a operação no serviço."
            />
          </form>
        </ScheduleDialog>
      ) : null}
      {removing ? (
        <ScheduleDialog title="Remover serviço" onClose={() => setRemoving(null)}>
          <p className="text-sm">Remover {removing.name} do catálogo?</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => setRemoving(null)}>
              Cancelar
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={remove.isPending}
              onClick={() => remove.mutate(removing.id)}
            >
              Remover serviço
            </Button>
          </div>
          <ErrorNotice
            error={remove.error}
            message="Não foi possível concluir a operação no serviço."
          />
        </ScheduleDialog>
      ) : null}
    </Panel>
  );
}
