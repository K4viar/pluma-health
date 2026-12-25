import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import {
  beginSafetyCourse,
  courseFields,
  safetyCourseCommand,
  courseSourceOptions,
  type CourseDraft,
} from "@pluma/client-runtime/care-plan";
import type { PatientSafetyEntryView } from "@pluma/contracts/patient-safety";
import { Action, Field, Message, SelectField } from "../../ui";
import type { PatientPanelProps } from "./types";

export function SafetyCourse({
  entry,
  hub,
  canWrite,
  onSaved,
  onEditingChange,
}: {
  entry: PatientSafetyEntryView;
  hub: PatientPanelProps["hub"];
  canWrite: boolean;
  onSaved: () => Promise<void>;
  onEditingChange?: ((editing: boolean) => void) | undefined;
}) {
  const [draft, set] = useState<CourseDraft | null>(null);
  const updateDraft = (next: CourseDraft | null) => {
    set(next);
    onEditingChange?.(next !== null);
  };
  const save = useMutation({
    mutationFn: (d: CourseDraft) =>
      hub.records.updatePatientSafetyEntry(d.id, safetyCourseCommand(d)),
    onSuccess: async () => {
      updateDraft(null);
      await onSaved();
    },
    onError: onSaved,
  });
  if (entry.conflicted) return <Message error>Item com versões divergentes.</Message>;
  const stale = draft && entry.sourceHead !== draft.head;
  return (
    <>
      {entry.course && (
        <Message>{[entry.course.purpose, entry.course.plan].filter(Boolean).join(" · ")}</Message>
      )}
      {canWrite && entry.sourceHead && !draft && (
        <Action
          secondary
          label="Revisar evolução"
          onPress={() => {
            save.reset();
            updateDraft(beginSafetyCourse(entry, () => hub.newRequestId()));
          }}
        />
      )}
      {draft && canWrite && (
        <>
          {courseFields.map(([key, label, maxLength]) => (
            <Field
              key={key}
              label={label + (key === "start" || key === "end" ? " (AAAA-MM-DD)" : "")}
              maxLength={maxLength}
              value={draft[key]}
              onChangeText={(v) => set({ ...draft, [key]: v })}
            />
          ))}
          <SelectField
            label="Origem"
            value={draft.source.kind === "manual" ? draft.source.basis : "encounter"}
            options={
              draft.source.kind === "manual"
                ? courseSourceOptions
                : [["encounter", "Atendimento vinculado"], ...courseSourceOptions]
            }
            onChange={(v) => {
              const selected = courseSourceOptions.find(([basis]) => basis === v);
              if (selected) set({ ...draft, source: { kind: "manual", basis: selected[0] } });
            }}
          />
          <SelectField
            label="Estado"
            value={draft.status}
            options={[
              ["active", "Ativo"],
              ["inactive", "Inativo"],
              ["resolved", "Resolvido"],
            ]}
            onChange={(status) => set({ ...draft, status })}
          />
          {stale && <Message error>O registro mudou. Revise a versão atual.</Message>}
          {save.error && <Message error>{save.error.message}</Message>}
          <Action
            label="Confirmar evolução"
            disabled={!!stale || save.isPending || draft.reason.trim().length < 5}
            onPress={() => save.mutate(draft)}
          />
          <Action
            label="Cancelar"
            secondary
            disabled={save.isPending}
            onPress={() => updateDraft(null)}
          />
        </>
      )}
    </>
  );
}
