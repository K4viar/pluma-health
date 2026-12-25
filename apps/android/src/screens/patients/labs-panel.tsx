import { buildLabChartGroups } from "@pluma/client-runtime/clinical-trends";
import { consultationAllowsAi, type Consultation } from "@pluma/contracts/consultation";
import type { VersionedEncounterLabResult } from "@pluma/contracts/realtime/encounter-api";
import { labCollectionDateLabel, labValueLabel } from "@pluma/client-runtime/lab-review";
import { labAnalyteLabel } from "@pluma/contracts/clinical/lab-measurement";
import {
  censorOperators,
  dateKinds,
  labFormChanges,
  manualLabForm,
  manualLabPresets,
  needsUnitChoice,
  readLabForm,
  selectLabDateKind,
  valueKinds,
} from "@pluma/client-runtime/lab-measurement";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Action, Field, Message, Section, SelectField } from "../../ui";
import { DateField } from "../../date-field";
import { useClinicalAlert } from "../../clinical-alert";
import { FeedbackSlot, useSuccessNotice } from "../../feedback";
import { Skeleton } from "../../skeleton";
import { outsideReference } from "../../lab-reference";
import { ClinicalTrends } from "./clinical-trends";
import { LabImport } from "./lab-import";
import type { PatientPanelProps } from "./types";

