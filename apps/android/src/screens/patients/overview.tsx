import { buildVitalChartGroups } from "@pluma/client-runtime/clinical-trends";
import type { Consultation } from "@pluma/contracts/consultation";
import {
  createVitalSignsInputSchema,
  type ClinicalSummary,
} from "@pluma/contracts/clinical-summary";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import { ClinicalTrends } from "./clinical-trends";
import { LabsPanel } from "./labs-panel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useState } from "react";
import { Action, Field, Message, Section, SelectField } from "../../ui";
import type { PatientPanelProps } from "./types";

export const summaryFields = [
  ["activeProblems", "Problemas ativos"],
  ["allergies", "História de alergias"],
  ["currentMedications", "Medicações em uso"],
  ["relevantHistory", "Histórico relevante"],
  ["importantNotes", "Observações importantes"],
] as const;
export const categoryLabels = {
  problem: "Problema",
  allergy: "Alergia",
  medication: "Medicamento",
  alert: "Alerta",
};
const categories = ["problem", "allergy", "medication", "alert"] as const;
const vitalFields = [
  ["heartRateBpm", "Frequência cardíaca (bpm)"],
  ["respiratoryRateBpm", "Frequência respiratória (irpm)"],
  ["weightKg", "Peso (kg)"],
  ["heightCm", "Altura (cm)"],
  ["temperatureC", "Temperatura (°C)"],
  ["oxygenSaturationPercent", "Saturação de oxigênio (%)"],
] as const;
const emptyVitals = {
  heartRateBpm: "",
  respiratoryRateBpm: "",
  weightKg: "",
  heightCm: "",
  temperatureC: "",
  oxygenSaturationPercent: "",
};

function SummaryEditor({ props, summary }: { props: PatientPanelProps; summary: ClinicalSummary }) {
  const { hub, patient, canWrite } = props;
  const queries = useQueryClient();
  const [draft, setDraft] = useState(summary);
  const [search, setSearch] = useState("");
  const results = useQuery({
    queryKey: ["cid-reference", search],
    enabled: canWrite && search.trim().length >= 2,
    queryFn: () => hub.records.searchCidReferences(search.trim()),
  });
  const save = useMutation({
    mutationFn: () =>
      hub.records.updateClinicalSummary(patient.id, {
        expectedUpdatedAt: summary.updatedAt,
        activeProblems: draft.activeProblems,
        allergies: draft.allergies,
        currentMedications: draft.currentMedications,
        relevantHistory: draft.relevantHistory,
        importantNotes: draft.importantNotes,
      }),
    onSuccess: () => queries.invalidateQueries({ queryKey: ["chart", patient.id, "summary"] }),
  });
  return (
    <Section title="Resumo clínico">
      {summaryFields.map(([key, label]) => (
        <Field
          key={key}
          label={label}
          multiline
          maxLength={4000}
          value={draft[key]}
          editable={canWrite && !save.isPending}
          onChangeText={(value) => setDraft({ ...draft, [key]: value })}
        />
      ))}
      {canWrite && (
        <>
          <Field label="Buscar CID de referência" value={search} onChangeText={setSearch} />
          {results.data?.items.map((item) => (
            <Action
              key={item.code}
              label={`${item.code} – ${item.description}`}
              secondary
              onPress={() => {
                setDraft({
                  ...draft,
                  activeProblems: [draft.activeProblems, `${item.code} – ${item.description}`]
                    .filter(Boolean)
                    .join("\n"),
                });
                setSearch("");
              }}
            />
          ))}
          <Action
            label="Salvar resumo"
            disabled={save.isPending || summaryFields.every(([key]) => summary[key] === draft[key])}
            onPress={() => save.mutate()}
          />
          {save.error && <Message error>{save.error.message}</Message>}
        </>
      )}
    </Section>
  );
}

