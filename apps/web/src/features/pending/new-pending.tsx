import type { PendingItem } from "@pluma/contracts/clinical/workspace-ops";
import { Dialog, useToast } from "@pluma/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { DiscardConfirmation } from "../../components/discard-confirmation";
import { discardDecision } from "../../components/modal-discard";
import { parseLocalDateTime } from "@pluma/medcalc-ui/shared/utils/dateInputMask";
import { CalculatorDateTimeInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateTimeInput.tsx";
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
  const deadline = parseLocalDateTime(dueAt);
  const invalidDeadline = Boolean(dueAt && !deadline);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const returnFormFocus = useRef(false);
  useEffect(() => {
    if (!confirmingDiscard && returnFormFocus.current) {
      returnFormFocus.current = false;
      titleInputRef.current?.focus();
    }
  }, [confirmingDiscard]);
  const continueEditing = () => {
    returnFormFocus.current = true;
    setConfirmingDiscard(false);
  };
  const dirty = Boolean(
    title || description || dueAt || area !== "clinical" || priority !== "medium",
  );
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      workspaceApi.createPending({
        title: title.trim(),
        ...(patient ? { patientId: patient.id } : {}),
        description: description.trim(),
        area,
        priority,
        dueAt: deadline?.toISOString() ?? null,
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
        if (confirmingDiscard) continueEditing();
        else if (discardDecision({ dirty, busy: save.isPending }) === "confirm-discard")
          setConfirmingDiscard(true);
        else if (!save.isPending) onClose();
      }}
    >
      {confirmingDiscard ? (
        <div className="p-5">
          <DiscardConfirmation onContinue={continueEditing} onDiscard={onClose} />
        </div>
      ) : null}
      <form
        className={confirmingDiscard ? "hidden" : "grid gap-4 p-5"}
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim() && !invalidDeadline && !save.isPending) save.mutate();
        }}
      >
        <fieldset disabled={save.isPending} className="grid gap-4">
          {patient ? (
            <p className="text-sm text-clinical-muted">
              Paciente: <span className="font-medium text-clinical-text">{patient.fullName}</span>
            </p>
          ) : null}
          <Field label="Título">
            <Input
              ref={titleInputRef}
              required
              value={title}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
          <Field label="Motivo (opcional)">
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
          <CalculatorDateTimeInput
            label="Prazo (opcional)"
            value={dueAt}
            onChange={setDueAt}
            error={
              invalidDeadline
                ? "Informe uma data e hora válidas ou deixe o prazo em branco."
                : undefined
            }
          />
          <ErrorNotice
            error={save.error}
            message="Não foi possível criar a pendência. Confira os campos e tente novamente."
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={save.isPending}
              onClick={() => {
                if (discardDecision({ dirty, busy: save.isPending }) === "confirm-discard")
                  setConfirmingDiscard(true);
                else if (!save.isPending) onClose();
              }}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={!title.trim() || invalidDeadline || save.isPending}>
              {save.isPending ? "Criando…" : "Criar pendência"}
            </Button>
          </div>
        </fieldset>
      </form>
    </Dialog>
  );
}
