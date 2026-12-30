import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useState } from "react";
import { initialReviewOptions, reviewOptionsError } from "@pluma/client-runtime/document-review-ui";
import {
  emptyExamRequestPurpose,
  type ExamRequestDocumentContent,
} from "@pluma/contracts/clinical/document-purpose";
import type { DocumentTarget } from "@pluma/contracts/clinical/document-review";
import { documentTemplateSchema } from "@pluma/contracts/clinical/library";
import type { ExamRequest } from "@pluma/contracts/exam-request";
import { formatDateTime } from "@pluma/shared/patient-display";
import { Skeleton } from "../../skeleton";
import { Action, Field, Message, Section } from "../../ui";
import { DocumentReviewOptions } from "./document-review-ui";
import { examDraftFields } from "./draft-fields";
import { ExamTrackingPanel } from "./exam-tracking-panel";
import { usePrivateForm } from "./private-form";
import { DiagnosisDisclosureFields, MinimumNecessary } from "./purpose-fields";
import { usePurposeReview } from "./purpose-review";
import type { PatientPanelProps } from "./types";

export function ExamsPanel(props: PatientPanelProps) {
  const { hub, patient, encounter, canWrite, open } = props;
  const queries = useQueryClient();
  const key = ["chart", patient.id, "exams"];
  const list = useQuery({
    queryKey: key,
    queryFn: () => hub.documents.listExamRequests(patient.id),
  });
  const library = useQuery({
    queryKey: ["library", "exam-templates", hub.http.accessEpoch()],
    queryFn: () =>
      hub.request(
        "/api/library/templates",
        Schema.Struct({ templates: Schema.Array(documentTemplateSchema) }),
      ),
    enabled: canWrite,
  });
  const draft = usePrivateForm(props, "examRequest", examDraftFields);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const data = draft.value;
  const editing = data?.editingId
    ? list.data?.examRequests.find((r) => r.id === data.editingId)
    : null;
  const stale =
    !!data &&
    (data.editingId
      ? !editing ||
        editing.updatedAt !== data.editingUpdatedAt ||
        !data.editingSourceHead ||
        editing.sourceHead !== data.editingSourceHead
      : data.recordConsultationId !== (encounter?.id ?? null));
  const exams = data?.exams ?? "";
  const indication = data?.clinicalIndication ?? "";
  const notes = data?.notes ?? "";
  const outsideReason = data?.outsideEncounterReason ?? "";
  const change = (fields: Partial<typeof examDraftFields.Type>) => {
    draft.updateCurrent((current) => (current ? { ...current, ...fields } : null));
  };
  const [options, setOptions] = useState(initialReviewOptions);
  const purpose = data?.purpose ?? emptyExamRequestPurpose;
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const start = (record: ExamRequest | null, duplicate = false) => {
    if (duplicate && (!record?.sourceHead || record.patientId !== patient.id)) return;
    const edit = !duplicate ? record : null;
    draft.edit({
      requestId: hub.newRequestId(),
      ...(duplicate &&
        record?.sourceHead && {
          reuseSource: {
            kind: "examRequest" as const,
            sourceId: record.id,
            sourceHead: record.sourceHead,
          },
        }),
      recordConsultationId: edit ? edit.consultationId : (encounter?.id ?? null),
      exams: record?.requestedExams.join(", ") ?? "",
      clinicalIndication: edit?.clinicalIndication ?? "",
      notes: edit?.notes ?? "",
      outsideEncounterReason: edit?.outsideEncounterReason ?? "",
      editingId: edit?.id ?? null,
      editingUpdatedAt: edit?.updatedAt ?? null,
      editingSourceHead: edit?.sourceHead ?? null,
      purpose: emptyExamRequestPurpose,
    });
    setOptions(initialReviewOptions());
  };
  const target: DocumentTarget | null = data?.editingId
    ? data.editingUpdatedAt && data.editingSourceHead
      ? {
          operation: "amend",
          id: data.editingId,
          expectedUpdatedAt: data.editingUpdatedAt,
          expectedSourceHead: data.editingSourceHead,
        }
      : null
    : { operation: "create" };
  const content: ExamRequestDocumentContent | null = data
    ? {
        kind: "examRequest",
        purpose,
        requestedExams: exams
          .split(/[,\n]/u)
          .map((line) => line.trim())
          .filter(Boolean),
        clinicalIndication: indication,
        notes,
        outsideEncounterReason: editing
          ? editing.outsideEncounterReason
          : outsideReason.trim() || null,
      }
    : null;
  const verifyTarget = () => {
    if (stale) throw new Error("O documento mudou.");
    if (data?.editingId) {
      const latest = queries.getQueryState<NonNullable<typeof list.data>>(key);
      const record =
        latest?.status === "success" && !latest.isInvalidated
          ? latest.data?.examRequests.find((item) => item.id === data.editingId)
          : undefined;
      if (
        !record ||
        record.patientId !== patient.id ||
        record.updatedAt !== data.editingUpdatedAt ||
        record.sourceHead !== data.editingSourceHead
      )
        throw new Error("A revisão da solicitação mudou.");
    }
  };
  const review = usePurposeReview({
    props,
    draft,
    ...(data?.reuseSource && { reuseSource: data.reuseSource }),
    target,
    content,
    options,
    verifyTarget,
    onSaved: async () => {
      setOptions(initialReviewOptions());
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  const optionsError = reviewOptionsError(options, subject);
  const editable = draft.ready && !stale && !review.pending;
  const changeText = (patch: Partial<typeof examDraftFields.Type>) =>
    draft.updateCurrent((current) =>
      current
        ? {
            ...current,
            ...patch,
            purpose: {
              ...(current.purpose ?? emptyExamRequestPurpose),
              minimumNecessaryConfirmed: false,
            },
          }
        : null,
    );
  return (
    <>
      {!list.isPending && (
        <ExamTrackingPanel key={patient.id} {...props} orders={list.data?.examRequests ?? []} />
      )}
      <Section title="Solicitações de exames">
        {draft.notice}
        {stale && <Message error>O documento ou o contexto mudou. Revise a versão atual.</Message>}
        {list.isPending && <Skeleton format="list" rows={2} />}
        {list.error && <Message error>{list.error.message}</Message>}
        {list.isSuccess && list.data.examRequests.length === 0 && (
          <Message muted>Nenhuma solicitação de exames registrada.</Message>
        )}
        {list.data?.examRequests.map((item) => (
          <Section key={item.id}>
            <Message muted>Solicitação de {formatDateTime(item.createdAt)}</Message>
            <Message>{item.requestedExams.join(", ")}</Message>
            <Message>{item.clinicalIndication}</Message>
            <Action
              label="Abrir documento e opções de entrega da solicitação de exames"
              secondary
              onPress={() => open({ name: "print", kind: "examRequest", id: item.id })}
            />
            {canWrite && draft.ready && !data && item.sourceHead && (
              <Action
                label="Reutilizar exames desta solicitação"
                secondary
                onPress={() => start(item, true)}
              />
            )}
            {canWrite && draft.ready && !data && (
              <Action label="Editar com revisão" secondary onPress={() => start(item)} />
            )}
          </Section>
        ))}
        {canWrite && draft.ready && !data && (
          <>
            <Action label="Solicitar exames" onPress={() => start(null)} />
          </>
        )}
        {data && review.step}
        {data && !review.active && (
          <>
            {library.error && (
              <Message error>Não foi possível carregar os modelos de exames.</Message>
            )}
            {library.data?.templates.flatMap((t) => {
              const preset = t.workflow;
              return preset?.kind === "exam_request" && !t.purposeTemplate
                ? [
                    <Action
                      key={t.id}
                      secondary
                      disabled={!editable}
                      label={t.title + " · " + preset.examNames.join(", ")}
                      onPress={() =>
                        changeText({
                          exams: [
                            ...new Set([
                              ...exams
                                .split(",")
                                .map((n) => n.trim())
                                .filter(Boolean),
                              ...preset.examNames,
                            ]),
                          ].join(", "),
                        })
                      }
                    />,
                  ]
                : [];
            })}
            <Field
              label="Exames, separados por vírgula ou por linha"
              multiline
              value={exams}
              editable={editable}
              onChangeText={(value) => changeText({ exams: value.replace(/\n/gu, ", ") })}
            />
            <Field
              label="Indicação clínica"
              multiline
              value={indication}
              editable={editable}
              onChangeText={(clinicalIndication) => changeText({ clinicalIndication })}
            />
            <Field
              label="Observações"
              multiline
              value={notes}
              editable={editable}
              onChangeText={(value) => changeText({ notes: value })}
            />
            <DiagnosisDisclosureFields
              value={purpose.diagnosisDisclosure}
              disabled={!editable}
              onChange={(diagnosisDisclosure) =>
                change({
                  purpose: { ...purpose, diagnosisDisclosure, minimumNecessaryConfirmed: false },
                })
              }
            />
            <MinimumNecessary
              value={purpose.minimumNecessaryConfirmed}
              disabled={!editable}
              onChange={(minimumNecessaryConfirmed) =>
                change({ purpose: { ...purpose, minimumNecessaryConfirmed } })
              }
            />
            <DocumentReviewOptions
              hub={hub}
              options={options}
              subject={subject}
              onChange={setOptions}
              amendment={!!editing}
              disabled={!editable}
            />
            {!editing && !encounter && (
              <Field
                label="Motivo fora de atendimento"
                value={outsideReason}
                editable={editable}
                onChangeText={(outsideEncounterReason) => change({ outsideEncounterReason })}
              />
            )}
            {optionsError && <Message error>{optionsError}</Message>}
            {review.error && <Message error>{review.error}</Message>}
            <Action
              label={review.pending ? "Preparando revisão…" : "Revisar solicitação"}
              loading={review.pending}
              disabled={
                !editable ||
                !target ||
                !!optionsError ||
                !exams.trim() ||
                !indication.trim() ||
                (!editing && !encounter && outsideReason.trim().length < 5)
              }
              onPress={review.prepare}
            />
            <Action
              label={
                confirmDiscard
                  ? "Confirmar descarte do rascunho"
                  : "Descartar rascunho da solicitação"
              }
              secondary
              disabled={review.pending}
              onPress={() => {
                if (!confirmDiscard) {
                  setConfirmDiscard(true);
                  return;
                }
                setConfirmDiscard(false);
                void draft.clear().catch(() => undefined);
              }}
            />
          </>
        )}
      </Section>
    </>
  );
}