function VitalsPanel({
  hub,
  patient,
  encounter,
  canWrite,
  consultations,
}: PatientPanelProps & { consultations?: readonly Consultation[] }) {
  const queries = useQueryClient();
  const key = ["chart", patient.id, "vitals"];
  const records = useQuery({
    queryKey: key,
    queryFn: () => hub.records.listVitalSigns(patient.id),
  });
  const [fields, setFields] = useState(emptyVitals);
  const [pressure, setPressure] = useState("");
  const [notes, setNotes] = useState("");
  const [requestId, setRequestId] = useState(hub.newRequestId);
  const save = useMutation({
    mutationFn: () => {
      const result = Schema.decodeUnknownResult(createVitalSignsInputSchema)({
        requestId,
        patientId: patient.id,
        consultationId: encounter?.id ?? null,
        bloodPressure: pressure.trim(),
        notes,
        ...Object.fromEntries(
          vitalFields.map(([field]) => [
            field,
            fields[field].trim() ? Number(fields[field].replace(",", ".")) : null,
          ]),
        ),
      });
      if (result._tag === "Failure")
        throw new Error("Revise os valores e as respectivas unidades.");
      return hub.records.createVitalSigns(result.success);
    },
    onSuccess: async () => {
      setFields(emptyVitals);
      setPressure("");
      setNotes("");
      setRequestId(hub.newRequestId());
      await queries.invalidateQueries({ queryKey: ["chart", patient.id] });
    },
  });
  const trendGroups = records.data
    ? buildVitalChartGroups(records.data.vitalSigns, { birthDate: patient.dateOfBirth })
    : [];
  return (
    <Section title="Sinais vitais">
      {records.error && <Message error>{records.error.message}</Message>}
      <ClinicalTrends
        title="Evolução dos sinais vitais"
        groups={trendGroups}
        {...(consultations ? { consultations } : {})}
      />
      {records.data?.vitalSigns.slice(0, 5).map((item) => (
        <Section key={item.id} title={new Date(item.takenAt).toLocaleString("pt-BR")}>
          {item.bloodPressure && <Message>{`Pressão arterial: ${item.bloodPressure}`}</Message>}
          {vitalFields.map(
            ([field, name]) =>
              item[field] !== null &&
              item[field] !== undefined && (
                <Message key={field}>{`${name}: ${item[field]}`}</Message>
              ),
          )}
          {item.bmi !== null && <Message>{`IMC: ${item.bmi}`}</Message>}
          {item.notes && <Message>{item.notes}</Message>}
        </Section>
      ))}
      {canWrite && (
        <>
          <Field
            label="Pressão arterial"
            value={pressure}
            onChangeText={setPressure}
            editable={!save.isPending}
          />
          {vitalFields.map(([field, label]) => (
            <Field
              key={field}
              label={label}
              keyboardType="decimal-pad"
              value={fields[field]}
              editable={!save.isPending}
              onChangeText={(value) => setFields({ ...fields, [field]: value })}
            />
          ))}
          <Field
            label="Observações"
            value={notes}
            multiline
            onChangeText={setNotes}
            editable={!save.isPending}
          />
          <Action
            label="Salvar sinais"
            disabled={
              save.isPending ||
              (!pressure.trim() && !Object.values(fields).some((value) => value.trim()))
            }
            onPress={() => save.mutate()}
          />
          {save.error && <Message error>{save.error.message}</Message>}
        </>
      )}
    </Section>
  );
}

