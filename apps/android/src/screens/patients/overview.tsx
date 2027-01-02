import { LongitudinalSelection } from "./longitudinal-selection";
import { SafetyCourse } from "./safety-course";
import {
  reviewPresentation,
  createReviewCommands,
  rebaseSafetyDraft,
} from "@pluma/client-runtime/safety-review";
import {
  summaryFields,
  editSummaryField,
  rebaseSummary,
  summaryConflicts,
  type SummaryDraft,
} from "@pluma/client-runtime/summary-draft";
import { usePrivateForm } from "./private-form";
import { vitalDraftFields } from "./draft-fields";
import { buildVitalChartGroups } from "@pluma/client-runtime/clinical-trends";
import type { Consultation } from "@pluma/contracts/consultation";
import {
  createVitalSignsInputSchema,
  hasVitalRevision,
  type ClinicalSummary,
} from "@pluma/contracts/clinical-summary";
import type { PatientSafetyEntry, SafetyReviewState } from "@pluma/contracts/patient-safety";
import { ClinicalTrends } from "./clinical-trends";
import { VitalCorrection } from "./vital-correction";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { Fragment, useState } from "react";
import { Action, Field, Message, Section, SelectField } from "../../ui";
import { FeedbackSlot, useSuccessNotice } from "../../feedback";
import { Skeleton } from "../../skeleton";
import { ReturnRequestsSection } from "./return-requests";
import type { PatientPanelProps } from "./types";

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
  const [change, setChange] = useState<SummaryDraft | null>(null);
  const draft = change ? { ...change.base, ...change.fields } : summary;
  const stale = change !== null && change.base.updatedAt !== summary.updatedAt;
  const setField = (field: (typeof summaryFields)[number][0], value: string) =>
    setChange((old) => editSummaryField(old, summary, field, value));
  const success = useSuccessNotice();
  const [editing, setEditing] = useState(false);
  const [search, setSearch] = useState("");
  const results = useQuery({
    queryKey: ["cid-reference", search],
    enabled: canWrite && search.trim().length >= 2,
    queryFn: () => hub.records.searchCidReferences(search.trim()),
  });
  const save = useMutation({
    mutationFn: (pending: SummaryDraft) =>
      hub.records.updateClinicalSummary(patient.id, {
        expectedUpdatedAt: pending.base.updatedAt,
        ...pending.fields,
      }),
    onSuccess: async () => {
      success.show("Resumo salvo");
      await queries.invalidateQueries({ queryKey: ["chart", patient.id] });
      setChange(null);
      setEditing(false);
    },
    onError: () => queries.invalidateQueries({ queryKey: ["chart", patient.id, "summary"] }),
  });
  if (!editing && !change) {
    const filled = summaryFields.filter(([key]) => summary[key].trim());
    return (
      <Section title="Resumo clínico">
        {filled.length ? (
          filled.map(([key, label]) => <Message key={key}>{`${label}: ${summary[key]}`}</Message>)
        ) : (
          <Message muted>Nenhum resumo clínico registrado.</Message>
        )}
        {canWrite && <Action label="Editar resumo" secondary onPress={() => setEditing(true)} />}
      </Section>
    );
  }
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
          onChangeText={(value) => setField(key, value)}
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
                setField(
                  "activeProblems",
                  [draft.activeProblems, item.code + " – " + item.description]
                    .filter(Boolean)
                    .join("\n"),
                );
                setSearch("");
              }}
            />
          ))}
          <Action
            label={save.isPending ? "Salvando resumo…" : "Salvar resumo"}
            loading={save.isPending}
            disabled={save.isPending || !change || stale}
            onPress={() => {
              if (change) save.mutate(change);
            }}
          />
          {stale && change && (
            <>
              <Message error>
                O resumo foi alterado em outra sessão. Sua edição foi mantida.
              </Message>
              {summaryConflicts(change, summary).map((line) => (
                <Message key={line}>{line}</Message>
              ))}
              <Action
                label="Comparar e manter minhas alterações"
                secondary
                onPress={() => {
                  setChange(rebaseSummary(change, summary));
                  save.reset();
                }}
              />
              <Action
                label="Descartar edição e carregar resumo atual"
                secondary
                onPress={() => {
                  setChange(null);
                  save.reset();
                }}
              />
            </>
          )}
          {!change && !save.isPending && <Message muted>Sem alterações para salvar.</Message>}
          {!change && !save.isPending && (
            <Action label="Recolher edição" secondary onPress={() => setEditing(false)} />
          )}
          <FeedbackSlot success={success.notice} error={save.error?.message} />
        </>
      )}
    </Section>
  );
}

