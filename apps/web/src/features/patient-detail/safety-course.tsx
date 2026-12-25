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
import { Button, Field, Input, Select } from "../../components/ui/primitives";
import { updatePatientSafetyEntry } from "../../lib/api";
import { safetyStatusLabel } from "./helpers";

export function SafetyCourse({
  entry,
  canWrite,
  onSaved,
}: {
  entry: PatientSafetyEntryView;
  canWrite: boolean;
  onSaved: () => Promise<void>;
}) {
  const [draft, set] = useState<CourseDraft | null>(null);
  const save = useMutation({
    mutationFn: (d: CourseDraft) => updatePatientSafetyEntry(d.id, safetyCourseCommand(d)),
    onSuccess: async () => {
      set(null);
      await onSaved();
    },
    onError: onSaved,
  });
  if (entry.conflicted) return <p role="alert">Item com versões divergentes.</p>;
  const stale = draft && entry.sourceHead !== draft.head;
  return (
    <div className="grid gap-2">
      <p>{[entry.course?.purpose, entry.course?.plan].filter(Boolean).join(" · ")}</p>
      {canWrite && entry.sourceHead && !draft && (
        <Button
          variant="ghost"
          onClick={() => {
            save.reset();
            set(beginSafetyCourse(entry, () => crypto.randomUUID()));
          }}
        >
          Revisar evolução
        </Button>
      )}
      {draft && canWrite && (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!stale) save.mutate(draft);
          }}
        >
          {courseFields.map(([key, label, maxLength]) => (
            <Field key={key} label={label}>
              <Input
                required={key === "reason"}
                type={key === "start" || key === "end" ? "date" : "text"}
                lang="pt-BR"
                maxLength={maxLength}
                value={draft[key]}
                onChange={(e) => set({ ...draft, [key]: e.target.value })}
              />
            </Field>
          ))}
          <Field label="Origem">
            <Select
              value={draft.source.kind === "manual" ? draft.source.basis : "encounter"}
              onChange={(e) => {
                const selected = courseSourceOptions.find(([basis]) => basis === e.target.value);
                if (selected) set({ ...draft, source: { kind: "manual", basis: selected[0] } });
              }}
            >
              {draft.source.kind === "encounter" && (
                <option value="encounter">Atendimento vinculado</option>
              )}
              {courseSourceOptions.map(([key, l]) => (
                <option key={key} value={key}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Estado">
            <Select
              value={draft.status}
              onChange={(e) => {
                const status = (["active", "inactive", "resolved"] as const).find(
                  (s) => s === e.target.value,
                );
                if (status) set({ ...draft, status });
              }}
            >
              {(["active", "inactive", "resolved"] as const).map((s) => (
                <option key={s} value={s}>
                  {safetyStatusLabel(s)}
                </option>
              ))}
            </Select>
          </Field>
          {stale && <p role="alert">O registro mudou. Revise a versão atual.</p>}
          {save.error && <p role="alert">{save.error.message}</p>}
          <Button
            type="submit"
            disabled={!!stale || save.isPending || draft.reason.trim().length < 5}
          >
            Confirmar evolução
          </Button>
          <Button type="button" variant="ghost" onClick={() => set(null)} disabled={save.isPending}>
            Cancelar
          </Button>
        </form>
      )}
    </div>
  );
}
