import {
  documentReuseSourceSchema,
  type DocumentReuseSource,
} from "@pluma/contracts/clinical/document-review";
import { Schema as ReuseSchema } from "effect";
import type { ConfirmDocumentReview } from "@pluma/contracts/clinical/document-review";
import type { CatalogSelection } from "@pluma/contracts/rx/prescription-safety";
import { prescriptionDispensationNotice } from "@pluma/contracts/prescription";
import type { RxSuggestionContext } from "@pluma/client-runtime/rx-library";
import { keyedJsonItems, useToast } from "@pluma/ui";
import {
  applyMedicationReference,
  editMedicationRows,
  emptyMedication,
  invalidateMedicationSelection,
  type DraftMedication,
  type MedicationSelection,
  type ReferenceTicket,
  prescriptionMedications,
  referenceTicket,
  restoreMedicationRows,
  selectMedication,
  sameReferenceTicket,
  withMedicationId,
} from "@pluma/client-runtime/rx-editor";
import { getAccessEpoch } from "../../lib/access-scope";
import type {
  DocumentReviewResult,
  DocumentTarget,
} from "@pluma/contracts/clinical/document-review";
import {
  initialReviewOptions,
  assertPreparedRxReview,
  assertConfirmedRxReview,
  exactRxConfirmCommand,
  reviewLayoutRequest,
  reviewIdentityCheck,
  reviewOptionsError,
} from "@pluma/client-runtime/document-review-ui";
import { CanonicalDocumentReview, DocumentReviewOptions } from "./document-review-ui";
import { stableJsonStringify } from "@pluma/shared/json";
import { RxLibrary, type RxDraftApplication } from "./rx-library";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import type {
  CreatePrescriptionInput,
  PrescriptionMedication,
} from "@pluma/contracts/prescription";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FilePenLine, FilePlus2, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ActivityIcon,
  Button,
  Field,
  Input,
  Panel,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import type { listPrescriptions } from "../../lib/api";
import {
  prepareDocumentReview,
  confirmDocumentReview,
  queryKeys,
  searchMedicationReferences,
} from "../../lib/api";
import { amendmentTargetError, requireAmendmentTarget } from "./amendment-target";
import { EmissionReviewDialog } from "./emission-review-dialog";
import { createEmptyPrescriptionForm, findLocalAllergyWarnings, formatDateTime } from "./helpers";
import { DocumentDeliveryToggle, RecordList } from "./record-list";
import { focusClinicalSection, SectionJump } from "./section-anchor";
import type { Patient } from "./types";
import { clinicalFormDraftLabel, useClinicalFormDraft } from "./use-clinical-form-draft";

type Prescriptions = Awaited<ReturnType<typeof listPrescriptions>>["prescriptions"];
type PrescriptionDraft = Omit<CreatePrescriptionInput, "medications"> & {
  medications: DraftMedication[];
};
function draftFromPrescription(input: CreatePrescriptionInput): PrescriptionDraft {
  return {
    ...input,
    medications: input.medications.map((row) => withMedicationId(row, crypto.randomUUID())),
  };
}
function clinicalInput(form: PrescriptionDraft): CreatePrescriptionInput {
  return { ...form, medications: prescriptionMedications(form.medications) };
}
type PrescriptionReview = {
  result: DocumentReviewResult;
  intent: string;
  sourceToken: string;
  requestId: string;
  warnings: string[];
  acknowledged: boolean;
  reason: string;
  amendmentReason: string;
};

export type IncomingRxDraft = RxDraftApplication & {
  readonly nonce: number;
};

