import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { VersionedVitalSigns } from "@pluma/contracts/clinical-summary";
import {
  startVitalCorrection,
  selectVitalField,
  vitalCorrectionCommand,
  vitalCorrectionFields,
  type VitalCorrectionDraft,
} from "@pluma/client-runtime/vital-correction";
import { Action, Field, Message, Section, SelectField } from "../../ui";
import type { PatientPanelProps } from "./types";
export function VitalCorrection({
  hub,
  measurement,
}: {
  hub: PatientPanelProps["hub"];
  measurement: VersionedVitalSigns;
}) {
  const queries = useQueryClient(),
    [draft, setDraft] = useState<VitalCorrectionDraft | null>(null);
  const refresh = () => queries.invalidateQueries({ queryKey: ["chart", measurement.patientId] });
  const save = useMutation({
    mutationFn: (edit: VitalCorrectionDraft) =>
      hub.records.correctVitalSigns(
        edit.measurement.patientId,
        edit.measurement.id,
        vitalCorrectionCommand(edit),
      ),
    onSuccess: () => {
      setDraft(null);
      return refresh();
    },
    onError: refresh,
  });
  if (!draft)
    return (
      <Action
        secondary
        label="Retificar aferição"
        onPress={() => {
          save.reset();
          setDraft(startVitalCorrection(measurement, hub.newRequestId()));
        }}
      />
    );
  return (
    <Section title={"Retificar versão " + draft.measurement.revision}>
      <SelectField
        label="Medida a retificar"
        options={vitalCorrectionFields}
        value={draft.field}
        disabled={save.isPending}
        onChange={(field) => setDraft(selectVitalField(draft, field))}
      />
      <Field
        label="Valor corrigido"
        value={draft.text}
        editable={!save.isPending}
        onChangeText={(text) => setDraft({ ...draft, text })}
      />
      <Field
        label="Motivo da retificação"
        value={draft.reason}
        maxLength={500}
        editable={!save.isPending}
        onChangeText={(reason) => setDraft({ ...draft, reason })}
      />
      <Message>
        O original permanece no histórico. Documentos já emitidos não serão alterados.
      </Message>
      {draft.measurement.revision !== measurement.revision && (
        <Message error>
          Há uma versão mais recente. Cancele e confira a aferição antes de retificar.
        </Message>
      )}
      {save.error && <Message error>{save.error.message}</Message>}
      {draft.reason.trim().length < 5 && (
        <Message muted>
          Informe o motivo da retificação (ao menos 5 caracteres) para confirmar.
        </Message>
      )}
      <Action
        label={save.isPending ? "Salvando retificação…" : "Confirmar retificação"}
        loading={save.isPending}
        disabled={save.isPending || draft.reason.trim().length < 5}
        onPress={() => save.mutate(draft)}
      />
      <Action
        secondary
        label="Cancelar retificação"
        disabled={save.isPending}
        onPress={() => setDraft(null)}
      />
    </Section>
  );
}