function VitalsPanel(props: PatientPanelProps & { consultations?: readonly Consultation[] }) {
  const { hub, patient, encounter, canWrite, consultations } = props;
  const queries = useQueryClient();
  const key = ["chart", patient.id, "vitals"];
  const records = useQuery({
    queryKey: key,
    queryFn: () => hub.records.listVitalSigns(patient.id),
  });
  const success = useSuccessNotice();
  const [recording, setRecording] = useState(false);
  const [visible, setVisible] = useState(5);
  const draft = usePrivateForm(props, "vitals", vitalDraftFields);
  const data = draft.value;
  const fields = data?.form ?? { ...emptyVitals, bloodPressure: "", notes: "" };
  const pressure = fields.bloodPressure;
  const notes = fields.notes;
  const change = (values: Partial<typeof fields>) =>
    draft.edit({
      requestId: data?.requestId ?? hub.newRequestId(),
      form: { ...fields, ...values },
    });
  const save = useMutation({
    mutationFn: async () => {
      const expectedDraftRevision = await draft.confirmed();
      draft.assertCurrent();
      const requestId = data?.requestId;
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
      await hub.records.createVitalSigns({ ...result.success, expectedDraftRevision });
      draft.consumed();
    },
    onSuccess: async () => {
      success.show("Sinais vitais salvos");
      await queries.invalidateQueries({ queryKey: ["chart", patient.id] });
    },
  });
  const trendGroups = records.data
    ? buildVitalChartGroups(records.data.vitalSigns, { birthDate: patient.dateOfBirth })
    : [];
  return (
    <Section title="Sinais vitais">
      {draft.notice}
      {records.isPending && <Skeleton format="list" rows={2} />}
      {records.error && <Message error>{records.error.message}</Message>}
      {records.isSuccess && records.data.vitalSigns.length === 0 && (
        <Message muted>Nenhuma aferição registrada.</Message>
      )}
      <ClinicalTrends
        title="Evolução dos sinais vitais"
        groups={trendGroups}
        {...(consultations ? { consultations } : {})}
      />
      {records.data?.vitalSigns.slice(0, visible).map((item) => (
        <Fragment key={item.id}>
          <Message muted>{new Date(item.takenAt).toLocaleString("pt-BR")}</Message>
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
          {item.revision !== undefined && item.revision > 1 && (
            <Message>{"Retificada · versão " + item.revision}</Message>
          )}
          {canWrite &&
            (hasVitalRevision(item) ? (
              <VitalCorrection hub={hub} measurement={item} />
            ) : (
              <Message>Atualize o servidor para retificar esta aferição.</Message>
            ))}
        </Fragment>
      ))}
      {(records.data?.vitalSigns.length ?? 0) > visible && (
        <Action secondary label="Mostrar mais aferições" onPress={() => setVisible(visible + 5)} />
      )}
      {canWrite && !recording && (
        <Action
          label={
            pressure.trim() || notes.trim() || vitalFields.some(([name]) => fields[name].trim())
              ? "Continuar aferição em rascunho"
              : "Registrar aferição"
          }
          secondary
          onPress={() => setRecording(true)}
        />
      )}
      {canWrite && recording && (
        <>
          <Field
            label="Pressão arterial"
            value={pressure}
            onChangeText={(bloodPressure) => change({ bloodPressure })}
            editable={draft.ready && !save.isPending}
          />
          {vitalFields.map(([field, label]) => (
            <Field
              key={field}
              label={label}
              keyboardType="decimal-pad"
              value={fields[field]}
              editable={draft.ready && !save.isPending}
              onChangeText={(value) => change({ [field]: value })}
            />
          ))}
          <Field
            label="Observações"
            value={notes}
            multiline
            onChangeText={(value) => change({ notes: value })}
            editable={draft.ready && !save.isPending}
          />
          <Action
            label={save.isPending ? "Salvando sinais vitais…" : "Salvar sinais vitais"}
            loading={save.isPending}
            disabled={
              !draft.ready ||
              save.isPending ||
              (!pressure.trim() && !vitalFields.some(([name]) => fields[name].trim()))
            }
            onPress={() => save.mutate()}
          />
          {!pressure.trim() &&
            !vitalFields.some(([name]) => fields[name].trim()) &&
            !save.isPending && <Message muted>Preencha ao menos um sinal para salvar.</Message>}
          <Action
            label="Recolher formulário (rascunho mantido)"
            secondary
            disabled={save.isPending}
            onPress={() => setRecording(false)}
          />
          <FeedbackSlot success={success.notice} error={save.error?.message} />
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
  const latestEdit = rows.data?.entries.find((entry) => entry.id === editing?.id);
  const staleEdit =
    editing && latestEdit && editing.updatedAt !== latestEdit.updatedAt ? latestEdit : null;
  const [reviewCommand] = useState(() => createReviewCommands(() => hub.newRequestId()));
  const reviewMutation = useMutation({
    mutationFn: (review: SafetyReviewState) =>
      hub.records.reviewPatientSafety(patient.id, reviewCommand(review)),
    onSettled: () => queries.invalidateQueries({ queryKey: ["chart", patient.id] }),
  });
  const success = useSuccessNotice();
  const [statusTarget, setStatusTarget] = useState<PatientSafetyEntry>();
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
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
            expectedUpdatedAt: editing.updatedAt,
            requestId,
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
    onError: () => queries.invalidateQueries({ queryKey: key }),
    onSuccess: async () => {
      success.show("Segurança clínica salva");
      setEditing(undefined);
      await queries.invalidateQueries({ queryKey: key });
      onSaved?.();
    },
  });
  const status = useMutation({
    mutationFn: (entry: PatientSafetyEntry) =>
      hub.records.updatePatientSafetyEntry(entry.id, {
        expectedUpdatedAt: entry.updatedAt,
        requestId,
        status: entry.status === "active" ? "resolved" : "active",
        statusChangeReason: reason.trim(),
      }),
    onError: () => queries.invalidateQueries({ queryKey: key }),
    onSuccess: async () => {
      success.show("Alteração de segurança salva");
      setStatusTarget(undefined);
      setReason("");
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <Section title="Segurança clínica">
      {rows.isPending && <Skeleton format="list" rows={2} />}
      <FeedbackSlot success={success.notice} />
      {rows.error && <Message error>{rows.error.message}</Message>}
      {rows.data?.reviews.map((review) => {
        const display = reviewPresentation(review);
        return (
          <Fragment key={review.category}>
            <Message>{display.category + ": " + display.status}</Message>
            <Message>Relato no resumo: {review.narrative || "Não informado."}</Message>
            <Message>
              Itens ativos:{" "}
              {rows.data.entries
                .filter((entry) => entry.category === review.category && entry.status === "active")
                .map((entry) => entry.label)
                .join("; ") || "Nenhum registrado."}
            </Message>
            {review.conflicted && (
              <Message error>
                Há versões divergentes. Resolva o conflito antes de conciliar.
              </Message>
            )}
            {canWrite &&
              !review.conflicted &&
              review.state !== "none_known" &&
              review.state !== "active_list" && (
                <Action
                  label={
                    reviewMutation.isPending &&
                    reviewMutation.variables.category === review.category
                      ? "Registrando…"
                      : display.action
                  }
                  loading={
                    reviewMutation.isPending &&
                    reviewMutation.variables.category === review.category
                  }
                  secondary
                  disabled={reviewMutation.isPending || editing !== undefined || !!statusTarget}
                  onPress={() => reviewMutation.mutate(review)}
                />
              )}
          </Fragment>
        );
      })}
      {reviewMutation.error && <Message error>{reviewMutation.error.message}</Message>}
      {rows.data?.entries.map((entry) => (
        <Section
          key={entry.id}
          title={`${categoryLabels[entry.category]} · ${entry.label}`}
          accessibilityLabel={
            canWrite && editing === undefined && !statusTarget && editingCourseId !== entry.id
              ? "Editar " + entry.label
              : undefined
          }
          onPress={
            canWrite && editing === undefined && !statusTarget && editingCourseId !== entry.id
              ? () => begin(entry)
              : undefined
          }
        >
          <Message>
            {entry.status === "active"
              ? "Ativo"
              : entry.status === "resolved"
                ? "Resolvido"
                : "Inativo"}
          </Message>
          {entry.details && <Message>{entry.details}</Message>}
          {(entry.category === "problem" || entry.category === "medication") && (
            <SafetyCourse
              entry={entry}
              canWrite={canWrite}
              hub={hub}
              onSaved={() => queries.invalidateQueries({ queryKey: key })}
              onEditingChange={(open) =>
                setEditingCourseId((current) =>
                  open ? entry.id : current === entry.id ? null : current,
                )
              }
            />
          )}
          {canWrite && editing === undefined && !statusTarget && (
            <>
              <Action
                label={entry.status === "active" ? "Resolver" : "Reativar"}
                secondary
                onPress={() => {
                  setRequestId(hub.newRequestId());
                  setStatusTarget(entry);
                }}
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
          {editing && staleEdit && (
            <>
              <Message error>
                Outra sessão alterou este item. Versão salva: {categoryLabels[staleEdit.category]} ·{" "}
                {staleEdit.label} · {staleEdit.details || "Sem detalhes."} ·{" "}
                {{ active: "ativo", resolved: "resolvido", inactive: "inativo" }[staleEdit.status]}
              </Message>
              <Action
                secondary
                label="Comparar e manter minhas alterações"
                onPress={() => {
                  const next = rebaseSafetyDraft(editing, { category, label, details }, staleEdit);
                  setCategory(next.category);
                  setLabel(next.label);
                  setDetails(next.details);
                  setEditing(staleEdit);
                  setRequestId(hub.newRequestId());
                  save.reset();
                }}
              />
            </>
          )}
          <Action
            label={save.isPending ? "Salvando alteração…" : "Salvar alteração"}
            loading={save.isPending}
            disabled={save.isPending || !!staleEdit || !label.trim()}
            onPress={() => save.mutate()}
          />
          <Action
            label="Cancelar"
            secondary
            disabled={save.isPending}
            onPress={() => setEditing(undefined)}
          />
          {!label.trim() && !save.isPending && (
            <Message muted>Informe a descrição para salvar.</Message>
          )}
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
            label={status.isPending ? "Salvando alteração…" : "Confirmar alteração"}
            loading={status.isPending}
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
          {reason.trim().length < 5 && !status.isPending && (
            <Message muted>Informe o motivo (ao menos 5 caracteres) para confirmar.</Message>
          )}
          {status.error && <Message error>{status.error.message}</Message>}
        </>
      )}
    </Section>
  );
}

export function OverviewPanel(
  props: PatientPanelProps & { consultations?: readonly Consultation[]; onOpenExams?: () => void },
) {
  const { hub, patient } = props;
  const summary = useQuery({
    queryKey: ["chart", patient.id, "summary"],
    queryFn: () => hub.records.getClinicalSummary(patient.id),
  });
  return (
    <>
      {summary.isPending && <Skeleton format="detail" />}
      {summary.error && <Message error>{summary.error.message}</Message>}
      {summary.data && (
        <SummaryEditor key={patient.id} props={props} summary={summary.data.clinicalSummary} />
      )}
      {props.canWrite && <LongitudinalSelection key={patient.id} {...props} />}
      <VitalsPanel {...props} />
      <SafetyPanel {...props} />
      <Section title="Resultados laboratoriais">
        <Message muted>Histórico, evolução e registro ficam em Exames.</Message>
        {props.onOpenExams && (
          <Action label="Ir para exames" secondary onPress={props.onOpenExams} />
        )}
      </Section>
      <ReturnRequestsSection
        hub={hub}
        canWrite={props.canWrite}
        patientId={patient.id}
        patientName={patient.fullName}
        consultationId={props.encounter?.id ?? null}
      />
    </>
  );
}