export function PrescriptionPanel({
  canWrite,
  patient,
  consultationId = null,
  prescriptions,
  safetyEntries,
  onSaved,
  showHistory = true,
  clinicalContext,
  incomingDraft = null,
}: {
  canWrite: boolean;
  patient: Patient;
  consultationId?: string | null;
  prescriptions: Prescriptions;
  safetyEntries: PatientSafetyEntry[];
  onSaved: () => Promise<void>;
  showHistory?: boolean;
  clinicalContext?: RxSuggestionContext;
  incomingDraft?: IncomingRxDraft | null;
}) {
  const { toast } = useToast();
  const client = useQueryClient();
  const editorHeading = useRef<HTMLDivElement>(null);
  const pendingMedicationFocus = useRef<string | null>(null);
  const [form, setForm] = useState(() =>
    draftFromPrescription(createEmptyPrescriptionForm(patient.id, consultationId)),
  );
  const [selection, setSelection] = useState<MedicationSelection>(() => ({
    rowId: form.medications[0]?.draftId ?? null,
    generation: 0,
  }));
  const selected = useRef(selection);
  const focusMedication = useCallback((rowId: string | null) => {
    const next = selectMedication(selected.current, rowId);
    selected.current = next;
    setSelection(next);
  }, []);
  const resetSelection = useCallback(() => {
    const next = invalidateMedicationSelection({ ...selected.current, rowId: null });
    selected.current = next;
    setSelection(next);
  }, []);
  const invalidateSearch = useCallback(() => {
    const next = invalidateMedicationSelection(selected.current);
    selected.current = next;
    setSelection(next);
  }, []);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingUpdatedAt, setEditingUpdatedAt] = useState<string | null>(null);
  const [reuseSource, setReuseSource] = useState<DocumentReuseSource | null>(null);
  const [copiedFrom, setCopiedFrom] = useState<string | null>(null);
  const [draftSource, setDraftSource] = useState<string | null>(null);
  const [review, setReview] = useState<PrescriptionReview | null>(null);
  const [options, setOptions] = useState(initialReviewOptions);
  const confirmation = useRef<ConfirmDocumentReview | null>(null);
  const lastDraftNonce = useRef<number>(0);
  const amendmentError = amendmentTargetError(
    prescriptions,
    patient.id,
    editingId,
    editingUpdatedAt,
  );
  const formDraft = useClinicalFormDraft({
    consultationId: canWrite ? consultationId : null,
    formType: "prescription",
    value: { form, editingId, editingUpdatedAt, copiedFrom, reuseSource },
    onRestore: (payload) => {
      const target = prescriptions.find(
        (item) =>
          item.patientId === patient.id &&
          item.id === payload.editingId &&
          item.updatedAt === payload.editingUpdatedAt,
      );
      const restored = restorePrescriptionForm(payload.form, patient.id, consultationId);
      if (!restored)
        throw new Error(
          "Formato do rascunho de receita não reconhecido. A versão no cofre foi preservada.",
        );
      setForm(
        target
          ? {
              ...restored,
              consultationId: target.consultationId,
              outsideEncounterReason: target.outsideEncounterReason,
            }
          : restored,
      );
      resetSelection();
      setOptions(initialReviewOptions());
      setEditingId(typeof payload.editingId === "string" ? payload.editingId : null);
      setEditingUpdatedAt(
        typeof payload.editingUpdatedAt === "string" ? payload.editingUpdatedAt : null,
      );
      setReuseSource(
        payload.reuseSource == null
          ? null
          : ReuseSchema.decodeUnknownSync(documentReuseSourceSchema)(payload.reuseSource),
      );
      setCopiedFrom(typeof payload.copiedFrom === "string" ? payload.copiedFrom : null);
    },
  });
  const referenceScope = JSON.stringify([
    getAccessEpoch(),
    patient.id,
    consultationId,
    form.requestId,
  ]);
  const ticket = referenceTicket(referenceScope, selection, form.medications);
  const medicationReferencesQuery = useQuery({
    queryKey: [...queryKeys.medicationReferences(ticket?.term ?? ""), ticket],
    queryFn: async ({ signal }) => {
      if (!ticket) throw new Error("Selecione um medicamento.");
      return { ticket, result: await searchMedicationReferences(ticket.term, signal) };
    },
    gcTime: 15_000,
    enabled: canWrite && ticket !== null,
  });
  const editorScope = { patientId: patient.id, consultationId };
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const optionsError = reviewOptionsError(options, subject);
  const intent = stableJsonStringify([
    formDraft.token,
    options,
    editingId,
    editingUpdatedAt,
    subject.sourceHead,
  ]);
  const liveIntent = useRef<string | null>(intent);
  useLayoutEffect(() => {
    liveIntent.current = intent;
    return () => {
      liveIntent.current = null;
    };
  }, [intent, liveIntent]);
  const assertIntent = (reviewed: string) => {
    if (!canWrite || liveIntent.current !== reviewed)
      throw new Error("O formulário ou a escolha de emissão mudou. Revise novamente.");
  };
  const currentReview = review?.intent === intent ? review : null;
  const targetForReview = (): DocumentTarget => {
    formDraft.assertCurrent(editorScope);
    if (!editingId) return { operation: "create" };
    const latest = client.getQueryState<Awaited<ReturnType<typeof listPrescriptions>>>(
      queryKeys.prescriptions(patient.id),
    );
    const records =
      latest?.status === "success" && !latest.isInvalidated
        ? latest.data?.prescriptions
        : undefined;
    const expectedUpdatedAt = requireAmendmentTarget(
      records,
      patient.id,
      editingId,
      editingUpdatedAt,
    );
    const expectedSourceHead = records?.find(
      (item) => item.id === editingId && item.patientId === patient.id,
    )?.sourceHead;
    if (!expectedSourceHead)
      throw new Error("A revisão de origem não foi confirmada. Recarregue o documento.");
    return { operation: "amend", id: editingId, expectedUpdatedAt, expectedSourceHead };
  };
  const previewMutation = useMutation({
    mutationFn: async ({
      candidate,
      sourceToken,
      requestedIntent,
    }: {
      candidate: PrescriptionDraft;
      sourceToken: string;
      requestedIntent: string;
    }): Promise<PrescriptionReview> => {
      assertIntent(requestedIntent);
      const target = targetForReview();
      const scope = await formDraft.scopeForReview(editorScope, sourceToken);
      assertIntent(requestedIntent);
      const identityCheck = reviewIdentityCheck(options, subject);
      const result = await prepareDocumentReview({
        target,
        editorScope: scope,
        ...(reuseSource && { reuseSource }),
        mode: options.mode,
        content: {
          kind: "prescription",
          purpose: { kind: "prescription" },
          medications: clinicalInput(candidate).medications,
          notes: candidate.notes,
          outsideEncounterReason: candidate.outsideEncounterReason,
        },
        ...(identityCheck && { identityCheck }),
        ...reviewLayoutRequest(options),
      });
      if (
        stableJsonStringify(result.snapshot.reuseSource ?? null) !==
        stableJsonStringify(reuseSource)
      )
        throw new Error("A revisão retornada não confere com a receita reutilizada.");
      assertPreparedRxReview(result, {
        subject,
        identityCheck,
        editorScope: scope,
        target,
        mode: options.mode,
        layout: options.layout,
      });
      assertIntent(requestedIntent);
      formDraft.assertPreparedReview(editorScope, sourceToken, scope);
      if (stableJsonStringify(targetForReview()) !== stableJsonStringify(target))
        throw new Error("A revisão do documento mudou.");
      return {
        result,
        intent: requestedIntent,
        sourceToken,
        requestId: crypto.randomUUID(),
        warnings: [
          ...new Set(
            result.issues.filter((item) => item.severity === "warning").map((item) => item.message),
          ),
        ],
        acknowledged: false,
        reason: "",
        amendmentReason: options.amendmentReason.trim(),
      };
    },
    onSuccess: (result) => {
      if (liveIntent.current === result.intent) setReview(result);
    },
  });
  const emissionMutation = useMutation({
    mutationFn: async (reviewed: PrescriptionReview) => {
      assertIntent(reviewed.intent);
      formDraft.assertPreparedReview(
        editorScope,
        reviewed.sourceToken,
        reviewed.result.snapshot.editorScope,
      );
      if (reviewed.result.status !== "reviewable") throw new Error("Emissão bloqueada.");
      if (
        stableJsonStringify(targetForReview()) !==
        stableJsonStringify(reviewed.result.snapshot.target)
      )
        throw new Error("A revisão do documento mudou.");
      const command = exactRxConfirmCommand(
        confirmation.current,
        reviewed.result,
        reviewed.requestId,
        reviewed.acknowledged,
        reviewed.reason,
        reviewed.amendmentReason,
      );
      confirmation.current = command;
      const result = await confirmDocumentReview(command);
      assertConfirmedRxReview(result, reviewed.result);
      return result;
    },
    onSuccess: async (_record, reviewed) => {
      const nextForm = draftFromPrescription(
        createEmptyPrescriptionForm(patient.id, consultationId),
      );
      const scope = reviewed.result.snapshot.editorScope;
      const consumed = formDraft.consumeReviewed(
        {
          form: nextForm,
          editingId: null,
          editingUpdatedAt: null,
          copiedFrom: null,
          reuseSource: null,
        },
        reviewed.sourceToken,
        scope.kind === "active" ? scope.expectedDraftRevision : null,
      );
      toast({
        title: consumed
          ? reviewed.result.snapshot.operation === "amend"
            ? "Receita atualizada."
            : "Receita emitida."
          : "Receita registrada. Confira a edição mais recente.",
        tone: "success",
      });
      if (consumed) {
        setForm(nextForm);
        resetSelection();
        setEditingId(null);
        setEditingUpdatedAt(null);
        setCopiedFrom(null);
        setReuseSource(null);
        setDraftSource(null);
        setOptions(initialReviewOptions());
      }
      setReview(null);
      await onSaved();
    },
  });
  const allergyWarnings = findLocalAllergyWarnings(
    safetyEntries,
    form.medications.map((item) => item.medicationName),
  );
  const formComplete = form.medications.every(isMedicationComplete);
  const medicationRows = form.medications.map((medication) => ({
    medication,
    key: medication.draftId,
  }));
  const frequent = [
    "Losartana 50 mg",
    "Metformina 850 mg",
    "Sinvastatina 20 mg",
    "Omeprazol 20 mg",
  ];

  const updateMedication = (id: string, patch: Partial<PrescriptionMedication>) => {
    if (patch.medicationName !== undefined) invalidateSearch();
    setForm((current) => {
      const medications = editMedicationRows(current.medications, { kind: "patch", id, patch });
      return medications === current.medications ? current : { ...current, medications };
    });
  };

  const applyReference = (
    reference: { name: string } & CatalogSelection,
    reviewed: ReferenceTicket,
  ) => {
    formDraft.assertCurrent(editorScope);
    const currentSelection = selected.current;
    if (
      !sameReferenceTicket(reviewed, ticket) ||
      currentSelection.rowId !== reviewed.rowId ||
      currentSelection.generation !== reviewed.generation
    )
      return;
    invalidateSearch();
    setForm((current) => {
      const currentScope = JSON.stringify([
        getAccessEpoch(),
        patient.id,
        consultationId,
        current.requestId,
      ]);
      const medications = applyMedicationReference(
        current.medications,
        currentScope,
        currentSelection,
        reviewed,
        reference,
      );
      return medications === current.medications ? current : { ...current, medications };
    });
  };

  const applyDraftOption = useCallback(
    (application: RxDraftApplication) => {
      const { option, protocolName, isReference } = application;
      const row = withMedicationId(
        {
          medicationName: option.medicationName,
          dosage: option.dosage,
          route: option.route,
          frequency: option.frequency,
          duration: option.duration,
          quantity: "",
          instructions: option.instructions,
        },
        crypto.randomUUID(),
      );
      const targetId = selected.current.rowId;
      setForm((current) => {
        const medications = editMedicationRows(current.medications, {
          kind: "apply-protocol",
          targetId,
          row,
        });
        return medications === current.medications ? current : { ...current, medications };
      });
      resetSelection();
      setReview(null);
      setDraftSource(`${protocolName}${isReference ? " (acervo clínico)" : ""}`);
      toast({
        title: `${option.medicationName} inserido no rascunho.`,
        description: "Revise dose, via, frequência, alergias e interações antes de emitir.",
        tone: "info",
      });
    },
    [resetSelection, toast],
  );

  const readyForIncomingDraft = !canWrite || !consultationId || formDraft.ready;
  useEffect(() => {
    if (!readyForIncomingDraft || !incomingDraft || incomingDraft.nonce === lastDraftNonce.current)
      return;
    lastDraftNonce.current = incomingDraft.nonce;
    applyDraftOption(incomingDraft);
  }, [applyDraftOption, incomingDraft, readyForIncomingDraft]);

  if (canWrite && consultationId && !formDraft.ready) {
    return (
      <Panel>
        <p
          className={
            formDraft.error ? "text-sm text-clinical-danger-ink" : "text-sm text-clinical-muted"
          }
          role={formDraft.error ? "alert" : "status"}
        >
          {formDraft.error ?? "Recuperando rascunho criptografado da receita..."}
        </p>
        {formDraft.error ? (
          <Button
            className="mt-3"
            variant="secondary"
            onClick={() => void formDraft.retry().catch(() => undefined)}
          >
            Tentar novamente
          </Button>
        ) : null}
      </Panel>
    );
  }

  const beginEditing = (prescription: Prescriptions[number]) => {
    setEditingId(prescription.id);
    setEditingUpdatedAt(prescription.updatedAt);
    setCopiedFrom(null);
    setReuseSource(null);
    resetSelection();
    setForm(
      draftFromPrescription({
        requestId: crypto.randomUUID(),
        patientId: patient.id,
        consultationId: prescription.consultationId,
        outsideEncounterReason: prescription.outsideEncounterReason,
        medications: prescription.medications,
        notes: prescription.notes,
        warningOverride: null,
      }),
    );
    focusClinicalSection(editorHeading.current);
  };

  return (
    <Panel
      className={`print:border-0 print:shadow-none print:[background:var(--clinical-print-bg)] print:[color:var(--clinical-print-text)] print:[color-scheme:light] ${consultationId ? "" : "max-w-3xl"}`}
    >
      {formDraft.discardDialog}
      {canWrite && !consultationId && (
        <p className="print:hidden text-xs text-clinical-muted">
          Fora de atendimento: o formulário só fica salvo após a confirmação do registro.
        </p>
      )}
      <div
        ref={editorHeading}
        tabIndex={-1}
        className="scroll-mt-36 rounded-md focus-visible:outline-2 focus-visible:outline-clinical-primary"
      >
        <SectionHeader
          title="Receitas"
          action={
            showHistory && !consultationId ? (
              <SectionJump id="prescriptions-history">
                Ver receitas emitidas{prescriptions.length ? ` (${prescriptions.length})` : ""}
              </SectionJump>
            ) : undefined
          }
        />
      </div>

      <details className="mb-3 text-sm text-clinical-muted">
        <summary className="min-h-10 cursor-pointer list-none rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-clinical-primary [&::-webkit-details-marker]:hidden">
          O Pluma não integra o SNCR — receitas controladas ou com retenção exigem receituário
          regulamentar. <span className="font-medium text-clinical-primary">Ver detalhes</span>
        </summary>
        <p className="mt-1 rounded-md border border-clinical-border p-3">
          {prescriptionDispensationNotice}
        </p>
      </details>
      {canWrite ? (
        <>
          <div className="grid min-h-16 content-start gap-2 pb-3">
            {draftSource ? (
              <div className="rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-sm text-clinical-warning-ink">
                Rascunho preenchido a partir de <strong>{draftSource}</strong>. Revise dose, via,
                frequência, duração, alergias e interações antes de emitir.
              </div>
            ) : null}
            {editingId ? (
              <div className="rounded-md border border-clinical-info/35 bg-clinical-info-surface p-3 text-sm text-clinical-info-ink">
                Editando uma receita emitida. A alteração criará uma revisão auditável.
              </div>
            ) : null}
            {consultationId ? (
              <output className="block text-xs text-clinical-muted">
                {clinicalFormDraftLabel(formDraft.status)}
              </output>
            ) : null}
            {formDraft.error ? (
              <div
                className="rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink"
                role="alert"
              >
                <p>{formDraft.error}</p>
                <Button
                  className="mt-2"
                  variant="secondary"
                  onClick={() => void formDraft.retry().catch(() => undefined)}
                >
                  Tentar proteger novamente
                </Button>
              </div>
            ) : null}
            {copiedFrom ? (
              <div className="rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-sm text-clinical-warning-ink">
                Dados copiados da receita de {copiedFrom}. Revise cada campo antes de emitir.
              </div>
            ) : null}
          </div>
          <div className="grid gap-3">
            {frequent.length > 0 && (
              <p className="text-xs font-medium text-clinical-muted">Medicamentos frequentes</p>
            )}
            <div className="flex flex-wrap gap-2">
              {frequent.map((item) => (
                <Button
                  key={item}
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    // Fill the selected row, or the first row when none was
                    // focused yet — the chips are never dead controls.
                    const id = selected.current.rowId ?? medicationRows[0]?.key;
                    if (id) updateMedication(id, { medicationName: item });
                  }}
                >
                  {item}
                </Button>
              ))}
              {prescriptions.length > 0 && (
                <Field label="Renovar a partir de uma receita">
                  <select
                    className="min-h-10 rounded-md border p-2"
                    value=""
                    disabled={
                      !!editingId ||
                      !!form.notes ||
                      !!form.outsideEncounterReason ||
                      form.medications.some(({ draftId: _, ...row }) =>
                        Object.values(row).some(Boolean),
                      )
                    }
                    onChange={(event) => {
                      const previous = prescriptions.find(
                        (item) => item.id === event.target.value && item.patientId === patient.id,
                      );
                      if (!previous?.sourceHead) return;
                      setReuseSource({
                        kind: "prescription",
                        sourceId: previous.id,
                        sourceHead: previous.sourceHead,
                      });
                      setCopiedFrom(formatDateTime(previous.createdAt));
                      setOptions(initialReviewOptions());
                      resetSelection();
                      setForm(
                        draftFromPrescription({
                          requestId: crypto.randomUUID(),
                          patientId: patient.id,
                          consultationId,
                          outsideEncounterReason: null,
                          medications: previous.medications,
                          notes: "",
                          warningOverride: null,
                        }),
                      );
                    }}
                  >
                    <option value="">Selecionar para novo rascunho</option>
                    {prescriptions
                      .filter((item) => item.patientId === patient.id && item.sourceHead)
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {formatDateTime(item.createdAt)} ·{" "}
                          {item.medications.map((m) => m.medicationName).join(", ")}
                        </option>
                      ))}
                  </select>
                </Field>
              )}
            </div>

            {medicationRows.map(({ medication, key }, index) => (
              <fieldset
                key={key}
                className="grid gap-3 rounded-md border border-clinical-border p-3"
                onFocus={(event) => {
                  if (
                    event.target instanceof HTMLInputElement ||
                    event.target instanceof HTMLTextAreaElement
                  )
                    focusMedication(key);
                }}
              >
                <legend className="px-1 text-sm font-semibold">Medicamento {index + 1}</legend>
                {form.medications.length > 1 ? (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Remover medicamento ${index + 1}`}
                      onClick={() => {
                        if (selected.current.rowId === key) resetSelection();
                        setForm((current) => {
                          const medications = editMedicationRows(current.medications, {
                            kind: "remove",
                            id: key,
                          });
                          return medications === current.medications
                            ? current
                            : { ...current, medications };
                        });
                      }}
                    >
                      <Trash2 size={16} /> Remover
                    </Button>
                  </div>
                ) : null}
                <Field label="Nome do medicamento">
                  <Input
                    aria-label={index === 0 ? "Medicamento" : `Medicamento ${index + 1}`}
                    ref={(element) => {
                      if (element && pendingMedicationFocus.current === key) {
                        pendingMedicationFocus.current = null;
                        element.focus();
                      }
                    }}
                    value={medication.medicationName}
                    required
                    onChange={(event) =>
                      updateMedication(key, { medicationName: event.target.value })
                    }
                  />
                </Field>
                {medication.catalogSelection && (
                  <div className="grid gap-1 text-xs text-clinical-muted">
                    <span>
                      Apresentação selecionada no catálogo. Revise a via e os demais campos.
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        setForm((current) => ({
                          ...current,
                          medications: editMedicationRows(current.medications, {
                            kind: "clear-catalog",
                            id: key,
                          }),
                        }))
                      }
                    >
                      Usar nome manual sem apresentação
                    </Button>
                  </div>
                )}
                {ticket?.rowId === key &&
                medicationReferencesQuery.data &&
                sameReferenceTicket(ticket, medicationReferencesQuery.data.ticket) &&
                medicationReferencesQuery.data.result.items.length ? (
                  <div className="grid gap-1 rounded-md border border-clinical-border bg-clinical-surface-subtle p-2 text-sm">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-xs font-medium text-clinical-muted">
                        Referência local:
                      </span>
                      {medicationReferencesQuery.data.result.items.map((item) => (
                        <button
                          key={item.name}
                          className="rounded-md px-2 py-1 text-left hover:bg-clinical-surface"
                          type="button"
                          onClick={() =>
                            applyReference(item, medicationReferencesQuery.data.ticket)
                          }
                        >
                          <span className="font-medium text-clinical-text">{item.name}</span>
                          <span className="ml-2 text-clinical-muted">{item.route}</span>
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-clinical-muted">
                      {medicationReferencesQuery.data.result.source}
                    </p>
                  </div>
                ) : null}
                <div
                  className={
                    consultationId
                      ? "grid min-w-0 gap-2 grid-cols-2"
                      : "grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3"
                  }
                >
                  <MedicationField
                    label="Dose"
                    value={medication.dosage}
                    onChange={(dosage) => updateMedication(key, { dosage })}
                  />

                  <MedicationField
                    label="Via"
                    value={medication.route}
                    onChange={(route) => updateMedication(key, { route })}
                  />

                  <MedicationField
                    label="Frequência"
                    value={medication.frequency}
                    onChange={(frequency) => updateMedication(key, { frequency })}
                  />

                  <MedicationField
                    label="Duração"
                    value={medication.duration}
                    onChange={(duration) => updateMedication(key, { duration })}
                  />

                  <MedicationField
                    label="Quantidade"
                    value={medication.quantity}
                    onChange={(quantity) => updateMedication(key, { quantity })}
                  />
                </div>
                <Field label={`Orientações do medicamento ${index + 1}`}>
                  <Textarea
                    className="min-h-12!"
                    value={medication.instructions}
                    onChange={(event) =>
                      updateMedication(key, { instructions: event.target.value })
                    }
                  />
                </Field>
              </fieldset>
            ))}

            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                const key = crypto.randomUUID();
                pendingMedicationFocus.current = key;
                setForm((current) => ({
                  ...current,
                  medications: editMedicationRows(current.medications, {
                    kind: "append",
                    row: withMedicationId(emptyMedication, key),
                  }),
                }));
                focusMedication(key);
              }}
            >
              <Plus size={16} /> Adicionar medicamento
            </Button>
            <Field label="Notas da receita">
              <Textarea
                className="min-h-12!"
                value={form.notes}
                onChange={(event) => {
                  const notes = event.target.value;
                  setForm((current) => ({ ...current, notes }));
                }}
              />
            </Field>
            {!form.consultationId ? (
              <Field label="Motivo da emissão fora de atendimento">
                <Textarea
                  value={form.outsideEncounterReason ?? ""}
                  required
                  onChange={(event) => {
                    const outsideEncounterReason = event.target.value || null;
                    setForm((current) => ({ ...current, outsideEncounterReason }));
                  }}
                />
              </Field>
            ) : null}
            {allergyWarnings.length > 0 ? (
              <div className="rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-sm text-clinical-warning-ink">
                <div className="font-medium">Atenção: alergia estruturada</div>
                {allergyWarnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
                <p className="mt-1 font-medium">
                  Confira o princípio ativo antes de emitir. Uma alergia confirmada bloqueia a
                  receita.
                </p>
              </div>
            ) : null}
            <DocumentReviewOptions
              options={options}
              onChange={setOptions}
              subject={subject}
              amendment={!!editingId}
              disabled={previewMutation.isPending || emissionMutation.isPending}
            />
            {optionsError && <p className="text-sm text-clinical-muted">{optionsError}</p>}
            {amendmentError ? (
              <p className="text-sm text-clinical-warning-ink" role="alert">
                {amendmentError}
              </p>
            ) : null}
            {previewMutation.error ? (
              <p className="text-sm text-clinical-danger-ink" role="alert">
                {previewMutation.error.message}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={
                  Boolean(amendmentError) ||
                  Boolean(optionsError) ||
                  (!!editingId && options.amendmentReason.trim().length < 5) ||
                  !formComplete ||
                  (!form.consultationId && (form.outsideEncounterReason?.trim().length ?? 0) < 5)
                }
                aria-disabled={previewMutation.isPending ? true : undefined}
                className="aria-disabled:opacity-50"
                onClick={() => {
                  if (previewMutation.isPending) return;
                  emissionMutation.reset();
                  previewMutation.mutate({
                    candidate: form,
                    sourceToken: formDraft.token,
                    requestedIntent: intent,
                  });
                }}
              >
                {previewMutation.isPending ? (
                  <ActivityIcon kind="process" size={16} className="text-current" />
                ) : (
                  <FilePlus2 size={16} />
                )}
                {previewMutation.isPending ? "Preparando revisão..." : "Revisar receita"}
              </Button>
              {allergyWarnings.length > 0 ? (
                <p className="self-center text-sm font-medium text-clinical-warning-ink">
                  Possível alergia. A emissão será bloqueada se a revisão confirmar o conflito.
                </p>
              ) : null}
              {editingId ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setEditingId(null);
                    setEditingUpdatedAt(null);
                    setForm(
                      draftFromPrescription(
                        createEmptyPrescriptionForm(patient.id, consultationId),
                      ),
                    );
                    resetSelection();
                  }}
                >
                  Cancelar edição
                </Button>
              ) : null}
            </div>
          </div>
        </>
      ) : (
        <p className="text-sm text-clinical-muted">Modo somente leitura.</p>
      )}
      <RxLibrary
        patientId={patient.id}
        consultationId={consultationId}
        canWrite={canWrite}
        {...(clinicalContext ? { clinicalContext } : {})}
        {...(canWrite ? { onApplyDraft: applyDraftOption } : {})}
      />
      {showHistory ? (
        <RecordList
          id={!consultationId ? "prescriptions-history" : undefined}
          title="Receitas emitidas"
          empty="Nenhuma receita emitida."
          items={prescriptions.map((prescription) => ({
            id: prescription.id,
            title: prescription.medications.map((item) => item.medicationName).join(", "),
            subtitle: formatDateTime(prescription.createdAt),
            body: (
              <div className="grid gap-2">
                {keyedJsonItems(prescription.medications).map(({ item, key }) => (
                  <p key={key}>
                    <strong>{item.medicationName}</strong>
                    {item.dosage &&
                    !item.medicationName
                      .toLocaleLowerCase("pt-BR")
                      .includes(item.dosage.toLocaleLowerCase("pt-BR"))
                      ? ` · ${item.dosage}`
                      : ""}{" "}
                    · {item.route} · {item.frequency} · {item.duration} · {item.quantity}
                  </p>
                ))}
                {prescription.interactionWarnings.length > 0 ? (
                  <div className="rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-2 text-xs text-clinical-warning-ink">
                    {prescription.interactionWarnings.map((warning) => (
                      <p key={warning}>{warning}</p>
                    ))}
                    {prescription.warningAcknowledgementReason ? (
                      <p className="mt-1 font-medium">
                        Decisão registrada: {prescription.warningAcknowledgementReason}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  {canWrite ? (
                    <Button variant="secondary" onClick={() => beginEditing(prescription)}>
                      <FilePenLine size={16} /> Editar com revisão
                    </Button>
                  ) : null}
                  {prescription.issue?.mode !== "clinical_record" ? (
                    <DocumentDeliveryToggle
                      documentType="prescription"
                      documentId={prescription.id}
                      patientId={prescription.patientId}
                      sourceHead={prescription.sourceHead}
                      issue={prescription.issue}
                      deliveredAt={prescription.deliveredAt}
                      canWrite={canWrite}
                      onUpdated={onSaved}
                    />
                  ) : null}
                  <a
                    className="no-print self-center text-sm font-medium text-clinical-primary hover:underline"
                    href={`/print/prescriptions/${prescription.id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {prescription.issue && prescription.issue.mode !== "clinical_record"
                      ? "Abrir documento e opções de entrega"
                      : "Abrir documento"}
                  </a>
                </div>
              </div>
            ),
          }))}
        />
      ) : null}

      {canWrite && currentReview ? (
        <EmissionReviewDialog
          title={editingId ? "Revisar alteração da receita" : "Revisar e emitir receita"}
          patient={patient}
          warnings={currentReview.warnings}
          alerts={currentReview.result.snapshot.prescriptionSafety?.alerts ?? []}
          blocked={currentReview.result.status === "blocked" || !!amendmentError}
          acknowledged={currentReview.acknowledged}
          acknowledgementReason={currentReview.reason}
          pending={emissionMutation.isPending}
          decisionLocked={emissionMutation.variables?.requestId === currentReview.requestId}
          error={amendmentError ? new Error(amendmentError) : emissionMutation.error}
          confirmLabel={editingId ? "Confirmar alteração" : "Confirmar emissão"}
          onAcknowledged={(acknowledged) => setReview({ ...currentReview, acknowledged })}
          onAcknowledgementReason={(reason) => setReview({ ...currentReview, reason })}
          onCancel={() => setReview(null)}
          onConfirm={() => emissionMutation.mutate(currentReview)}
        >
          <CanonicalDocumentReview review={currentReview.result} />
        </EmissionReviewDialog>
      ) : null}
    </Panel>
  );
}

function MedicationField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label}>
      <Input value={value} required onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}

function isMedicationComplete(item: PrescriptionMedication): boolean {
  return [
    item.medicationName,
    item.dosage,
    item.route,
    item.frequency,
    item.duration,
    item.quantity,
  ].every((value) => value.trim().length > 0);
}

function restorePrescriptionForm(
  value: unknown,
  patientId: string,
  consultationId: string | null,
): PrescriptionDraft | null {
  if (!isRecord(value) || typeof value.requestId !== "string" || value.patientId !== patientId)
    return null;
  const medications = restoreMedicationRows(value.medications, value.requestId);
  if (!medications) return null;
  return {
    requestId: value.requestId,
    patientId,
    consultationId,
    outsideEncounterReason:
      !consultationId && typeof value.outsideEncounterReason === "string"
        ? value.outsideEncounterReason
        : null,
    medications,
    notes: typeof value.notes === "string" ? value.notes : "",
    warningOverride: null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
