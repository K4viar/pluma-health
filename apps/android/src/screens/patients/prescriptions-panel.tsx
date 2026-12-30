import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useLayoutEffect, useRef, useState } from "react";
import {
  assertConfirmedRxReview,
  assertPreparedRxReview,
  exactRxConfirmCommand,
  initialReviewOptions,
  reviewIdentityCheck,
  reviewLayoutRequest,
  reviewOptionsError,
} from "@pluma/client-runtime/document-review-ui";
import {
  applyMedicationReference,
  canApplyObservedMedicationEdit,
  editMedicationRows,
  emptyMedication,
  invalidateMedicationSelection,
  legacyMedicationDraftLineage,
  prescriptionMedications,
  referenceTicket,
  restoreMedicationRows,
  sameReferenceTicket,
  selectMedication,
  withMedicationId,
  type DraftMedication,
  type MedicationSelection,
  type ReferenceTicket,
} from "@pluma/client-runtime/rx-editor";
import type {
  ConfirmDocumentReview,
  DocumentReuseSource,
  DocumentReviewResult,
  DocumentTarget,
} from "@pluma/contracts/clinical/document-review";
import {
  createPrescriptionInputSchema,
  prescriptionDispensationNotice,
  type CreatePrescriptionInput,
  type Prescription,
} from "@pluma/contracts/prescription";
import type { CatalogSelection } from "@pluma/contracts/rx/prescription-safety";
import { formatUserError } from "@pluma/shared/errors";
import { stableJsonStringify } from "@pluma/shared/json";
import { formatDateTime } from "@pluma/shared/patient-display";
import { FeedbackSlot, useSuccessNotice } from "../../feedback";
import { Skeleton } from "../../skeleton";
import { Action, Field, Message, Section } from "../../ui";
import { DocumentReviewOptions, EmissionReviewStep } from "./document-review-ui";
import { prescriptionDraftFields } from "./draft-fields";
import { usePrivateForm } from "./private-form";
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
type PrescriptionDraft = Omit<CreatePrescriptionInput, "medications"> & {
  medications: DraftMedication[];
};

