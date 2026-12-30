import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import {
  initialReviewOptions,
  reviewOptionsError,
  updateCertificatePurposeField,
} from "@pluma/client-runtime/document-review-ui";
import type { MedicalCertificate } from "@pluma/contracts/certificate";
import {
  certificatePurposeIncomplete,
  emptyCertificatePurpose,
  renewCertificatePurpose,
  type CertificateDocumentContent,
  type CertificatePurpose,
} from "@pluma/contracts/clinical/document-purpose";
import type { DocumentTarget } from "@pluma/contracts/clinical/document-review";
import { Skeleton } from "../../skeleton";
import { Action, Field, Message, Section } from "../../ui";
import { Choices } from "../controls";
import { DocumentReviewOptions } from "./document-review-ui";
import { certificateDraftFields } from "./draft-fields";
import { usePrivateForm } from "./private-form";
import { CertificatePurposeFields } from "./purpose-fields";
import { usePurposeReview } from "./purpose-review";
import type { PatientPanelProps } from "./types";

const certificateTypes = [
  ["attendance", "Comparecimento"],
  ["medical_leave", "Afastamento"],
  ["accompaniment", "Acompanhamento"],
  ["health_statement", "Atestado de saúde"],
] as const;

export function CertificatesPanel(props: PatientPanelProps) {
  const { hub, patient, encounter, canWrite, open } = props;
  const queries = useQueryClient();
  const key = ["chart", patient.id, "certificates"];
  const list = useQuery({
    queryKey: key,
    queryFn: () => hub.documents.listCertificates(patient.id),
  });
  const draft = usePrivateForm(props, "medicalCertificate", certificateDraftFields);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const data = draft.value;
  const editing = data?.editingId
    ? list.data?.medicalCertificates.find((r) => r.id === data.editingId)
    : null;
  const stale =
    !!data &&
    (data.form.patientId !== patient.id ||
      (data.editingId
        ? !editing ||
          editing.updatedAt !== data.editingUpdatedAt ||
          !data.editingSourceHead ||
          editing.sourceHead !== data.editingSourceHead
        : data.form.consultationId !== (encounter?.id ?? null)));
  const purpose: CertificatePurpose = data?.form.purpose ?? { kind: "internal_legacy" };
  const text = data?.form.body ?? "";
  const days =
    data?.form.daysText ??
    (purpose.kind === "medical_leave" || purpose.kind === "accompaniment"
      ? purpose.durationDays?.toString()
      : undefined) ??
    "";
  const reason = data?.form.outsideEncounterReason ?? "";
  const change = (fields: Partial<typeof certificateDraftFields.Type.form>) =>
    draft.updateCurrent((current) =>
      current ? { ...current, form: { ...current.form, ...fields } } : null,
    );
  const [options, setOptions] = useState(initialReviewOptions);
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const start = (item: MedicalCertificate | null) => {
    draft.edit({
      editingId: item?.id ?? null,
      editingUpdatedAt: item?.updatedAt ?? null,
      editingSourceHead: item?.sourceHead ?? null,
      form: {
        requestId: hub.newRequestId(),
        patientId: patient.id,
        consultationId: item ? item.consultationId : (encounter?.id ?? null),
        outsideEncounterReason: item?.outsideEncounterReason ?? null,
        certificateType: item?.certificateType ?? "attendance",
        purpose: item
          ? item.purpose
            ? renewCertificatePurpose(item.purpose)
            : { kind: "internal_legacy" }
          : emptyCertificatePurpose("attendance"),
        body: item?.body ?? "",
        startDate: item?.startDate ?? null,
        durationDays: item?.durationDays ?? null,
      },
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
  const content: CertificateDocumentContent | null = data
    ? {
        kind: "medicalCertificate",
        purpose,
        certificateType: data.form.certificateType,
        body: purpose.kind === "internal_legacy" ? text : "",
        startDate: null,
        durationDays: null,
        outsideEncounterReason: editing ? editing.outsideEncounterReason : reason.trim() || null,
      }
    : null;
  const verifyTarget = () => {
    if (stale) throw new Error("O documento mudou.");
    if (data?.editingId) {
      const latest = queries.getQueryState<NonNullable<typeof list.data>>(key);
      const record =
        latest?.status === "success" && !latest.isInvalidated
          ? latest.data?.medicalCertificates.find((item) => item.id === data.editingId)
          : undefined;
      if (
        !record ||
        record.patientId !== patient.id ||
        record.updatedAt !== data.editingUpdatedAt ||
        record.sourceHead !== data.editingSourceHead
      )
        throw new Error("A revisão do atestado mudou.");
    }
  };
  const review = usePurposeReview({
    props,
    draft,
    target,
    content,
    options,
    needsCompanion: purpose.kind === "accompaniment",
    verifyTarget,
    onSaved: async () => {
      setOptions(initialReviewOptions());
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  const optionsError = reviewOptionsError(options, subject, purpose.kind === "accompaniment");
  const editable = draft.ready && !stale && !review.pending;
  const onDays = (value: string) =>
    draft.updateCurrent((current) => {
      const prior = current?.form.purpose;
      if (!current || !prior || (prior.kind !== "medical_leave" && prior.kind !== "accompaniment"))
        return null;
      const parsed = Number(value);
      const durationDays =
        /^\d+$/u.test(value) && Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 3650
          ? parsed
          : null;
      return {
        ...current,
        form: {
          ...current.form,
          daysText: value,
          purpose: updateCertificatePurposeField(prior, {
            kind: "durationDays",
            value: durationDays,
          }),
        },
      };
    });
  return (
    <Section title="Atestados">
      {draft.notice}
      {stale && <Message error>O documento ou o contexto mudou. Revise a versão atual.</Message>}
      {list.isPending && <Skeleton format="list" rows={2} />}
      {list.error && <Message error>{list.error.message}</Message>}
      {list.isSuccess && list.data.medicalCertificates.length === 0 && (
        <Message muted>Nenhum atestado registrado.</Message>
      )}
      {list.data?.medicalCertificates.map((item) => (
        <Fragment key={item.id}>
          <Message>{item.body}</Message>
          <Action
            label="Abrir documento e opções de entrega do atestado"
            secondary
            onPress={() => open({ name: "print", kind: "certificate", id: item.id })}
          />
          {canWrite && draft.ready && !data && (
            <Action label="Editar com revisão" secondary onPress={() => start(item)} />
          )}
        </Fragment>
      ))}
      {canWrite && draft.ready && !data && (
        <Action label="Novo atestado" onPress={() => start(null)} />
      )}
      {data && review.step}
      {data && !review.active && (
        <>
          {purpose.kind !== "internal_legacy" && (
            <Choices
              label="Tipo de atestado"
              variant="segmented"
              disabled={!editable || !!editing}
              values={certificateTypes}
              value={purpose.kind}
              change={(value) => {
                change({
                  certificateType: value,
                  purpose: emptyCertificatePurpose(value),
                  body: "",
                  startDate: null,
                  durationDays: null,
                  daysText: "",
                });
                setOptions(initialReviewOptions());
              }}
            />
          )}
          <CertificatePurposeFields
            purpose={purpose}
            onChange={(value) => change({ purpose: value })}
            daysText={days}
            onDays={onDays}
            disabled={!editable}
          />
          {purpose.kind === "internal_legacy" && (
            <Field
              label="Texto do registro interno"
              multiline
              value={text}
              editable={editable}
              onChangeText={(body) => change({ body })}
            />
          )}
          <DocumentReviewOptions
            hub={hub}
            options={options}
            subject={subject}
            onChange={setOptions}
            needsCompanion={purpose.kind === "accompaniment"}
            amendment={!!editing}
            disabled={!editable}
          />
          {!encounter && !editing && (
            <Field
              label="Motivo fora de atendimento"
              value={reason}
              editable={editable}
              onChangeText={(outsideEncounterReason) => change({ outsideEncounterReason })}
            />
          )}
          {optionsError && <Message error>{optionsError}</Message>}
          {review.error && <Message error>{review.error}</Message>}
          <Action
            label={review.pending ? "Preparando revisão…" : "Revisar atestado"}
            loading={review.pending}
            disabled={
              !editable ||
              !target ||
              !!optionsError ||
              (!editing && !encounter && reason.trim().length < 5) ||
              certificatePurposeIncomplete(purpose) ||
              (purpose.kind === "internal_legacy" && !text.trim())
            }
            onPress={review.prepare}
          />
          <Action
            label={
              confirmDiscard ? "Confirmar descarte do rascunho" : "Descartar rascunho do atestado"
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
  );
}
