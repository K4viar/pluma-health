import type { PatientGroup } from "@pluma/contracts/clinical/workspace-ops";
import { Dialog, useToast } from "@pluma/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button, Field, Input, Select, Textarea } from "../../components/ui/primitives";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";

const groupTones = {
  sage: "bg-clinical-success-surface text-clinical-text",
  blue: "bg-clinical-info-surface text-clinical-text",
  rose: "bg-clinical-danger-surface text-clinical-text",
  amber: "bg-clinical-warning-surface text-clinical-text",
};

export function groupTone(color: string) {
  if (color === "blue" || color === "rose" || color === "amber") return groupTones[color];
  return groupTones.sage;
}

export function GroupBadge({ group }: { group: PatientGroup }) {
  return (
    <span className={`rounded-full px-2 py-1 text-xs font-medium ${groupTone(group.color)}`}>
      {group.name}
    </span>
  );
}

export function GroupMembershipDialog({
  groups,
  patientIds,
  onClose,
}: {
  groups: readonly PatientGroup[];
  patientIds: string[];
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  const save = useMutation({
    mutationFn: async () => {
      const results = await Promise.allSettled(
        Object.entries(changes).map(([id, assigned]) =>
          workspaceApi.groupMembers(id, patientIds, assigned ? "add" : "remove"),
        ),
      );
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    },
    onSuccess: onClose,
    onSettled: () => client.invalidateQueries({ queryKey: workspaceKey("groups") }),
  });
  return (
    <Dialog
      open
      title="Editar grupos"
      onClose={() => {
        if (!save.isPending) onClose();
      }}
    >
      <form
        className="grid gap-3 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        {!groups.length && (
          <p className="text-sm text-clinical-muted">
            Crie um grupo na lista de pacientes para adicionar membros.
          </p>
        )}
        {groups.map((group) => {
          const assigned = patientIds.filter((id) => group.patientIds.includes(id)).length;
          return (
            <label key={group.id} className="flex min-h-10 items-center gap-2">
              <input
                type="checkbox"
                checked={changes[group.id] ?? assigned === patientIds.length}
                ref={(input) => {
                  if (input)
                    input.indeterminate =
                      changes[group.id] === undefined &&
                      assigned > 0 &&
                      assigned < patientIds.length;
                }}
                onChange={(event) =>
                  setChanges((previous) => ({ ...previous, [group.id]: event.target.checked }))
                }
              />

              <GroupBadge group={group} />
            </label>
          );
        })}
        {save.error && <p role="alert">{save.error.message}</p>}
        <Button type="submit" disabled={save.isPending || !Object.keys(changes).length}>
          Salvar grupos
        </Button>
      </form>
    </Dialog>
  );
}

export function GroupEditor({
  group,
  onClose,
  onSaved,
}: {
  group: PatientGroup | null;
  onClose: () => void;
  onSaved: (id?: string) => void;
}) {
  const { toast } = useToast();
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const cancelRemoveRef = useRef<HTMLButtonElement>(null);
  const removeButtonRef = useRef<HTMLButtonElement>(null);
  const wasConfirmingRemove = useRef(false);
  useEffect(() => {
    if (confirmingRemove) {
      wasConfirmingRemove.current = true;
      cancelRemoveRef.current?.focus();
    } else if (wasConfirmingRemove.current) {
      wasConfirmingRemove.current = false;
      removeButtonRef.current?.focus();
    }
  }, [confirmingRemove]);
  const client = useQueryClient();
  const [name, setName] = useState(group?.name ?? "");
  const [description, setDescription] = useState(group?.description ?? "");
  const [color, setColor] = useState(group?.color ?? "sage");
  const save = useMutation({
    mutationFn: async (remove: boolean) => {
      if (remove && group) {
        await workspaceApi.deleteGroup(group.id);
        return undefined;
      }
      const input = { name: name.trim(), color, description: description.trim() };
      const result = group
        ? await workspaceApi.updateGroup(group.id, input)
        : await workspaceApi.createGroup(input);
      return result.group.id;
    },
    onSuccess: (id, remove) => {
      toast({
        title: remove ? "Grupo removido." : group ? "Grupo atualizado." : "Grupo criado.",
        tone: "success",
      });
      void client.invalidateQueries({ queryKey: workspaceKey("groups") });
      onSaved(id);
    },
  });
  return (
    <Dialog
      open
      title={
        confirmingRemove ? "Remover grupo de pacientes?" : group ? "Editar grupo" : "Novo grupo"
      }
      onClose={() => {
        if (save.isPending) return;
        // Esc/Fechar first leaves the removal question, then closes.
        if (confirmingRemove) {
          save.reset();
          setConfirmingRemove(false);
        } else onClose();
      }}
    >
      {confirmingRemove && group ? (
        <div className="grid gap-4 p-5">
          <p className="text-sm text-clinical-muted">
            O grupo "{group.name}" será removido. Os pacientes continuam cadastrados.
          </p>
          {save.error && <p role="alert">{save.error.message}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              ref={cancelRemoveRef}
              type="button"
              variant="secondary"
              disabled={save.isPending}
              onClick={() => {
                save.reset();
                setConfirmingRemove(false);
              }}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={save.isPending}
              onClick={() => save.mutate(true)}
            >
              Remover grupo
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="grid gap-4 p-5"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(false);
          }}
        >
          <Field label="Nome">
            <Input
              value={name}
              required
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label="Cor">
            <Select value={color} onChange={(event) => setColor(event.target.value)}>
              <option value="sage">Verde</option>
              <option value="blue">Azul</option>
              <option value="rose">Rosa</option>
              <option value="amber">Âmbar</option>
            </Select>
          </Field>
          <Field label="Descrição">
            <Textarea
              value={description}
              maxLength={300}
              onChange={(event) => setDescription(event.target.value)}
            />
          </Field>
          {save.error && <p role="alert">{save.error.message}</p>}
          <div className="flex flex-wrap justify-between gap-2">
            {group && (
              <Button
                ref={removeButtonRef}
                type="button"
                variant="danger"
                disabled={save.isPending}
                onClick={() => setConfirmingRemove(true)}
              >
                Remover grupo
              </Button>
            )}
            <Button type="submit" disabled={!name.trim() || save.isPending}>
              Salvar grupo
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
