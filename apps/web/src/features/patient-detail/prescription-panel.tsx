import { prescriptionDispensationNotice } from "@pluma/contracts/prescription";
import type { RxSuggestionContext } from "@pluma/client-runtime/rx-library";
import { useToast } from "@pluma/ui";
import type { SafetyAlert } from "@pluma/contracts/rx/proposal";
import { RxLibrary, type RxDraftApplication } from "./rx-library";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import type {
  CreatePrescriptionInput,
  PrescriptionMedication,
} from "@pluma/contracts/prescription";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FilePenLine, FilePlus2, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
  createPrescription,
  previewPrescription,
  previewPrescriptionAmendment,
  queryKeys,
  searchMedicationReferences,
  updatePrescription,
} from "../../lib/api";
import { amendmentTargetError, requireAmendmentTarget } from "./amendment-target";
import { EmissionReviewDialog } from "./emission-review-dialog";
import { createEmptyPrescriptionForm, findLocalAllergyWarnings, formatDateTime } from "./helpers";
import { RecordList } from "./record-list";
import { focusClinicalSection, SectionJump } from "./section-anchor";
import type { Patient } from "./types";
import { clinicalFormDraftLabel, useClinicalFormDraft } from "./use-clinical-form-draft";

type Prescriptions = Awaited<ReturnType<typeof listPrescriptions>>["prescriptions"];
type PrescriptionReview = {
  form: CreatePrescriptionInput;
  warnings: string[];
  alerts: readonly SafetyAlert[];
  blocked: boolean;
  acknowledged: boolean;
  reason: string;
  priorReason?: string;
  targetId: string | null;
  targetUpdatedAt: string | null;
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
  const [form, setForm] = useState<CreatePrescriptionInput>(() =>
    createEmptyPrescriptionForm(patient.id, consultationId),
  );
  const [medicationKeys, setMedicationKeys] = useState(() => createMedicationKeys(1));
  const [activeMedicationIndex, setActiveMedicationIndex] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingUpdatedAt, setEditingUpdatedAt] = useState<string | null>(null);
  const [copiedFrom, setCopiedFrom] = useState<string | null>(null);
  const [draftSource, setDraftSource] = useState<string | null>(null);
  const [review, setReview] = useState<PrescriptionReview | null>(null);
  const lastDraftNonce = useRef<number>(0);
  const currentReview =
    review?.form === form &&
    review.targetId === editingId &&
    review.targetUpdatedAt === editingUpdatedAt
      ? review
      : null;
  const amendmentError = amendmentTargetError(
    prescriptions,
    patient.id,
    editingId,
    editingUpdatedAt,
  );
  const formDraft = useClinicalFormDraft({
    consultationId: canWrite ? consultationId : null,
    formType: "prescription",
    value: { form, activeMedicationIndex, editingId, editingUpdatedAt, copiedFrom },
    onRestore: (payload) => {
      const target = prescriptions.find(
        (item) =>
          item.patientId === patient.id &&
          item.id === payload.editingId &&
          item.updatedAt === payload.editingUpdatedAt,
      );
      const restored = restorePrescriptionForm(payload.form, patient.id, consultationId);
      if (restored) {
        setForm(
          target
            ? {
                ...restored,
                consultationId: target.consultationId,
                outsideEncounterReason: target.outsideEncounterReason,
              }
            : restored,
        );
        setMedicationKeys(createMedicationKeys(restored.medications.length));
      }
      if (typeof payload.activeMedicationIndex === "number") {
        setActiveMedicationIndex(Math.max(0, Math.trunc(payload.activeMedicationIndex)));
      }
      setEditingId(typeof payload.editingId === "string" ? payload.editingId : null);
      setEditingUpdatedAt(
        typeof payload.editingUpdatedAt === "string" ? payload.editingUpdatedAt : null,
      );
      setCopiedFrom(typeof payload.copiedFrom === "string" ? payload.copiedFrom : null);
    },
  });
  const activeMedication = form.medications[activeMedicationIndex];
  const medicationSearch = activeMedication?.medicationName ?? "";
  const medicationReferencesQuery = useQuery({
    queryKey: queryKeys.medicationReferences(medicationSearch),
    queryFn: () => searchMedicationReferences(medicationSearch),
    enabled: canWrite && medicationSearch.trim().length >= 2,
  });
  const editorScope = { patientId: patient.id, consultationId };
  const verifyAmendment = (id: string, updatedAt: string | null) => {
    formDraft.assertCurrent(editorScope);
    const latest = client.getQueryState<Awaited<ReturnType<typeof listPrescriptions>>>(
      queryKeys.prescriptions(patient.id),
    );
    return requireAmendmentTarget(
      latest?.status === "success" && !latest.isInvalidated
        ? latest.data?.prescriptions
        : undefined,
      patient.id,
      id,
      updatedAt,
    );
  };
  const previewMutation = useMutation({
    mutationFn: async (formLocal: CreatePrescriptionInput) => {
      formDraft.assertCurrent(editingId ? editorScope : formLocal);
      const targetId = editingId;
      const targetUpdatedAt = editingUpdatedAt;
      const result = targetId
        ? await previewPrescriptionAmendment(targetId, {
            expectedUpdatedAt: verifyAmendment(targetId, targetUpdatedAt),
            medications: formLocal.medications,
            notes: formLocal.notes,
          })
        : await previewPrescription({
            patientId: patient.id,
            consultationId: formLocal.consultationId ?? null,
            outsideEncounterReason: formLocal.outsideEncounterReason,
            medications: formLocal.medications,
            notes: formLocal.notes,
          });
      if (targetId) verifyAmendment(targetId, targetUpdatedAt);
      else formDraft.assertCurrent(formLocal);
      return { ...result, targetId, targetUpdatedAt };
    },
    onSuccess: (
      {
        interactionWarnings,
        alerts,
        blocked,
        priorAcknowledgementReason,
        targetId,
        targetUpdatedAt,
      },
      formLocal2,
    ) =>
      setReview({
        form: formLocal2,
        targetId,
        targetUpdatedAt,
        warnings: interactionWarnings,
        alerts,
        blocked,
        ...(priorAcknowledgementReason && { priorReason: priorAcknowledgementReason }),
        acknowledged: false,
        reason: "",
      }),
  });
  const emissionMutation = useMutation({
    mutationFn: async ({
      review: { form: formLocal3, warnings, reason, priorReason },
      editingId: targetId,
      editingUpdatedAt: targetUpdatedAt,
    }: {
      review: PrescriptionReview;
      editingId: string | null;
      editingUpdatedAt: string | null;
    }) => {
      const warningOverride =
        !priorReason && warnings.length > 0
          ? { acknowledged: true as const, reviewedWarnings: warnings, reason: reason.trim() }
          : null;
      if (!targetId)
        return createPrescription({
          ...formLocal3,
          warningOverride,
          expectedDraftRevision: await formDraft.revisionForSave(formLocal3),
        });
      verifyAmendment(targetId, targetUpdatedAt);
      await formDraft.revisionForSave(editorScope);
      const expectedUpdatedAt = verifyAmendment(targetId, targetUpdatedAt);
      return updatePrescription(targetId, {
        medications: formLocal3.medications,
        notes: formLocal3.notes,
        warningOverride,
        expectedUpdatedAt,
      });
    },
    onSuccess: async (_record, edited) => {
      toast({
        title: edited.editingId ? "Receita atualizada." : "Receita emitida.",
        tone: "success",
      });
      const nextForm = createEmptyPrescriptionForm(patient.id, consultationId);
      setForm(nextForm);
      setMedicationKeys(createMedicationKeys(1));
      setActiveMedicationIndex(0);
      setEditingId(null);
      setEditingUpdatedAt(null);
      setCopiedFrom(null);
      setDraftSource(null);
      setReview(null);
      await formDraft.clear({
        form: nextForm,
        activeMedicationIndex: 0,
        editingId: null,
        editingUpdatedAt: null,
        copiedFrom: null,
      });
      await onSaved();
    },
  });
  const allergyWarnings = findLocalAllergyWarnings(
    safetyEntries,
    form.medications.map((item) => item.medicationName),
  );
  const formComplete = form.medications.every(isMedicationComplete);
  const medicationRows = form.medications.map((medication, index) => ({
    medication,
    key: medicationKeys[index] ?? `${form.requestId}-${index}`,
  }));
  const frequent = [
    "Losartana 50 mg",
    "Metformina 850 mg",
    "Sinvastatina 20 mg",
    "Omeprazol 20 mg",
  ];

  const updateMedication = (index: number, patch: Partial<PrescriptionMedication>) => {
    setForm({
      ...form,
      medications: form.medications.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item,
      ),
    });
  };

  const applyDraftOption = useCallback(
    (application: RxDraftApplication) => {
      const { option, protocolName, isReference } = application;
      const nextMed: PrescriptionMedication = {
        medicationName: option.medicationName,
        dosage: option.dosage,
        route: option.route,
        frequency: option.frequency,
        duration: option.duration,
        quantity: "",
        instructions: option.instructions,
      };
      const target = form.medications[activeMedicationIndex];
      const canReplaceTarget =
        target !== undefined &&
        !target.medicationName.trim() &&
        !target.dosage.trim() &&
        !target.route.trim() &&
        !target.frequency.trim() &&
        !target.duration.trim() &&
        !target.instructions.trim();
      if (canReplaceTarget) {
        setForm({
          ...form,
          medications: form.medications.map((item, idx) =>
            idx === activeMedicationIndex ? nextMed : item,
          ),
        });
      } else {
        setForm({
          ...form,
          medications: [...form.medications, nextMed],
        });
        setMedicationKeys((keys) => [...keys, crypto.randomUUID()]);
        setActiveMedicationIndex(form.medications.length);
      }
      setEditingId(null);
      setEditingUpdatedAt(null);
      setCopiedFrom(null);
      setReview(null);
      setDraftSource(`${protocolName}${isReference ? " (acervo clínico)" : ""}`);
      toast({
        title: `${option.medicationName} inserido no rascunho.`,
        description: "Revise dose, via, frequência, alergias e interações antes de emitir.",
        tone: "info",
      });
    },
    [activeMedicationIndex, form, toast],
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
    setActiveMedicationIndex(0);
    setMedicationKeys(createMedicationKeys(prescription.medications.length));
    setForm({
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      consultationId: prescription.consultationId,
      outsideEncounterReason: prescription.outsideEncounterReason,
      medications: prescription.medications,
      notes: prescription.notes,
      warningOverride: null,
    });
    focusClinicalSection(editorHeading.current);
  };

  return (
    <Panel className="print:border-0 print:shadow-none print:[background:var(--clinical-print-bg)] print:[color:var(--clinical-print-text)] print:[color-scheme:light]">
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
          description="Preencha todos os medicamentos e revise a emissão antes de confirmar."
          action={
            showHistory && !consultationId ? (
              <SectionJump id="prescriptions-history">
                Ver receitas emitidas ({prescriptions.length})
              </SectionJump>
            ) : undefined
          }
        />
      </div>

      <p className="mb-3 rounded-md border border-clinical-border p-3 text-sm text-clinical-muted">
        {prescriptionDispensationNotice}
      </p>
      <RxLibrary
        patientId={patient.id}
        consultationId={consultationId}
        canWrite={canWrite}
        {...(clinicalContext ? { clinicalContext } : {})}
        {...(canWrite ? { onApplyDraft: applyDraftOption } : {})}
      />
      {canWrite ? (
        <>
          {draftSource ? (
            <div className="mb-3 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-sm text-clinical-warning-ink">
              Rascunho preenchido a partir de <strong>{draftSource}</strong>. Revise dose, via,
              frequência, duração, alergias e interações antes de emitir.
            </div>
          ) : null}
          {editingId ? (
            <div className="mb-3 rounded-md border border-clinical-info/35 bg-clinical-info-surface p-3 text-sm text-clinical-info-ink">
              Editando uma receita emitida. A alteração criará uma revisão auditável.
            </div>
          ) : null}
          {consultationId ? (
            <output className="block mb-3 text-xs text-clinical-muted">
              {clinicalFormDraftLabel(formDraft.status)}
            </output>
          ) : null}
          {formDraft.error ? (
            <div
              className="mb-3 rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink"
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
            <div className="mb-3 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-sm text-clinical-warning-ink">
              Dados copiados da receita de {copiedFrom}. Revise cada campo antes de emitir.
            </div>
          ) : null}
          <div className="grid gap-3">
            <div className="flex flex-wrap gap-2">
              {frequent.map((item) => (
                <Button
                  key={item}
                  type="button"
                  variant="secondary"
                  onClick={() => updateMedication(activeMedicationIndex, { medicationName: item })}
                >
                  {item}
                </Button>
              ))}
              {prescriptions[0] ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    const previous = prescriptions[0];
                    if (previous) {
                      setEditingId(null);
                      setEditingUpdatedAt(null);
                      setCopiedFrom(formatDateTime(previous.createdAt));
                      setActiveMedicationIndex(0);
                      setMedicationKeys(createMedicationKeys(previous.medications.length));
                      setForm({
                        requestId: crypto.randomUUID(),
                        patientId: patient.id,
                        consultationId,
                        outsideEncounterReason: null,
                        medications: previous.medications,
                        notes: previous.notes,
                        warningOverride: null,
                      });
                    }
                  }}
                >
                  Duplicar última
                </Button>
              ) : null}
            </div>

            {medicationRows.map(({ medication, key }, index) => (
              <fieldset
                key={key}
                className="grid gap-3 rounded-md border border-clinical-border p-3"
                onFocus={() => setActiveMedicationIndex(index)}
              >
                <legend className="px-1 text-sm font-semibold">Medicamento {index + 1}</legend>
                {form.medications.length > 1 ? (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Remover medicamento ${index + 1}`}
                      onClick={() => {
                        setForm({
                          ...form,
                          medications: form.medications.filter(
                            (_, itemIndex) => itemIndex !== index,
                          ),
                        });
                        setMedicationKeys((keys) =>
                          keys.filter((_, keyIndex) => keyIndex !== index),
                        );
                        setActiveMedicationIndex(0);
                      }}
                    >
                      <Trash2 size={16} /> Remover
                    </Button>
                  </div>
                ) : null}
                <Field label={`Medicamento ${index + 1}`}>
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
                      updateMedication(index, { medicationName: event.target.value })
                    }
                  />
                </Field>
                {activeMedicationIndex === index && medicationReferencesQuery.data?.items.length ? (
                  <div className="grid gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle p-2 text-sm">
                    <div className="text-xs font-medium uppercase text-clinical-muted">
                      Referência local
                    </div>
                    {medicationReferencesQuery.data.items.map((item) => (
                      <button
                        key={item.name}
                        className="rounded-md p-2 text-left hover:bg-clinical-surface"
                        type="button"
                        onClick={() =>
                          updateMedication(index, {
                            medicationName: item.name,
                            dosage: item.commonDose,
                            route: item.route,
                            frequency: item.frequency,
                            instructions: item.notes,
                          })
                        }
                      >
                        <span className="font-medium text-clinical-text">
                          {item.name} {item.commonDose}
                        </span>
                        <span className="ml-2 text-clinical-muted">
                          {item.route} · {item.frequency}
                        </span>
                      </button>
                    ))}
                    <p className="text-xs text-clinical-muted">
                      {medicationReferencesQuery.data.source}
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
                    onChange={(dosage) => updateMedication(index, { dosage })}
                  />

                  <MedicationField
                    label="Via"
                    value={medication.route}
                    onChange={(route) => updateMedication(index, { route })}
                  />

                  <MedicationField
                    label="Frequência"
                    value={medication.frequency}
                    onChange={(frequency) => updateMedication(index, { frequency })}
                  />

                  <MedicationField
                    label="Duração"
                    value={medication.duration}
                    onChange={(duration) => updateMedication(index, { duration })}
                  />

                  <MedicationField
                    label="Quantidade"
                    value={medication.quantity}
                    onChange={(quantity) => updateMedication(index, { quantity })}
                  />
                </div>
                <Field label={`Orientações do medicamento ${index + 1}`}>
                  <Textarea
                    className="min-h-12!"
                    value={medication.instructions}
                    onChange={(event) =>
                      updateMedication(index, { instructions: event.target.value })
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
                setForm({ ...form, medications: [...form.medications, emptyMedication()] });
                setMedicationKeys((keys) => [...keys, key]);
                setActiveMedicationIndex(form.medications.length);
              }}
            >
              <Plus size={16} /> Adicionar medicamento
            </Button>
            <Field label="Notas da receita">
              <Textarea
                className="min-h-12!"
                value={form.notes}
                onChange={(event) => setForm({ ...form, notes: event.target.value })}
              />
            </Field>
            {!form.consultationId ? (
              <Field label="Motivo da emissão fora de atendimento">
                <Textarea
                  value={form.outsideEncounterReason ?? ""}
                  required
                  onChange={(event) =>
                    setForm({ ...form, outsideEncounterReason: event.target.value || null })
                  }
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
                  !formComplete ||
                  (!form.consultationId && (form.outsideEncounterReason?.trim().length ?? 0) < 5)
                }
                aria-disabled={previewMutation.isPending ? true : undefined}
                className="aria-disabled:opacity-50"
                onClick={() => {
                  if (previewMutation.isPending) return;
                  emissionMutation.reset();
                  previewMutation.mutate(form);
                }}
              >
                {previewMutation.isPending ? (
                  <ActivityIcon kind="process" size={16} className="text-current" />
                ) : (
                  <FilePlus2 size={16} />
                )}
                {previewMutation.isPending ? "Preparando revisão..." : "Revisar receita"}
              </Button>
              {editingId ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setEditingId(null);
                    setEditingUpdatedAt(null);
                    setForm(createEmptyPrescriptionForm(patient.id, consultationId));
                    setMedicationKeys(createMedicationKeys(1));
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
                {prescription.medications.map((item) => (
                  <p key={`${prescription.id}-${item.medicationName}`}>
                    <strong>{item.medicationName}</strong> · {item.dosage} · {item.route} ·{" "}
                    {item.frequency} · {item.duration} · {item.quantity}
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
                  <a
                    className="no-print self-center text-sm font-medium text-clinical-primary hover:underline"
                    href={`/print/prescriptions/${prescription.id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Abrir documento e opções de entrega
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
          warnings={currentReview.priorReason ? [] : currentReview.warnings}
          alerts={currentReview.alerts}
          blocked={currentReview.blocked || !!amendmentError}
          acknowledged={currentReview.acknowledged}
          acknowledgementReason={currentReview.reason}
          pending={emissionMutation.isPending}
          error={amendmentError ? new Error(amendmentError) : emissionMutation.error}
          confirmLabel={editingId ? "Confirmar alteração" : "Confirmar emissão"}
          onAcknowledged={(acknowledged) => setReview({ ...currentReview, acknowledged })}
          onAcknowledgementReason={(reason) => setReview({ ...currentReview, reason })}
          onCancel={() => setReview(null)}
          onConfirm={() =>
            emissionMutation.mutate({ review: currentReview, editingId, editingUpdatedAt })
          }
        >
          {currentReview.priorReason && (
            <div>
              {currentReview.warnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
              <p>Decisão clínica já registrada: {currentReview.priorReason}</p>
            </div>
          )}
          {medicationRows.map(({ medication: item, key }, index) => (
            <div key={key} className="rounded-md border border-clinical-border p-3">
              <strong>
                {index + 1}. {item.medicationName}
              </strong>
              <p>
                Dose {item.dosage} · via {item.route} · {item.frequency} · por {item.duration}
              </p>
              <p>Quantidade: {item.quantity}</p>
              {item.instructions ? <p>Orientações: {item.instructions}</p> : null}
            </div>
          ))}
          {form.notes.trim() ? (
            <p className="whitespace-pre-wrap break-words">
              <strong>Notas da receita:</strong> {form.notes}
            </p>
          ) : null}
          <p>
            <strong>Atendimento:</strong>{" "}
            {form.consultationId ? "vinculado ao atendimento" : "fora de atendimento"}
          </p>
          {form.outsideEncounterReason ? (
            <p>
              <strong>Motivo fora de atendimento:</strong> {form.outsideEncounterReason}
            </p>
          ) : null}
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

function emptyMedication(): PrescriptionMedication {
  return {
    medicationName: "",
    dosage: "",
    route: "",
    frequency: "",
    duration: "",
    quantity: "",
    instructions: "",
  };
}

function createMedicationKeys(count: number): string[] {
  return Array.from({ length: count }, () => crypto.randomUUID());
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
): CreatePrescriptionInput | null {
  if (!isRecord(value) || !Array.isArray(value.medications) || value.medications.length === 0) {
    return null;
  }
  const medications = value.medications
    .map((item) => restoreMedication(item))
    .filter((item): item is PrescriptionMedication => Boolean(item));
  if (medications.length !== value.medications.length) {
    return null;
  }
  return {
    requestId: typeof value.requestId === "string" ? value.requestId : crypto.randomUUID(),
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

function restoreMedication(value: unknown): PrescriptionMedication | null {
  if (!isRecord(value)) {
    return null;
  }
  const { medicationName, dosage, route, frequency, duration, quantity, instructions } = value;
  if (
    typeof medicationName !== "string" ||
    typeof dosage !== "string" ||
    typeof route !== "string" ||
    typeof frequency !== "string" ||
    typeof duration !== "string" ||
    typeof quantity !== "string" ||
    typeof instructions !== "string"
  ) {
    return null;
  }
  return { medicationName, dosage, route, frequency, duration, quantity, instructions };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