const presetOptions = manualLabPresets.map(
  ({ label, unit }) => [label, unit ? label + " (" + unit + ")" : label] as const,
);
export function LabsPanel(props: PatientPanelProps & { consultations?: readonly Consultation[] }) {
  return (
    <ScopedLabsPanel
      key={JSON.stringify([props.patient.id, props.encounter?.id ?? null])}
      {...props}
    />
  );
}
function ScopedLabsPanel({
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
  const showAlert = useClinicalAlert();
  const [editing, setEditing] = useState<typeof VersionedEncounterLabResult.Type | null>();
  const [form, setForm] = useState(() => ({ ...manualLabForm(), reason: "", requestId: "" }));
  const begin = (lab: typeof VersionedEncounterLabResult.Type | null) => {
    setEditing(lab);
    setForm({ ...manualLabForm(lab), reason: "", requestId: hub.newRequestId() });
  };
  const checkContext = () => {
    if (!assertEncounterCurrent) throw new Error("O contexto do atendimento não está disponível.");
    assertEncounterCurrent();
  };
  const save = useMutation({
    mutationFn: () => {
      checkContext();
      if (editing) {
        const changes = labFormChanges(form, editing);
        if (!changes || form.reason.trim().length < 3)
          throw new Error("Confira as alterações, a unidade e o motivo da correção.");
        if (!editing.sourceHead) throw new Error("Atualize o histórico antes de corrigir.");
        return hub.clinical.correctLabResult(patient.id, editing.id, {
          ...changes,
          expectedRevision: editing.revision,
          expectedSourceHead: editing.sourceHead,
          requestId: form.requestId,
          reason: form.reason,
        });
      }
      const value = readLabForm(form);
      if (!value)
        throw new Error("Confira o analito, o tipo de valor, a unidade e a data da coleta.");
      return hub.clinical.createLabResult(patient.id, {
        ...value,
        requestId: form.requestId,
        consultationId: encounter?.id ?? null,
      });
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
      {history.isSuccess && history.data.labs.length === 0 && (
        <Message muted>Nenhum resultado laboratorial registrado.</Message>
      )}
      {history.data?.labs.map((lab) => {
        const canCorrect =
          canWrite && editing === undefined && Boolean(lab.sourceHead) && !lab.pendingConflict;
        return (
          <Section
            key={lab.id}
            title={labAnalyteLabel(lab.analyte)}
            accessibilityLabel={
              canCorrect ? "Corrigir resultado de " + labAnalyteLabel(lab.analyte) : undefined
            }
            onPress={canCorrect ? () => begin(lab) : undefined}
          >
            <Message
              strong
            >{`${labValueLabel(lab.value, lab.unit)} · ${labCollectionDateLabel(lab.measuredAt)}`}</Message>
            {lab.pendingConflict && (
              <Message error>
                Versão comum anterior; há correções divergentes. Consulte as versões em Revisões.
              </Message>
            )}
            {lab.ocrSource?.referenceRange ? (
              <Message>{`Referência informada: ${lab.ocrSource.referenceRange}`}</Message>
            ) : null}
            {outsideReference(lab.value, lab.unit, lab.ocrSource?.referenceRange) === true ? (
              <Message strong>Fora da referência informada</Message>
            ) : null}
          </Section>
        );
      })}
      {canWrite && editing === undefined && (
        <>
          <Action label="Registrar resultado" onPress={() => begin(null)} />
          <FeedbackSlot success={success.notice} />
        </>
      )}
      {editing !== undefined && (
        <>
          <SelectField
            label="Exames frequentes"
            value={form.analyte}
            options={presetOptions}
            disabled={save.isPending}
            onChange={(analyte) => {
              const preset = manualLabPresets.find((p) => p.label === analyte);
              if (preset && (analyte !== form.analyte || preset.unit !== form.unit))
                setForm({ ...form, analyte, unit: preset.unit, value: "", noUnit: false });
            }}
          />
          <SelectField
            label="Tipo de valor"
            options={valueKinds}
            value={form.kind}
            disabled={save.isPending}
            onChange={(kind) => setForm({ ...form, kind, value: "" })}
          />
          {form.kind === "censored" && (
            <SelectField
              label="Comparador"
              options={censorOperators}
              value={form.operator}
              disabled={save.isPending}
              onChange={(operator) => setForm({ ...form, operator })}
            />
          )}
          <Field
            label="Analito"
            value={form.analyte}
            onChangeText={(analyte) =>
              setForm({ ...form, analyte, unit: "", value: "", noUnit: false })
            }
            editable={!save.isPending}
          />
          <Field
            label="Valor"
            keyboardType={form.kind === "qualitative" ? "default" : "decimal-pad"}
            value={form.value}
            onChangeText={(value) => setForm({ ...form, value })}
            editable={!save.isPending}
          />
          <Field
            label="Unidade"
            value={form.unit}
            onChangeText={(unit) => setForm({ ...form, unit, noUnit: false })}
            editable={!save.isPending}
          />
          {needsUnitChoice(form) && (
            <Action
              secondary
              disabled={save.isPending}
              label={
                form.noUnit
                  ? "Sem unidade confirmado (desmarcar)"
                  : "Confirmar sem unidade conforme o laudo"
              }
              onPress={() => setForm({ ...form, noUnit: !form.noUnit })}
            />
          )}
          <SelectField
            label="Precisão da coleta"
            options={dateKinds}
            value={form.dateKind}
            disabled={save.isPending}
            onChange={(kind) => setForm({ ...form, ...selectLabDateKind(form, kind) })}
          />
          <DateField
            label={form.dateKind === "date" ? "Data da coleta" : "Data e hora em São Paulo"}
            format={form.dateKind === "date" ? "date" : "datetime-t"}
            value={form.measuredAt}
            onChangeText={(measuredAt) => setForm({ ...form, measuredAt })}
            disabled={save.isPending}
            clearable={false}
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
            onPress={() => {
              const dirty =
                form.analyte.trim() || form.value.trim() || form.unit.trim() || form.reason.trim();
              if (!dirty) {
                setEditing(undefined);
                return;
              }
              showAlert(
                "Descartar o resultado em edição?",
                "Os dados informados ainda não foram salvos e serão perdidos.",
                [
                  { text: "Continuar editando", style: "cancel" },
                  { text: "Descartar", style: "destructive", onPress: () => setEditing(undefined) },
                ],
              );
            }}
          />
          <FeedbackSlot success={success.notice} error={save.error?.message} />
        </>
      )}
    </Section>
  );
}