export function SafetyPanel({
  hub,
  patient,
  canWrite,
  startCreating = false,
  onSaved,
}: PatientPanelProps & { startCreating?: boolean; onSaved?: () => void }) {
  const queries = useQueryClient();
  const key = ["chart", patient.id, "safety"];
  const rows = useQuery({
    queryKey: key,
    queryFn: () => hub.records.listPatientSafetyEntries(patient.id),
  });
  const [editing, setEditing] = useState<PatientSafetyEntry | null | undefined>(
    startCreating ? null : undefined,
  );
  const [statusTarget, setStatusTarget] = useState<PatientSafetyEntry>();
  const [category, setCategory] = useState<PatientSafetyEntry["category"]>("allergy");
  const [label, setLabel] = useState("");
  const [details, setDetails] = useState("");
  const [reason, setReason] = useState("");
  const [requestId, setRequestId] = useState(() => (startCreating ? hub.newRequestId() : ""));
  const begin = (entry: PatientSafetyEntry | null) => {
    setRequestId(hub.newRequestId());
    setEditing(entry);
    setCategory(entry?.category ?? "allergy");
    setLabel(entry?.label ?? "");
    setDetails(entry?.details ?? "");
  };
  const save = useMutation({
    mutationFn: () =>
      editing
        ? hub.records.updatePatientSafetyEntry(editing.id, {
            category,
            label: label.trim(),
            details,
          })
        : hub.records.createPatientSafetyEntry({
            requestId,
            patientId: patient.id,
            category,
            label: label.trim(),
            details,
            status: "active",
          }),
    onSuccess: async () => {
      setEditing(undefined);
      await queries.invalidateQueries({ queryKey: key });
      onSaved?.();
    },
  });
  const status = useMutation({
    mutationFn: (entry: PatientSafetyEntry) =>
      hub.records.updatePatientSafetyEntry(entry.id, {
        status: entry.status === "active" ? "resolved" : "active",
        statusChangeReason: reason.trim(),
      }),
    onSuccess: async () => {
      setStatusTarget(undefined);
      setReason("");
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <Section title="Segurança clínica">
      {rows.isPending && <Message activity="load">Carregando alertas…</Message>}
      {rows.error && <Message error>{rows.error.message}</Message>}
      {rows.data?.entries.map((entry) => (
        <Section key={entry.id} title={`${categoryLabels[entry.category]} · ${entry.label}`}>
          <Message>
            {entry.status === "active"
              ? "Ativo"
              : entry.status === "resolved"
                ? "Resolvido"
                : "Inativo"}
          </Message>
          {entry.details && <Message>{entry.details}</Message>}
          {canWrite && editing === undefined && !statusTarget && (
            <>
              <Action label="Editar" secondary onPress={() => begin(entry)} />
              <Action
                label={entry.status === "active" ? "Resolver" : "Reativar"}
                secondary
                onPress={() => setStatusTarget(entry)}
              />
            </>
          )}
        </Section>
      ))}
      {canWrite && rows.isSuccess && editing === undefined && !statusTarget && (
        <Action label="Adicionar à segurança" onPress={() => begin(null)} />
      )}
      {editing !== undefined && (
        <>
          <SelectField
            label="Tipo de segurança"
            options={categories.map((value) => [value, categoryLabels[value]] as const)}
            value={category}
            disabled={save.isPending}
            onChange={setCategory}
          />
          <Field
            label="Descrição"
            value={label}
            maxLength={200}
            onChangeText={setLabel}
            editable={!save.isPending}
          />
          <Field
            label="Detalhes"
            value={details}
            multiline
            maxLength={2000}
            onChangeText={setDetails}
            editable={!save.isPending}
          />
          <Action
            label="Salvar alteração"
            disabled={save.isPending || !label.trim()}
            onPress={() => save.mutate()}
          />
          <Action
            label="Cancelar"
            secondary
            disabled={save.isPending}
            onPress={() => setEditing(undefined)}
          />
          {save.error && <Message error>{save.error.message}</Message>}
        </>
      )}
      {statusTarget && (
        <>
          <Field
            label="Motivo da alteração"
            value={reason}
            onChangeText={setReason}
            editable={!status.isPending}
          />
          <Action
            label="Confirmar alteração"
            disabled={status.isPending || reason.trim().length < 5}
            onPress={() => status.mutate(statusTarget)}
          />
          <Action
            label="Cancelar"
            secondary
            disabled={status.isPending}
            onPress={() => {
              setStatusTarget(undefined);
              setReason("");
            }}
          />
          {status.error && <Message error>{status.error.message}</Message>}
        </>
      )}
    </Section>
  );
}

export function OverviewPanel(
  props: PatientPanelProps & { consultations?: readonly Consultation[] },
) {
  const { hub, patient } = props;
  const summary = useQuery({
    queryKey: ["chart", patient.id, "summary"],
    queryFn: () => hub.records.getClinicalSummary(patient.id),
  });
  return (
    <>
      {summary.isPending && <Message activity="load">Carregando resumo clínico…</Message>}
      {summary.error && <Message error>{summary.error.message}</Message>}
      {summary.data && (
        <SummaryEditor
          key={summary.data.clinicalSummary.updatedAt}
          props={props}
          summary={summary.data.clinicalSummary}
        />
      )}
      <VitalsPanel {...props} />
      <SafetyPanel {...props} />
      <LabsPanel {...props} />
    </>
  );
}
