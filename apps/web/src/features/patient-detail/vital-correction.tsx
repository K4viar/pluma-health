import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import type { VersionedVitalSigns } from "@pluma/contracts/clinical-summary";
import {
  startVitalCorrection,
  selectVitalField,
  vitalCorrectionCommand,
  vitalCorrectionFields,
  type VitalCorrectionDraft,
} from "@pluma/client-runtime/vital-correction";
import { Button, Field, Input, Select } from "../../components/ui/primitives";
import { correctVitalSigns } from "../../lib/api";
export function VitalCorrection({
  measurement,
  onSaved,
}: {
  measurement: VersionedVitalSigns;
  onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<VitalCorrectionDraft | null>(null);
  const save = useMutation({
    mutationFn: (edit: VitalCorrectionDraft) =>
      correctVitalSigns(
        edit.measurement.patientId,
        edit.measurement.id,
        vitalCorrectionCommand(edit),
      ),
    onSuccess: async () => {
      setDraft(null);
      await onSaved();
    },
    onError: onSaved,
  });
  if (!draft)
    return (
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          save.reset();
          setDraft(startVitalCorrection(measurement, crypto.randomUUID()));
        }}
      >
        Retificar aferição
      </Button>
    );
  return (
    <fieldset disabled={save.isPending} className="grid gap-2">
      <legend>Retificar versão {draft.measurement.revision}</legend>
      <Field label="Medida a retificar">
        <Select
          value={draft.field}
          onChange={(event) => {
            const field = vitalCorrectionFields.find(([key]) => key === event.target.value)?.[0];
            if (field) setDraft(selectVitalField(draft, field));
          }}
        >
          {vitalCorrectionFields.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Valor corrigido">
        <Input
          value={draft.text}
          onChange={(event) => setDraft({ ...draft, text: event.target.value })}
        />
      </Field>
      <Field label="Motivo da retificação">
        <Input
          value={draft.reason}
          maxLength={500}
          onChange={(event) => setDraft({ ...draft, reason: event.target.value })}
        />
      </Field>
      <p>O original permanece no histórico. Documentos já emitidos não serão alterados.</p>
      {draft.measurement.revision !== measurement.revision && (
        <p role="alert">
          Há uma versão mais recente. Cancele e confira a aferição antes de retificar.
        </p>
      )}
      {save.error && <p role="alert">{save.error.message}</p>}
      <Button variant="secondary" onClick={() => setDraft(null)}>
        Cancelar retificação
      </Button>
      <Button disabled={draft.reason.trim().length < 5} onClick={() => save.mutate(draft)}>
        Confirmar retificação
      </Button>
    </fieldset>
  );
}
