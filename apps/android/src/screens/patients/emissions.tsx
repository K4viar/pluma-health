import { usePrivateForm } from "./private-form";
import { prescriptionDraftFields, examDraftFields, certificateDraftFields } from "./draft-fields";
import { prescriptionDispensationNotice } from "@pluma/contracts/prescription";
import {
  createMedicalCertificateInputSchema,
  type MedicalCertificate,
} from "@pluma/contracts/certificate";
import { createExamRequestInputSchema, type ExamRequest } from "@pluma/contracts/exam-request";
import {
  createPrescriptionInputSchema,
  type CreatePrescriptionInput,
  type Prescription,
  type PrescriptionMedication,
  type PrescriptionPreviewInput,
  type PrescriptionPreviewOutput,
} from "@pluma/contracts/prescription";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatUserError } from "@pluma/shared/errors";
import { formatDate } from "@pluma/shared/patient-display";
import { Schema } from "effect";
import { useState } from "react";
import { useClinicalAlert } from "../../clinical-alert";
import { Action, ActionRow, Field, Message, Section } from "../../ui";
import { keyedContent } from "../../list-content";
import { RxLibrary } from "./rx-library";
import type { PatientPanelProps } from "./types";

const medicationFields = [
  ["medicationName", "Medicamento"],
  ["dosage", "Dose"],
  ["route", "Via"],
  ["frequency", "Frequência"],
  ["duration", "Duração"],
  ["quantity", "Quantidade"],
  ["instructions", "Instruções"],
] as const;
const blankMedication: PrescriptionMedication = {
  medicationName: "",
  dosage: "",
  route: "",
  frequency: "",
  duration: "",
  quantity: "",
  instructions: "",
};
type MedicationDraft = PrescriptionMedication & { draftId: string };
type PrescriptionDraft = Omit<CreatePrescriptionInput, "medications"> & {
  medications: MedicationDraft[];
};

function medicationDraft(medication: PrescriptionMedication, draftId: string): MedicationDraft {
  return { ...medication, draftId };
}

function prescriptionInput(draft: PrescriptionDraft): CreatePrescriptionInput {
  const medications = draft.medications.map(({ draftId, ...medication }) => medication);
  return { ...draft, medications };
}
const certificateTypes = [
  ["attendance", "Comparecimento"],
  ["medical_leave", "Afastamento"],
  ["fitness", "Aptidão"],
  ["other", "Outro"],
] as const;

function reviewedIssue(
  alert: ReturnType<typeof useClinicalAlert>,
  item: string,
  content: string,
  issue: () => void,
  editing: boolean,
) {
  alert(editing ? `Revisar alteração de ${item}` : `Revisar ${item}`, content, [
    { text: "Voltar", style: "cancel" },
    { text: editing ? "Confirmar alteração" : "Confirmar emissão", onPress: issue },
  ]);
}