function prescriptionInput(draft: PrescriptionDraft): CreatePrescriptionInput {
  return { ...draft, medications: prescriptionMedications(draft.medications) };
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
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const data = draft.value;
  const rows = data ? restoreMedicationRows(data.form.medications, data.form.requestId) : null;
  const form: PrescriptionDraft | null =
    data && rows
      ? {
          ...data.form,
          medications: rows,
          warningOverride: null,
        }
      : null;
  const [selection, setSelection] = useState<MedicationSelection>({ rowId: null, generation: 0 });
  const selectionRef = useRef(selection);
  const focusMedication = (id: string | null) => {
    const next = selectMedication(selectionRef.current, id);
    selectionRef.current = next;
    setSelection(next);
  };
  const resetSelection = () => {
    const next = invalidateMedicationSelection({ ...selectionRef.current, rowId: null });
    selectionRef.current = next;
    setSelection(next);
  };
  const invalidateSearch = () => {
    const next = invalidateMedicationSelection(selectionRef.current);
    selectionRef.current = next;
    setSelection(next);
  };
  const editing = data?.editingId
    ? records.data?.prescriptions.find((r) => r.id === data.editingId)
    : undefined;
  const stale =
    !!data &&
    (data.form.patientId !== patient.id ||
      (data.editingId
        ? !editing || editing.updatedAt !== data.editingUpdatedAt
        : data.form.consultationId !== (encounter?.id ?? null)));
  const [rowEditNotice, setRowEditNotice] = useState<string | null>(null);
  const change = (transform: (current: PrescriptionDraft) => PrescriptionDraft) => {
    try {
      draft.updateCurrent((current) => {
        if (!current || !data || !canApplyObservedMedicationEdit(data, current)) {
          setRowEditNotice("O rascunho mudou. Confira as linhas atuais e repita a edição.");
          return current;
        }
        const medications = restoreMedicationRows(current.form.medications, current.form.requestId);
        if (!medications)
          throw new Error("Formato de medicamentos não reconhecido; rascunho preservado.");
        const next = transform({ ...current.form, medications, warningOverride: null });
        setRowEditNotice(null);
        return {
          ...current,
          form: {
            ...current.form,
            medications: next.medications,
            notes: next.notes,
            outsideEncounterReason: next.outsideEncounterReason ?? null,
          },
        };
      });
    } catch (cause) {
      setRowEditNotice(formatUserError(cause, "Confira as linhas atuais e repita a edição."));
    }
  };
  const setForm = (
    next: PrescriptionDraft,
    target?: Prescription,
    reuseSource?: DocumentReuseSource,
  ) =>
    draft.edit({
      ...(reuseSource && { reuseSource }),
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
  const [review, setReview] = useState<{
    result: DocumentReviewResult;
    source: string;
    intent: string;
    requestId: string;
    warnings: string[];
    amendmentReason: string;
  }>();
  const [options, setOptions] = useState(initialReviewOptions);
  const confirmation = useRef<ConfirmDocumentReview | null>(null);
  const [reason, setReason] = useState("");
  const [ack, setAck] = useState(false);
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const optionsError = reviewOptionsError(options, subject);
  const intent = stableJsonStringify([draft.token, options, subject.sourceHead]);
  const liveIntent = useRef(intent);
  useLayoutEffect(() => {
    liveIntent.current = intent;
  }, [intent, liveIntent]);
  const assertIntent = (reviewed: string) => {
    if (liveIntent.current !== reviewed)
      throw new Error("O formulário ou a modalidade mudou. Revise novamente.");
  };
  const currentReview = review?.intent === intent ? review : undefined;
  const targetForReview = (): DocumentTarget => {
    draft.assertCurrent();
    const target = draft.current();
    if (!target) throw new Error("O rascunho não está disponível.");
    if (!target.editingId) return { operation: "create" };
    const observed =
      queries.getQueryState<Awaited<ReturnType<typeof hub.prescriptions.listPrescriptions>>>(key);
    const doc =
      observed?.status === "success" && !observed.isInvalidated
        ? observed.data?.prescriptions.find(
            (r) => r.id === target.editingId && r.patientId === patient.id,
          )
        : undefined;
    if (!doc?.sourceHead || doc.updatedAt !== target.editingUpdatedAt)
      throw new Error("A revisão do documento mudou. Recarregue o histórico.");
    return {
      operation: "amend",
      id: doc.id,
      expectedUpdatedAt: doc.updatedAt,
      expectedSourceHead: doc.sourceHead,
    };
  };
  const start = (previous?: Prescription, duplicate = false) => {
    if (duplicate && (!previous?.sourceHead || previous.patientId !== patient.id)) return;
    setReview(undefined);
    setReason("");
    resetSelection();
    setOptions(initialReviewOptions());
    setForm(
      {
        requestId: hub.newRequestId(),
        patientId: patient.id,
        consultationId: !duplicate && previous ? previous.consultationId : (encounter?.id ?? null),
        outsideEncounterReason: !duplicate && previous ? previous.outsideEncounterReason : null,
        medications: (previous?.medications ?? [emptyMedication]).map((medication) =>
          withMedicationId(medication, hub.newRequestId()),
        ),
        notes: !duplicate ? (previous?.notes ?? "") : "",
        warningOverride: null,
      },
      duplicate ? undefined : previous,
      duplicate && previous?.sourceHead
        ? { kind: "prescription", sourceId: previous.id, sourceHead: previous.sourceHead }
        : undefined,
    );
  };
  const success = useSuccessNotice();
  const preview = useMutation({
    mutationFn: async ({
      candidate,
      source,
      requestedIntent,
    }: {
      candidate: PrescriptionDraft;
      source: string;
      requestedIntent: string;
    }) => {
      assertIntent(requestedIntent);
      const target = targetForReview();
      const decoded = Schema.decodeUnknownResult(createPrescriptionInputSchema)(
        prescriptionInput(candidate),
      );
      if (decoded._tag === "Failure")
        throw new Error(
          formatUserError(decoded.failure, "Confira os campos obrigatórios da receita."),
        );
      const input = decoded.success;
      const scope = await draft.scopeForReview(source);
      assertIntent(requestedIntent);
      const identityCheck = reviewIdentityCheck(options, subject);
      const result = await hub.documents.prepareDocumentReview({
        ...(data?.reuseSource && { reuseSource: data.reuseSource }),
        target,
        editorScope: scope,
        mode: options.mode,
        content: {
          kind: "prescription",
          purpose: { kind: "prescription" },
          medications: input.medications,
          notes: input.notes,
          outsideEncounterReason: input.outsideEncounterReason,
        },
        ...(identityCheck && { identityCheck }),
        ...reviewLayoutRequest(options),
      });
      if (
        stableJsonStringify(result.snapshot.reuseSource ?? null) !==
        stableJsonStringify(data?.reuseSource ?? null)
      )
        throw new Error("A origem da receita mudou.");
      assertPreparedRxReview(result, {
        subject,
        identityCheck,
        editorScope: scope,
        target,
        mode: options.mode,
        layout: options.layout,
      });
      assertIntent(requestedIntent);
      draft.assertPreparedReview(source, scope);
      if (stableJsonStringify(targetForReview()) !== stableJsonStringify(target))
        throw new Error("A revisão do documento mudou.");
      return {
        result,
        source,
        intent: requestedIntent,
        requestId: hub.newRequestId(),
        warnings: [
          ...new Set(
            result.issues.filter((item) => item.severity === "warning").map((item) => item.message),
          ),
        ],
        amendmentReason: options.amendmentReason.trim(),
      };
    },
    onSuccess: (result) => {
      if (liveIntent.current === result.intent) {
        setReview(result);
        setReason("");
        setAck(false);
      }
    },
  });
  const issue = useMutation({
    mutationFn: async (reviewed: NonNullable<typeof review>) => {
      assertIntent(reviewed.intent);
      draft.assertPreparedReview(reviewed.source, reviewed.result.snapshot.editorScope);
      if (reviewed.result.status !== "reviewable") throw new Error("Emissão bloqueada.");
      if (reviewed.warnings.length && (!ack || reason.trim().length < 5))
        throw new Error("Confirme os alertas e a decisão clínica.");
      if (
        stableJsonStringify(targetForReview()) !==
        stableJsonStringify(reviewed.result.snapshot.target)
      )
        throw new Error("A revisão mudou.");
      const command = exactRxConfirmCommand(
        confirmation.current,
        reviewed.result,
        reviewed.requestId,
        true,
        reason,
        reviewed.amendmentReason,
      );
      confirmation.current = command;
      const result = await hub.documents.confirmDocumentReview(command);
      assertConfirmedRxReview(result, reviewed.result);
      draft.consumed(reviewed.source);
    },
    onSuccess: async () => {
      success.show(editing ? "Alteração da receita salva" : "Receita emitida");
      setReview(undefined);
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  const scope = JSON.stringify([
    hub.http.accessEpoch(),
    patient.id,
    encounter?.id ?? null,
    form?.requestId,
    legacyMedicationDraftLineage(data),
  ]);
  const ticket = referenceTicket(scope, selection, form?.medications ?? []);
  const refs = useQuery({
    queryKey: ["medication-reference", ticket],
    enabled: canWrite && !currentReview && ticket !== null,
    queryFn: async ({ signal }) => {
      if (!ticket) throw new Error("Selecione um medicamento.");
      return { ticket, result: await hub.records.searchMedicationReferences(ticket.term, signal) };
    },
    gcTime: 15_000,
  });
  const applyReference = (
    reference: { name: string } & CatalogSelection,
    reviewed: ReferenceTicket,
  ) => {
    const currentSelection = selectionRef.current;
    if (
      !sameReferenceTicket(reviewed, ticket) ||
      currentSelection.rowId !== reviewed.rowId ||
      currentSelection.generation !== reviewed.generation
    )
      return;
    invalidateSearch();
    change((current) => ({
      ...current,
      medications: applyMedicationReference(
        current.medications,
        scope,
        currentSelection,
        reviewed,
        reference,
      ),
    }));
  };
  const busy = !draft.ready || stale || preview.isPending || issue.isPending;
  return (
    <Section title="Receitas">
      {draft.notice}
      {rowEditNotice && <Message error>{rowEditNotice}</Message>}
      {stale && (
        <Message error>
          O documento ou o contexto mudou. Este rascunho não pode ser emitido.
        </Message>
      )}
      <Message muted>{prescriptionDispensationNotice}</Message>
      <RxLibrary hub={hub} patient={patient} encounter={encounter} canWrite={canWrite} />
      <FeedbackSlot success={success.notice} />
      {records.isPending && <Skeleton format="list" rows={2} />}
      {records.error && <Message error>{records.error.message}</Message>}
      {records.isSuccess && records.data.prescriptions.length === 0 && (
        <Message muted>Nenhuma receita registrada.</Message>
      )}
      {records.data?.prescriptions.map((item) => (
        <Section key={item.id}>
          <Message muted>Receita de {formatDateTime(item.createdAt)}</Message>
          <Message>{item.medications.map((med) => med.medicationName).join(", ")}</Message>
          <Action
            label="Abrir documento e opções de entrega da receita"
            secondary
            onPress={() => open({ name: "print", kind: "prescription", id: item.id })}
          />
          {canWrite && draft.ready && !form && item.sourceHead && (
            <Action
              label="Renovar a partir desta receita"
              secondary
              onPress={() => start(item, true)}
            />
          )}
          {canWrite && draft.ready && !form && (
            <Action label="Editar com revisão" secondary onPress={() => start(item)} />
          )}
        </Section>
      ))}
      {canWrite && draft.ready && !form && (
        <Action label="Nova receita" onPress={() => start()} disabled={!safety.isSuccess} />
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
      {form && !currentReview && (
        <>
          {form.medications.map((medication, index) => (
            <Section key={medication.draftId} title={`Medicamento ${index + 1}`}>
              {medicationFields.map(([field, label]) => (
                <Field
                  key={field}
                  label={label}
                  value={medication[field]}
                  editable={!busy}
                  onFocus={() => focusMedication(medication.draftId)}
                  onChangeText={(value) => {
                    if (field === "medicationName") invalidateSearch();
                    change((current) => ({
                      ...current,
                      medications: editMedicationRows(current.medications, {
                        kind: "patch",
                        id: medication.draftId,
                        patch: { [field]: value },
                      }),
                    }));
                  }}
                />
              ))}
              {form.medications.length > 1 && (
                <Action
                  label="Remover medicamento"
                  secondary
                  disabled={busy}
                  onPress={() => {
                    if (selectionRef.current.rowId === medication.draftId) resetSelection();
                    change((current) => ({
                      ...current,
                      medications: editMedicationRows(current.medications, {
                        kind: "remove",
                        id: medication.draftId,
                      }),
                    }));
                  }}
                />
              )}
              {medication.catalogSelection && (
                <>
                  <Message muted>
                    Apresentação selecionada no catálogo. Revise a via e os demais campos.
                  </Message>
                  <Action
                    label="Usar nome manual sem apresentação"
                    secondary
                    disabled={busy}
                    onPress={() =>
                      change((current) => ({
                        ...current,
                        medications: editMedicationRows(current.medications, {
                          kind: "clear-catalog",
                          id: medication.draftId,
                        }),
                      }))
                    }
                  />
                </>
              )}
              {ticket?.rowId === medication.draftId &&
                refs.data &&
                sameReferenceTicket(ticket, refs.data.ticket) &&
                refs.data.result.items.map((reference) => (
                  <Action
                    key={reference.name}
                    label={reference.name}
                    secondary
                    disabled={busy}
                    onPress={() => applyReference(reference, refs.data.ticket)}
                  />
                ))}
            </Section>
          ))}
          <Action
            label="Adicionar medicamento"
            secondary
            disabled={busy}
            onPress={() => {
              const row = withMedicationId(emptyMedication, hub.newRequestId());
              change((current) => ({
                ...current,
                medications: editMedicationRows(current.medications, { kind: "append", row }),
              }));
              focusMedication(row.draftId);
            }}
          />
          <Field
            label="Observações"
            multiline
            value={form.notes}
            editable={!busy}
            onChangeText={(notes) => change((current) => ({ ...current, notes }))}
          />
          {!form.consultationId && (
            <Field
              label="Motivo fora de atendimento"
              multiline
              value={form.outsideEncounterReason ?? ""}
              editable={!editing && !busy}
              onChangeText={(outsideEncounterReason) =>
                change((current) => ({ ...current, outsideEncounterReason }))
              }
            />
          )}
          <DocumentReviewOptions
            hub={hub}
            options={options}
            subject={subject}
            onChange={setOptions}
            amendment={!!editing}
            disabled={busy}
          />
          {optionsError && <Message>{optionsError}</Message>}
          <Action
            label={preview.isPending ? "Preparando revisão…" : "Revisar receita"}
            loading={preview.isPending}
            disabled={
              busy ||
              Boolean(optionsError) ||
              (!!editing && options.amendmentReason.trim().length < 5) ||
              !safety.isSuccess ||
              (!form.consultationId && (form.outsideEncounterReason?.trim().length ?? 0) < 5)
            }
            onPress={() =>
              preview.mutate({ candidate: form, source: draft.token, requestedIntent: intent })
            }
          />
          <Action
            label={
              confirmDiscard ? "Confirmar descarte do rascunho" : "Descartar rascunho da receita"
            }
            secondary
            disabled={preview.isPending || issue.isPending}
            onPress={() => {
              if (!confirmDiscard) {
                setConfirmDiscard(true);
                return;
              }
              setConfirmDiscard(false);
              resetSelection();
              void draft.clear().catch(() => undefined);
            }}
          />
          {preview.error && <Message error>{preview.error.message}</Message>}
        </>
      )}
      {currentReview && (
        <EmissionReviewStep
          review={currentReview.result}
          warnings={currentReview.result.status === "reviewable" ? currentReview.warnings : []}
          ack={ack}
          onAck={setAck}
          reason={reason}
          onReason={setReason}
          reasonLabel="Justificativa clínica após revisar os alertas"
          confirmLabel={
            currentReview.result.status !== "reviewable"
              ? null
              : issue.isPending
                ? editing
                  ? "Salvando alteração…"
                  : "Emitindo receita…"
                : editing
                  ? "Confirmar alteração"
                  : "Confirmar emissão"
          }
          confirmDisabled={busy || !safety.isSuccess}
          pending={preview.isPending || issue.isPending}
          error={issue.error ? issue.error.message : null}
          onConfirm={() => issue.mutate(currentReview)}
          onBack={() => {
            setReview(undefined);
            setReason("");
            setAck(false);
          }}
        />
      )}
    </Section>
  );
}
