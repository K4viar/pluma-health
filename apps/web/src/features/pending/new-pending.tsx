import type { PendingItem } from "@pluma/contracts/clinical/workspace-ops";
import { Dialog, useToast } from "@pluma/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Field, Input, Select, Textarea } from "../../components/ui/primitives";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";
import { ErrorNotice } from "../ui-feedback";

export const areas = {
  clinical: "Clínico",
  schedule: "Agenda",
  documentation: "Documentação",
  administrative: "Administração",
};
export const priorities = { low: "Baixa", medium: "Média", high: "Alta" };

export function NewPending({
  onClose,
  patient,
}: {
  onClose: () => void;
  patient?: { id: string; fullName: string } | undefined;
}) {
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [area, setArea] = useState<PendingItem["area"]>("clinical");
  const [priority, setPriority] = useState<PendingItem["priority"]>("medium");
  const [dueAt, setDueAt] = useState("");
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      workspaceApi.createPending({
        title: title.trim(),
        ...(patient ? { patientId: patient.id } : {}),
        description: description.trim(),
        area,
        priority,
        dueAt: dueAt ? new Date(dueAt).toISOString() : null,
      }),
    onSuccess: () => {
      toast({ title: "Pendência criada.", tone: "success" });
      void client.invalidateQueries({ queryKey: workspaceKey("pending") });
      onClose();
    },
  });
  return (
    <Dialog
      open
      title="Nova pendência"
      onClose={() => {
        if (!save.isPending) onClose();
      }}
    >
      <form
        className="grid gap-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim() && !save.isPending) save.mutate();
        }}
      >
        <fieldset disabled={save.isPending} className="grid gap-4">
          {patient ? (
            <p className="rounded-md border border-clinical-border p-2 text-sm">
              <strong>Paciente:</strong> {patient.fullName}
            </p>
          ) : null}
          <Field label="Título">
            <Input
              required
              value={title}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
          <Field label="Motivo">
            <Textarea
              value={description}
              maxLength={2000}
              onChange={(event) => setDescription(event.target.value)}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Área">
              <Select
                value={area}
                onChange={(event) => {
                  const value = event.target.value;
                  if (
                    value === "clinical" ||
                    value === "schedule" ||
                    value === "documentation" ||
                    value === "administrative"
                  )
                    setArea(value);
                }}
              >
                {Object.entries(areas).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Prioridade">
              <Select
                value={priority}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === "low" || value === "medium" || value === "high") setPriority(value);
                }}
              >
                {Object.entries(priorities).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Prazo">
            <Input
              type="datetime-local"
              value={dueAt}
              onChange={(event) => setDueAt(event.target.value)}
            />
          </Field>
          <ErrorNotice
            error={save.error}
            message="Não foi possível criar a pendência. Confira os campos e tente novamente."
          />
          <Button type="submit" disabled={!title.trim() || save.isPending}>
            {save.isPending ? "Criando…" : "Criar pendência"}
          </Button>
        </fieldset>
      </form>
    </Dialog>
  );
}
