import { buildLabChartGroups } from "@pluma/client-runtime/clinical-trends";
import { consultationAllowsAi, type Consultation } from "@pluma/contracts/consultation";
import {
  CorrectLabResultInput,
  CreateLabResultInput,
  type VersionedEncounterLabResult,
} from "@pluma/contracts/realtime/encounter-api";
import {
  editedLabValue,
  absoluteRenalAnalytes,
  labAnalyteLabel,
  labCollectionDateLabel,
  labValueLabel,
  labValueText,
  lipidAnalytes,
} from "@pluma/client-runtime/lab-review";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useState } from "react";
import { Action, Field, Message, Section } from "../../ui";
import { FeedbackSlot, useSuccessNotice } from "../../feedback";
import { Skeleton } from "../../skeleton";
import { ClinicalTrends } from "./clinical-trends";
import { LabImport } from "./lab-import";
import type { PatientPanelProps } from "./types";

export function LabsPanel({
  hub,
  patient,
  encounter,
  canWrite,
  consultations,
  assertEncounterCurrent,
}: PatientPanelProps & { consultations?: readonly Consultation[] }) {
  const queries = useQueryClient();
  const key = ["chart", patient.id, "longitudinal"];
  const history = useQuery({
    queryKey: key,
    queryFn: () => hub.clinical.getPatientLongitudinalContext(patient.id),
  });
  const success = useSuccessNotice();
  const [editing, setEditing] = useState<typeof VersionedEncounterLabResult.Type | null>();
  const [form, setForm] = useState({
    analyte: "",
    value: "",
    unit: "",
    measuredAt: "",
    reason: "",
    requestId: "",
  });
  const begin = (lab: typeof VersionedEncounterLabResult.Type | null) => {
    setEditing(lab);
    setForm({
      analyte: lab?.analyte ?? "",
      value: lab ? labValueText(lab.value) : "",
      unit: lab?.unit ?? "",
      measuredAt: lab?.measuredAt ?? new Date().toISOString(),
      reason: "",
      requestId: hub.newRequestId(),
    });
  };
  const checkContext = () => {
    if (!assertEncounterCurrent) throw new Error("O contexto do atendimento não está disponível.");
    assertEncounterCurrent();
  };
  const save = useMutation({
    mutationFn: () => {
      checkContext();
      const measuredAt = form.measuredAt;
      const valid = editing
        ? CorrectLabResultInput.fields.measuredAt
        : CreateLabResultInput.fields.measuredAt;
      if (!Schema.is(valid)(measuredAt)) throw new Error("Informe uma data e hora válidas.");
      const base = {
        requestId: form.requestId,
        analyte: form.analyte.trim(),
        value: editedLabValue(form.value, false),
        unit: form.unit.trim(),
        measuredAt: measuredAt.length === 10 ? measuredAt : new Date(measuredAt).toISOString(),
      };
      if (editing) {
        const parsed = Schema.decodeUnknownResult(CorrectLabResultInput)({
          ...base,
          value: editedLabValue(form.value, typeof editing.value !== "number"),
          unit: base.unit || null,
          expectedRevision: editing.revision,
          reason: form.reason,
        });
        if (parsed._tag === "Failure")
          throw new Error("Confira o valor, a unidade e o motivo da correção.");
        return hub.clinical.correctLabResult(
          patient.id,
          editing.id,
          Schema.encodeSync(CorrectLabResultInput)(parsed.success),
        );
      }
      const parsed = Schema.decodeUnknownResult(CreateLabResultInput)({
        ...base,
        consultationId: encounter?.id ?? null,
      });
      if (parsed._tag === "Failure")
        throw new Error("Confira o analito, o valor, a unidade e a data.");
      return hub.clinical.createLabResult(
        patient.id,
        Schema.encodeSync(CreateLabResultInput)(parsed.success),
      );
    },
    onSuccess: async () => {
      success.show(editing ? "Correção salva" : "Resultado salvo");
      setEditing(undefined);
      await queries.invalidateQueries({ queryKey: ["chart", patient.id] });
    },
  });
  const trendGroups = history.data ? buildLabChartGroups(history.data.labs) : [];
  return (
    <Section title="Resultados laboratoriais">
      <ClinicalTrends
        title="Evolução dos exames laboratoriais"
        groups={trendGroups}
        {...(consultations ? { consultations } : {})}
      />
      {canWrite &&
        (!encounter || consultationAllowsAi(encounter.aiPreference)) &&
        editing === undefined && (
          <LabImport
            key={`${patient.id}:${encounter?.id ?? ""}`}
            hub={hub}
            patientId={patient.id}
            consultationId={encounter?.id}
            assertEncounterCurrent={checkContext}
            onSaved={() => queries.invalidateQueries({ queryKey: ["chart", patient.id] })}
          />
        )}
      {history.isPending && <Skeleton format="list" rows={2} />}
      {history.error && <Message error>{history.error.message}</Message>}
      {history.data?.labs.map((lab) => (
        <Section key={lab.id} title={labAnalyteLabel(lab.analyte)}>
          <Message>{`${labValueLabel(lab.value, lab.unit)} · ${labCollectionDateLabel(lab.measuredAt)}`}</Message>
          {lab.ocrSource?.referenceRange ? (
            <Message muted>{`Ref.: ${lab.ocrSource.referenceRange}`}</Message>
          ) : null}
          {canWrite && editing === undefined && (
            <Action label="Corrigir resultado" secondary onPress={() => begin(lab)} />
          )}
        </Section>
      ))}
      {canWrite && editing === undefined && (
        <>
          <Action label="Registrar resultado" onPress={() => begin(null)} />
          <FeedbackSlot success={success.notice} />
        </>
      )}
      {editing !== undefined && (
        <>
          <Action
            label="Creatinina sérica (mg/dL)"
            secondary
            disabled={save.isPending}
            onPress={() => setForm({ ...form, analyte: "creatinine", unit: "mg/dL" })}
          />
          <Action
            label="TFGe"
            secondary
            onPress={() => setForm({ ...form, analyte: "egfr", unit: "mL/min/1.73 m²" })}
          />
          {absoluteRenalAnalytes.map(([analyte, label]) => (
            <Action
              key={analyte}
              label={label + " (mL/min)"}
              secondary
              disabled={save.isPending}
              onPress={() => setForm({ ...form, analyte, unit: "mL/min" })}
            />
          ))}
          <Action
            label="HbA1c (%)"
            secondary
            disabled={save.isPending}
            onPress={() => setForm({ ...form, analyte: "hba1c", unit: "%" })}
          />
          <Action
            label="Hemoglobina (g/dL)"
            secondary
            disabled={save.isPending}
            onPress={() => setForm({ ...form, analyte: "hemoglobin", unit: "g/dL" })}
          />
          <Action
            label="TSH (mUI/L)"
            secondary
            disabled={save.isPending}
            onPress={() => setForm({ ...form, analyte: "tsh", unit: "mUI/L" })}
          />
          {lipidAnalytes.map(([analyte, label]) => (
            <Action
              key={analyte}
              label={label + " (mg/dL)"}
              secondary
              disabled={save.isPending}
              onPress={() => setForm({ ...form, analyte, unit: "mg/dL" })}
            />
          ))}
          <Field
            label="Analito"
            value={form.analyte}
            onChangeText={(analyte) => setForm({ ...form, analyte })}
            editable={!save.isPending}
          />
          <Field
            label="Valor"
            keyboardType={editing && typeof editing.value !== "number" ? "default" : "decimal-pad"}
            value={form.value}
            onChangeText={(value) => setForm({ ...form, value })}
            editable={!save.isPending}
          />
          <Field
            label="Unidade"
            value={form.unit}
            onChangeText={(unit) => setForm({ ...form, unit })}
            editable={!save.isPending}
          />
          <Field
            label={
              editing?.measuredAt.length === 10
                ? "Data da coleta (AAAA-MM-DD)"
                : "Data e hora da medição (ISO 8601)"
            }
            value={form.measuredAt}
            onChangeText={(measuredAt) => setForm({ ...form, measuredAt })}
            editable={!save.isPending}
          />
          {editing && (
            <Field
              label="Motivo da correção"
              value={form.reason}
              onChangeText={(reason) => setForm({ ...form, reason })}
              editable={!save.isPending}
            />
          )}
          <Action
            label={
              save.isPending
                ? editing
                  ? "Salvando correção…"
                  : "Salvando resultado…"
                : editing
                  ? "Salvar correção"
                  : "Salvar resultado"
            }
            loading={save.isPending}
            disabled={save.isPending}
            onPress={() => save.mutate()}
          />
          <Action
            label="Cancelar"
            secondary
            disabled={save.isPending}
            onPress={() => setEditing(undefined)}
          />
          <FeedbackSlot success={success.notice} error={save.error?.message} />
        </>
      )}
    </Section>
  );
}