export function PrescriptionsPanel(props: PatientPanelProps) {
  const { hub, patient, encounter, canWrite, open } = props;
  const queries = useQueryClient();
  const key = ["chart", patient.id, "prescriptions"];
  const records = useQuery({
    queryKey: key,
    queryFn: () => hub.prescriptions.listPrescriptions(patient.id),
  });
  const safety = useQuery({
    queryKey: ["chart", patient.id, "safety"],
    enabled: canWrite,
    queryFn: () => hub.records.listPatientSafetyEntries(patient.id),
  });
  const draft = usePrivateForm(props, "prescription", prescriptionDraftFields);
  const data = draft.value;
  const form: PrescriptionDraft | null = data
    ? {
        ...data.form,
        medications: data.form.medications.map((row, i) =>
          medicationDraft(row, row.draftId ?? data.form.requestId + "/" + i),
        ),
        warningOverride: null,
      }
    : null;
  const editing = data?.editingId
    ? records.data?.prescriptions.find((r) => r.id === data.editingId)
    : undefined;
  const stale =
    !!data &&
    (data.form.patientId !== patient.id ||
      (data.editingId
        ? !editing || editing.updatedAt !== data.editingUpdatedAt
        : data.form.consultationId !== (encounter?.id ?? null)));
  const setForm = (next: PrescriptionDraft, target = editing) =>
    draft.edit({
      editingId: target?.id ?? null,
      editingUpdatedAt: target?.updatedAt ?? null,
      form: {
        requestId: next.requestId ?? hub.newRequestId(),
        patientId: patient.id,
        consultationId: next.consultationId ?? null,
        outsideEncounterReason: next.outsideEncounterReason ?? null,
        medications: next.medications,
        notes: next.notes,
      },
    });
  const [review, setReview] = useState<
    PrescriptionPreviewOutput & { input: CreatePrescriptionInput; source: string }
  >();
  const [reason, setReason] = useState("");
  const start = (previous?: Prescription, duplicate = false) => {
    setReview(undefined);
    setReason("");
    setForm(
      {
        requestId: hub.newRequestId(),
        patientId: patient.id,
        consultationId: !duplicate && previous ? previous.consultationId : (encounter?.id ?? null),
        outsideEncounterReason: !duplicate && previous ? previous.outsideEncounterReason : null,
        medications: (previous?.medications ?? [blankMedication]).map((medication) =>
          medicationDraft(medication, hub.newRequestId()),
        ),
        notes: previous?.notes ?? "",
        warningOverride: null,
      },
      duplicate ? undefined : previous,
    );
  };
  const preview = useMutation({
    mutationFn: async (candidate: PrescriptionDraft) => {
      draft.assertCurrent();
      const decoded = Schema.decodeUnknownResult(createPrescriptionInputSchema)(
        prescriptionInput(candidate),
      );
      if (decoded._tag === "Failure") {
        throw new Error(
          formatUserError(decoded.failure, "Confira os campos obrigatórios da receita."),
        );
      }
      const input = decoded.success;
      const reviewInput: PrescriptionPreviewInput = {
        patientId: input.patientId,
        consultationId: input.consultationId,
        outsideEncounterReason: input.outsideEncounterReason,
        medications: input.medications,
        notes: input.notes,
      };
      const result = editing
        ? await hub.prescriptions.previewPrescriptionAmendment(editing.id, {
            expectedUpdatedAt: editing.updatedAt,
            medications: input.medications,
            notes: input.notes,
          })
        : await hub.prescriptions.previewPrescription(reviewInput);
      draft.assertCurrent();
      return { input, source: draft.token, ...result };
    },
    onSuccess: setReview,
  });
  const issue = useMutation({
    mutationFn: async ({
      input,
      interactionWarnings: warnings,
      priorAcknowledgementReason,
      source,
    }: NonNullable<typeof review>) => {
      if (stale || source !== draft.token) throw new Error("Revise a versão atual do formulário.");
      const expectedDraftRevision = await draft.confirmed(source);
      draft.assertCurrent();
      const warningOverride =
        !priorAcknowledgementReason && warnings.length
          ? { acknowledged: true as const, reviewedWarnings: warnings, reason: reason.trim() }
          : null;
      if (editing)
        await hub.prescriptions.updatePrescription(editing.id, {
          medications: input.medications,
          notes: input.notes,
          warningOverride,
          expectedUpdatedAt: editing.updatedAt,
        });
      else
        await hub.prescriptions.createPrescription({
          ...input,
          warningOverride,
          expectedDraftRevision,
        });
      if (editing) await draft.clear();
      else draft.consumed();
    },
    onSuccess: async () => {
      setReview(undefined);
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  const refs = useQuery({
    queryKey: ["medication-reference", form?.medications.at(-1)?.medicationName],
    enabled:
      canWrite && !review && (form?.medications.at(-1)?.medicationName.trim().length ?? 0) >= 2,
    queryFn: () =>
      hub.records.searchMedicationReferences(form?.medications.at(-1)?.medicationName ?? ""),
  });
  const busy = !draft.ready || stale || preview.isPending || issue.isPending;
  return (
    <Section title="Receitas">
      {draft.notice}
      {stale && (
        <Message error>
          O documento ou o contexto mudou. Este rascunho não pode ser emitido.
        </Message>
      )}
      <Message muted>{prescriptionDispensationNotice}</Message>
      <RxLibrary hub={hub} patient={patient} encounter={encounter} canWrite={canWrite} />
      {records.isPending && <Message activity="load">Carregando receitas…</Message>}
      {records.error && <Message error>{records.error.message}</Message>}
      {records.data?.prescriptions.map((item) => (
        <Section key={item.id}>
          <Message>{item.medications.map((med) => med.medicationName).join(", ")}</Message>
          <Action
            label="Abrir documento e opções de entrega"
            secondary
            onPress={() => open({ name: "print", kind: "prescription", id: item.id })}
          />
          {canWrite && draft.ready && !form && (
            <Action label="Editar com revisão" secondary onPress={() => start(item)} />
          )}
        </Section>
      ))}
      {canWrite && draft.ready && !form && (
        <Action label="Nova receita" onPress={() => start()} disabled={!safety.isSuccess} />
      )}
      {canWrite && draft.ready && !form && records.data?.prescriptions[0] && (
        <Action
          label="Duplicar última receita"
          secondary
          onPress={() => start(records.data.prescriptions[0], true)}
        />
      )}
      {canWrite && safety.error && (
        <>
          <Message error>Não foi possível verificar a segurança clínica.</Message>
          <Action
            label="Recarregar segurança clínica"
            onPress={() => {
              void safety.refetch();
            }}
          />
        </>
      )}
      {form && (!review || review.source !== draft.token) && (
        <>
          {form.medications.map((medication, index) => (
            <Section key={medication.draftId} title={`Medicamento ${index + 1}`}>
              {medicationFields.map(([field, label]) => (
                <Field
                  key={field}
                  label={label}
                  value={medication[field]}
                  editable={!busy}
                  onChangeText={(value) =>
                    setForm({
                      ...form,
                      medications: form.medications.map((row, i) =>
                        i === index ? { ...row, [field]: value } : row,
                      ),
                    })
                  }
                />
              ))}
              {form.medications.length > 1 && (
                <Action
                  label="Remover medicamento"
                  secondary
                  disabled={busy}
                  onPress={() =>
                    setForm({
                      ...form,
                      medications: form.medications.filter((_, i) => i !== index),
                    })
                  }
                />
              )}
            </Section>
          ))}
          {refs.data?.items.map((reference) => (
            <Action
              key={reference.name}
              label={reference.name}
              secondary
              disabled={busy}
              onPress={() =>
                setForm({
                  ...form,
                  medications: form.medications.map((row, index) =>
                    index === form.medications.length - 1
                      ? { ...row, medicationName: reference.name }
                      : row,
                  ),
                })
              }
            />
          ))}
          <Action
            label="Adicionar medicamento"
            secondary
            disabled={busy}
            onPress={() =>
              setForm({
                ...form,
                medications: [
                  ...form.medications,
                  medicationDraft(blankMedication, hub.newRequestId()),
                ],
              })
            }
          />
          <Field
            label="Observações"
            multiline
            value={form.notes}
            editable={!busy}
            onChangeText={(notes) => setForm({ ...form, notes })}
          />
          {!form.consultationId && (
            <Field
              label="Motivo fora de atendimento"
              multiline
              value={form.outsideEncounterReason ?? ""}
              editable={!editing && !busy}
              onChangeText={(outsideEncounterReason) =>
                setForm({ ...form, outsideEncounterReason })
              }
            />
          )}
          <Action
            label="Revisar receita"
            disabled={
              busy ||
              !safety.isSuccess ||
              (!form.consultationId && (form.outsideEncounterReason?.trim().length ?? 0) < 5)
            }
            onPress={() => preview.mutate(form)}
          />
          <Action
            label="Cancelar"
            secondary
            disabled={preview.isPending || issue.isPending}
            onPress={() => {
              void draft.clear().catch(() => undefined);
            }}
          />
          {preview.error && <Message error>{preview.error.message}</Message>}
        </>
      )}
      {review && review.source === draft.token && (
        <Section title="Conferir receita">
          <Message>{patient.fullName}</Message>
          {keyedContent(review.input.medications).map(
            ({ key: medicationKey, value: medication }) => (
              <Message key={medicationKey}>
                {`${medication.medicationName} · ${medication.dosage} · ${medication.route} · ${medication.frequency} · ${medication.duration} · Quantidade ${medication.quantity}`}
              </Message>
            ),
          )}
          {review.alerts.map((alert) => (
            <Message error key={`${alert.code}:${alert.message}`}>
              {`${alert.severity === "blocking" ? "Emissão bloqueada. " : ""}${alert.message}${alert.reference ? ` · ${alert.reference}` : ""}`}
            </Message>
          ))}
          {review.priorAcknowledgementReason && (
            <Message>{`Decisão clínica já registrada: ${review.priorAcknowledgementReason}`}</Message>
          )}
          {!review.blocked &&
            !review.priorAcknowledgementReason &&
            review.interactionWarnings.length > 0 && (
              <Field
                label="Justificativa clínica após revisar os alertas"
                multiline
                value={reason}
                editable={!busy}
                onChangeText={setReason}
              />
            )}
          {issue.error && <Message error>{issue.error.message}</Message>}
          {!review.blocked ? (
            <Action
              label={editing ? "Confirmar alteração" : "Confirmar emissão"}
              disabled={
                busy ||
                !safety.isSuccess ||
                (!review.priorAcknowledgementReason &&
                  review.interactionWarnings.length > 0 &&
                  reason.trim().length < 5)
              }
              onPress={() => issue.mutate(review)}
            />
          ) : null}
          <Action
            label="Voltar e corrigir"
            secondary
            disabled={busy}
            onPress={() => {
              setReview(undefined);
              setReason("");
            }}
          />
        </Section>
      )}
    </Section>
  );
}

export function ExamsPanel(props: PatientPanelProps) {
  const { hub, patient, encounter, canWrite, open } = props;
  const alert = useClinicalAlert();
  const queries = useQueryClient();
  const key = ["chart", patient.id, "exams"];
  const list = useQuery({
    queryKey: key,
    queryFn: () => hub.documents.listExamRequests(patient.id),
  });
  const draft = usePrivateForm(props, "examRequest", examDraftFields);
  const data = draft.value;
  const editing = data?.editingId
    ? list.data?.examRequests.find((r) => r.id === data.editingId)
    : null;
  const stale =
    !!data &&
    (data.editingId
      ? !editing || editing.updatedAt !== data.editingUpdatedAt
      : data.recordConsultationId !== (encounter?.id ?? null));
  const requestId = data?.requestId;
  const exams = data?.exams ?? "";
  const indication = data?.clinicalIndication ?? "";
  const notes = data?.notes ?? "";
  const outsideReason = data?.outsideEncounterReason ?? "";
  const change = (fields: Partial<typeof examDraftFields.Type>) => {
    if (data) draft.edit({ ...data, ...fields });
  };
  const [error, setError] = useState("");
  const start = (record: ExamRequest | null, duplicate = false) => {
    const edit = !duplicate ? record : null;
    draft.edit({
      requestId: hub.newRequestId(),
      recordConsultationId: edit ? edit.consultationId : (encounter?.id ?? null),
      exams: record?.requestedExams.join(", ") ?? "",
      clinicalIndication: record?.clinicalIndication ?? "",
      notes: record?.notes ?? "",
      outsideEncounterReason: edit?.outsideEncounterReason ?? "",
      editingId: edit?.id ?? null,
      editingUpdatedAt: edit?.updatedAt ?? null,
    });
    setError("");
  };
  const issue = useMutation({
    mutationFn: async ({
      input,
      source,
    }: {
      input: typeof createExamRequestInputSchema.Type;
      source: string;
    }) => {
      if (stale) throw new Error("O documento mudou.");
      const expectedDraftRevision = await draft.confirmed(source);
      draft.assertCurrent();
      await (editing
        ? hub.documents.updateExamRequest(editing.id, {
            expectedUpdatedAt: editing.updatedAt,
            requestedExams: input.requestedExams,
            clinicalIndication: input.clinicalIndication,
            notes: input.notes,
          })
        : hub.documents.createExamRequest({ ...input, expectedDraftRevision }));
      if (editing) await draft.clear();
      else draft.consumed();
    },
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <>
      <Section title="Solicitações de exames">
        {draft.notice}
        {stale && <Message error>O documento ou o contexto mudou. Revise a versão atual.</Message>}
        {list.error && <Message error>{list.error.message}</Message>}
        {list.data?.examRequests.map((item) => (
          <Section key={item.id}>
            <Message>{item.requestedExams.join(", ")}</Message>
            <Message>{item.clinicalIndication}</Message>
            <Action
              label="Abrir documento e opções de entrega"
              secondary
              onPress={() => open({ name: "print", kind: "examRequest", id: item.id })}
            />
            {canWrite && draft.ready && !data && (
              <Action label="Editar com revisão" secondary onPress={() => start(item)} />
            )}
          </Section>
        ))}
        {canWrite && draft.ready && !data && (
          <>
            <Action label="Solicitar exames" onPress={() => start(null)} />
            {list.data?.examRequests[0] && (
              <Action
                label="Duplicar última solicitação"
                secondary
                onPress={() => start(list.data.examRequests[0] ?? null, true)}
              />
            )}
          </>
        )}
        {data && (
          <>
            <Field
              label="Exames, separados por vírgula ou por linha"
              multiline
              value={exams}
              editable={draft.ready && !stale && !issue.isPending}
              onChangeText={(value) => change({ exams: value.replace(/\n/gu, ", ") })}
            />
            <Field
              label="Indicação clínica"
              multiline
              value={indication}
              editable={draft.ready && !stale && !issue.isPending}
              onChangeText={(clinicalIndication) => change({ clinicalIndication })}
            />
            <Field
              label="Observações"
              multiline
              value={notes}
              editable={draft.ready && !stale && !issue.isPending}
              onChangeText={(value) => change({ notes: value })}
            />
            {!editing && !encounter && (
              <Field
                label="Motivo fora de atendimento"
                value={outsideReason}
                editable={draft.ready && !stale && !issue.isPending}
                onChangeText={(outsideEncounterReason) => change({ outsideEncounterReason })}
              />
            )}
            {error && <Message error>{error}</Message>}
            {issue.error && formatUserError(issue.error) !== error && (
              <Message error>{formatUserError(issue.error)}</Message>
            )}
            <Action
              label="Revisar solicitação"
              disabled={
                !draft.ready || stale || issue.isPending || !exams.trim() || !indication.trim()
              }
              onPress={() => {
                const result = Schema.decodeUnknownResult(createExamRequestInputSchema)({
                  requestId,
                  patientId: patient.id,
                  consultationId: data?.recordConsultationId ?? null,
                  outsideEncounterReason:
                    editing?.outsideEncounterReason ?? (outsideReason.trim() || null),
                  requestedExams: exams
                    .split(/[,\n]/u)
                    .map((line) => line.trim())
                    .filter(Boolean),
                  clinicalIndication: indication.trim(),
                  notes,
                });
                if (
                  result._tag === "Failure" ||
                  (!editing && !encounter && outsideReason.trim().length < 5)
                ) {
                  setError("Confira os exames, a indicação e o motivo fora de atendimento.");
                  return;
                }
                setError("");
                reviewedIssue(
                  alert,
                  "solicitação",
                  `${patient.fullName}\n${result.success.requestedExams.join("\n")}\n${indication}`,
                  () => issue.mutate({ input: result.success, source: draft.token }),
                  Boolean(editing),
                );
              }}
            />
            <Action
              label="Cancelar"
              secondary
              disabled={issue.isPending}
              onPress={() => {
                void draft.clear().catch(() => undefined);
              }}
            />
          </>
        )}
      </Section>
    </>
  );
}

export function CertificatesPanel(props: PatientPanelProps) {
  const { hub, patient, encounter, canWrite, open } = props;
  const alert = useClinicalAlert();
  const queries = useQueryClient();
  const key = ["chart", patient.id, "certificates"];
  const list = useQuery({
    queryKey: key,
    queryFn: () => hub.documents.listCertificates(patient.id),
  });
  const draft = usePrivateForm(props, "medicalCertificate", certificateDraftFields);
  const data = draft.value;
  const editing = data?.editingId
    ? list.data?.medicalCertificates.find((r) => r.id === data.editingId)
    : null;
  const stale =
    !!data &&
    (data.form.patientId !== patient.id ||
      (data.editingId
        ? !editing || editing.updatedAt !== data.editingUpdatedAt
        : data.form.consultationId !== (encounter?.id ?? null)));
  const requestId = data?.form.requestId;
  const type = data?.form.certificateType ?? "attendance";
  const text = data?.form.body ?? "";
  const date = data?.form.startDate ?? "";
  const days = data?.form.daysText ?? data?.form.durationDays?.toString() ?? "";
  const reason = data?.form.outsideEncounterReason ?? "";
  const change = (fields: Partial<typeof certificateDraftFields.Type.form>) => {
    if (data) draft.edit({ ...data, form: { ...data.form, ...fields } });
  };
  const [error, setError] = useState("");
  const start = (item: MedicalCertificate | null) => {
    draft.edit({
      editingId: item?.id ?? null,
      editingUpdatedAt: item?.updatedAt ?? null,
      form: {
        requestId: hub.newRequestId(),
        patientId: patient.id,
        consultationId: item ? item.consultationId : (encounter?.id ?? null),
        outsideEncounterReason: item?.outsideEncounterReason ?? null,
        certificateType: item?.certificateType ?? "attendance",
        body: item?.body ?? "",
        startDate: item?.startDate ?? null,
        durationDays: item?.durationDays ?? null,
      },
    });
    setError("");
  };
  const issue = useMutation({
    mutationFn: async ({
      input,
      source,
    }: {
      input: typeof createMedicalCertificateInputSchema.Type;
      source: string;
    }) => {
      if (stale) throw new Error("O documento mudou.");
      const expectedDraftRevision = await draft.confirmed(source);
      draft.assertCurrent();
      await (editing
        ? hub.documents.updateCertificate(editing.id, {
            expectedUpdatedAt: editing.updatedAt,
            certificateType: input.certificateType,
            body: input.body,
            startDate: input.startDate,
            durationDays: input.durationDays,
          })
        : hub.documents.createCertificate({ ...input, expectedDraftRevision }));
      if (editing) await draft.clear();
      else draft.consumed();
    },
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <Section title="Atestados">
      {draft.notice}
      {stale && <Message error>O documento ou o contexto mudou. Revise a versão atual.</Message>}
      {list.error && <Message error>{list.error.message}</Message>}
      {list.data?.medicalCertificates.map((item) => (
        <Section key={item.id}>
          <Message>{item.body}</Message>
          <Action
            label="Abrir documento e opções de entrega"
            secondary
            onPress={() => open({ name: "print", kind: "certificate", id: item.id })}
          />
          {canWrite && draft.ready && !data && (
            <Action label="Editar com revisão" secondary onPress={() => start(item)} />
          )}
        </Section>
      ))}
      {canWrite && draft.ready && !data && (
        <Action label="Novo atestado" onPress={() => start(null)} />
      )}
      {data && (
        <>
          <ActionRow>
            {certificateTypes.map(([value, label]) => (
              <Action
                key={value}
                size="sm"
                label={label}
                secondary={value !== type}
                disabled={!draft.ready || stale || issue.isPending}
                onPress={() => change({ certificateType: value })}
              />
            ))}
          </ActionRow>
          <Field
            label="Texto do atestado"
            multiline
            value={text}
            editable={draft.ready && !stale && !issue.isPending}
            onChangeText={(body) => change({ body })}
          />
          {type === "medical_leave" && (
            <>
              <Field
                label="Início (AAAA-MM-DD)"
                value={date}
                editable={draft.ready && !stale && !issue.isPending}
                onChangeText={(startDate) => change({ startDate })}
              />
              <Field
                label="Dias de afastamento"
                keyboardType="number-pad"
                value={days}
                editable={draft.ready && !stale && !issue.isPending}
                onChangeText={(value) =>
                  change({
                    daysText: value,
                    durationDays:
                      /^\d+$/u.test(value) && Number.isSafeInteger(Number(value))
                        ? Number(value)
                        : null,
                  })
                }
              />
            </>
          )}
          {!encounter && !editing && (
            <Field
              label="Motivo fora de atendimento"
              value={reason}
              editable={draft.ready && !stale && !issue.isPending}
              onChangeText={(outsideEncounterReason) => change({ outsideEncounterReason })}
            />
          )}
          {error && <Message error>{error}</Message>}
          {issue.error && formatUserError(issue.error) !== error && (
            <Message error>{formatUserError(issue.error)}</Message>
          )}
          <Action
            label="Revisar atestado"
            disabled={!draft.ready || stale || issue.isPending || !text.trim()}
            onPress={() => {
              const result = Schema.decodeUnknownResult(createMedicalCertificateInputSchema)({
                requestId,
                patientId: patient.id,
                consultationId: data?.form.consultationId ?? null,
                outsideEncounterReason: editing?.outsideEncounterReason ?? (reason.trim() || null),
                certificateType: type,
                body: text,
                startDate: type === "medical_leave" ? date : null,
                durationDays: type === "medical_leave" ? Number(days) : null,
              });
              if (
                result._tag === "Failure" ||
                (!editing && !encounter && reason.trim().length < 5)
              ) {
                setError("Confira o texto, as datas e o motivo fora de atendimento.");
                return;
              }
              setError("");
              reviewedIssue(
                alert,
                "atestado",
                `${patient.fullName}\n${text}${type === "medical_leave" ? `\n${formatDate(date)} · ${days} dias` : ""}`,
                () => issue.mutate({ input: result.success, source: draft.token }),
                Boolean(editing),
              );
            }}
          />
          <Action
            label="Cancelar"
            secondary
            disabled={issue.isPending}
            onPress={() => {
              void draft.clear().catch(() => undefined);
            }}
          />
        </>
      )}
    </Section>
  );
}
