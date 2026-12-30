import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import type { Editor } from "@tiptap/react";
import { Sparkles } from "lucide-react";
import { initialReviewOptions } from "@pluma/client-runtime/document-review-ui";
import {
  buildClinicalEditorVariables,
  fillClinicalTemplateField,
} from "@pluma/client-runtime/template-sections";
import type { RichDocumentContent } from "@pluma/contracts/clinical/document-purpose";
import type { DocumentTarget } from "@pluma/contracts/clinical/document-review";
import type { EncounterDocument } from "@pluma/contracts/clinical/encounter-documents";
import { matchesConsultationAiGrant } from "@pluma/contracts/consultation";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import { stableJsonStringify } from "@pluma/shared/json";
import {
  clinicalTemplateFields,
  countClinicalTemplateFields,
  hasClinicalTemplatePolicy,
  richTextToPlainText,
} from "@pluma/shared/rich-text";
import { DropdownMenu, DropdownMenuItem, useToast } from "@pluma/ui";
import { ClinicalEditor, flushClinicalEditor } from "../../components/clinical-editor";
import { ConfirmDialog, useConfirmDialog } from "../../components/confirm-dialog";
import {
  ActivityIcon,
  Button,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { getConsultation, getSession } from "../../lib/api";
import { improveDocumentWithAssistant } from "../../lib/api/assistant";
import { updateEncounterDocument } from "../../lib/api/encounter-documents";
import { ClinicalTemplatePicker } from "./consultation-panel";
import { CanonicalDocumentReview } from "./document-review-ui";
import { EmissionReviewDialog } from "./emission-review-dialog";
import { SelectedDocumentRevisionHistory } from "./revision-history";
import type { Patient } from "./types";
import { useEncounterDocumentReviewAdapter } from "./typed-additional-document";
import { usePurposeReview } from "./use-purpose-review";

function docFromPlainText(text: string): EncounterDocument["contentJson"] {
  const paragraphs = text
    .split(/\n{2,}/u)
    .map((block) => block.trim())
    .filter(Boolean);
  return {
    type: "doc",
    content: paragraphs.length
      ? paragraphs.map((paragraph) => ({
          type: "paragraph",
          content: [{ type: "text", text: paragraph }],
        }))
      : [{ type: "paragraph" }],
  };
}

export function AdditionalDocument({
  consultationId,
  aiAllowed,
  aiChoiceAt,
  consultationDate,
  patient,
  safetyEntries,
  clinician,
  document,
  canWrite,
  onDirty,
  onBusy,
  prepareContext,
  onSaved,
  onTrash,
}: {
  consultationId: string;
  aiAllowed: boolean;
  aiChoiceAt: string | null;
  consultationDate: string;
  patient: Patient;
  safetyEntries: readonly PatientSafetyEntry[];
  clinician: Awaited<ReturnType<typeof getSession>>["user"];
  document: EncounterDocument;
  canWrite: boolean;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  prepareContext?: () => Promise<void>;
  onSaved: () => Promise<void>;
  onTrash: () => void;
}) {
  const [snapshot, setSnapshot] = useState(document);
  const [approvalReason, setApprovalReason] = useState("");
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { toast } = useToast();
  const [title, setTitle] = useState(document.title);
  const [content, setContent] = useState(document.contentJson);
  const [editor, setEditor] = useState<Editor | null>(null);
  const variableContext = { patient, safetyEntries, consultationDate, clinician };
  const editorVariables = buildClinicalEditorVariables(variableContext);
  const [renaming, setRenaming] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [assistOpen, setAssistOpen] = useState(false);
  const [assistInstruction, setAssistInstruction] = useState("");
  const allFields = clinicalTemplateFields(content);
  const pendingFields = countClinicalTemplateFields(content);
  const fieldsOnlyTemplate = Boolean(snapshot.templateId) || hasClinicalTemplatePolicy(content);
  const fields = allFields.filter(
    (field) => allFields.filter(({ id }) => id === field.id).length === 1,
  );
  const [fieldId, setFieldId] = useState("");
  const selectedField = fields.find((field) => field.id === fieldId);
  const assist = useMutation({
    mutationFn: async ({
      source,
      field,
      choiceAt,
    }: {
      source: EncounterDocument["contentJson"];
      choiceAt: string | null;
      field?: typeof selectedField;
    }) => {
      if (!aiAllowed) throw new Error("Este atendimento está no modo sem IA.");
      await prepareContext?.();
      return improveDocumentWithAssistant({
        consultationId,
        expectedAiChoiceAt: choiceAt,
        documentTitle: title.trim() || snapshot.title,
        currentText: richTextToPlainText(source),
        instruction: field ? field.instruction : assistInstruction.trim(),
        ...(field && {
          templateField: {
            label: field.label,
            instruction: field.instruction,
            ...(field.kind && { kind: field.kind }),
          },
        }),
        effort: "medium",
      });
    },
  });
  const proposal =
    aiAllowed &&
    assist.variables?.choiceAt === aiChoiceAt &&
    assist.variables.source === content &&
    assist.variables.field?.id === selectedField?.id
      ? assist.data
      : undefined;
  const applyEpoch = useRef<object | null>(null);
  useLayoutEffect(() => {
    applyEpoch.current = {
      content,
      fieldId,
      aiAllowed,
      aiChoiceAt,
      proposal,
      snapshot,
      revision: document.updatedAt,
    };
    return () => {
      applyEpoch.current = null;
    };
  }, [content, fieldId, aiAllowed, aiChoiceAt, proposal, snapshot, document.updatedAt]);
  const reviewContent: RichDocumentContent = {
    kind: "encounterDocument",
    purpose: { kind: "internal_record" },
    title: title.trim(),
    documentKind: snapshot.kind,
    templateId: snapshot.templateId,
    contentJson: content,
  };
  const { draft: reviewDraft, verifyTarget: verifyDocumentRevision } =
    useEncounterDocumentReviewAdapter(
      patient.id,
      consultationId,
      snapshot,
      stableJsonStringify(reviewContent),
    );
  const reviewTarget: DocumentTarget | null = snapshot.sourceHead
    ? {
        operation: snapshot.certification ? "amend" : "certify",
        id: snapshot.id,
        expectedUpdatedAt: snapshot.updatedAt,
        expectedSourceHead: snapshot.sourceHead,
      }
    : null;
  const review = usePurposeReview({
    draft: reviewDraft,
    editor: { patientId: patient.id, consultationId },
    target: reviewTarget,
    content: reviewContent,
    options: { ...initialReviewOptions(), amendmentReason: approvalReason },
    subject: { name: patient.fullName, cpf: patient.documentId, sourceHead: patient.revision.head },
    verifyTarget: verifyDocumentRevision,
    onConfirmed: async (_token, _revision, result) => {
      if (result.kind !== "encounterDocument")
        throw new Error("Resposta não corresponde ao documento.");
      const saved = result.entity;
      setSnapshot(saved);
      setApprovalReason("");
      setContent(saved.contentJson);
      setTitle(saved.title);
      setDirty(false);
      setRenaming(false);
      await onSaved();
      toast({ title: "Versão interna aprovada", tone: "success" });
    },
  });
  useEffect(() => {
    onBusy(review.pending);
    return () => onBusy(false);
  }, [review.pending, onBusy]);
  const save = useMutation({
    mutationFn: ({ contentJson }: { contentJson: EncounterDocument["contentJson"] }) => {
      verifyDocumentRevision();
      return updateEncounterDocument(consultationId, document.id, {
        title: title.trim(),
        contentJson,
        expectedUpdatedAt: snapshot.updatedAt,
        purpose: { kind: "internal_record" },
      });
    },
    onMutate: () => {
      onBusy(true);
    },
    onSuccess: async ({ document: saved }) => {
      toast({
        title: saved.title === snapshot.title ? "Documento salvo" : "Documento renomeado",
        tone: "success",
      });
      setSnapshot(saved);
      setApprovalReason("");
      setContent(saved.contentJson);
      setTitle(saved.title);
      setDirty(false);
      setRenaming(false);
      await onSaved();
    },
    onSettled: () => {
      onBusy(false);
    },
  });
  const canSave =
    canWrite && !snapshot.certification && dirty && Boolean(title.trim()) && !save.isPending;
  const { mutate: saveMutate } = save;
  const saveDocument = useCallback(() => {
    // Flush coalesced editor serialization so Ctrl+S (no blur) saves the
    // latest revision, not the snapshot from before the last keystrokes.
    const flushed = flushClinicalEditor(editor);
    if (flushed) setContent(flushed);
    saveMutate({ contentJson: flushed ?? content });
  }, [content, editor, saveMutate]);
  useEffect(() => {
    const saveActiveDocument = () => {
      if (canSave) saveDocument();
    };
    globalThis.document.addEventListener("pluma-save-consultation", saveActiveDocument);
    return () =>
      globalThis.document.removeEventListener("pluma-save-consultation", saveActiveDocument);
  }, [canSave, saveDocument]);

  const markDirty = () => {
    setDirty(true);
    onDirty(true);
  };
  const reload = () => {
    setSnapshot(document);
    setContent(document.contentJson);
    setTitle(document.title);
    setDirty(false);
    onDirty(false);
    save.reset();
  };
  const blocker = useBlocker({
    shouldBlockFn: () => save.isPending || review.pending || dirty,
    enableBeforeUnload: dirty || save.isPending || review.pending,
    withResolver: true,
  });
  return (
    <Panel className="min-w-0 text-clinical-text">
      <SectionHeader
        title={snapshot.title}
        action={
          canWrite && (
            <DropdownMenu
              align="end"
              label="Ações do documento"
              trigger="Ações do documento"
              triggerClassName="min-h-11 px-2 text-sm hover:bg-clinical-surface-subtle"
            >
              <DropdownMenuItem disabled={save.isPending} onClick={() => setRenaming(true)}>
                Renomear
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={save.isPending || Boolean(snapshot.certification)}
                onClick={async () => {
                  if (
                    await confirm({
                      title: "Enviar documento para a lixeira?",
                      description: `Você poderá restaurar "${snapshot.title}" na lixeira de documentos.`,
                      confirmLabel: "Enviar para lixeira",
                      tone: "danger",
                    })
                  )
                    onTrash();
                }}
              >
                Enviar para lixeira
              </DropdownMenuItem>
            </DropdownMenu>
          )
        }
      />

      {confirmDialog}
      <ConfirmDialog
        open={blocker.status === "blocked"}
        title="Sair sem salvar?"
        description="As alterações deste documento ainda não foram salvas."
        confirmLabel="Sair sem salvar"
        tone="danger"
        pending={save.isPending}
        onConfirm={() => {
          if (!save.isPending) blocker.proceed?.();
        }}
        onCancel={() => blocker.reset?.()}
      />

      {renaming && (
        <Field label="Título do documento">
          <Input
            data-dialog-initial-focus
            value={title}
            maxLength={200}
            disabled={save.isPending}
            onChange={(event) => {
              setTitle(event.target.value);
              markDirty();
            }}
          />
        </Field>
      )}
      {canWrite && (
        <div className="mb-2">
          <ClinicalTemplatePicker
            editor={editor}
            context={variableContext}
            disabled={save.isPending}
            label="Aplicar modelo"
            placeholder="Aplicar modelo"
            replacementPrompt="Substituir o conteúdo do documento por este modelo?"
          />
        </div>
      )}
      <ClinicalEditor
        value={content}
        editable={canWrite && !save.isPending}
        allowDictation={aiAllowed}
        variables={editorVariables}
        ariaLabel={snapshot.title}
        onReady={setEditor}
        onChange={(value) => setContent(value)}
        onEdit={() => {
          markDirty();
          if (!richTextToPlainText(content).trim()) flushClinicalEditor(editor);
        }}
      />

      {save.error && (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {save.error.message}
        </p>
      )}
      {snapshot.updatedAt !== document.updatedAt && (
        <output className="block text-sm">
          Disponível uma versão mais recente deste documento.
        </output>
      )}
      {canWrite && (
        <div className="mt-2 flex flex-wrap gap-2">
          {!snapshot.certification && (
            <Button disabled={!canSave} onClick={() => saveDocument()}>
              {save.isPending ? (
                <>
                  <ActivityIcon kind="upload" size={16} className="text-current" />
                  <span>Salvando...</span>
                </>
              ) : (
                "Salvar documento"
              )}
            </Button>
          )}
          <div className="grid w-full gap-2">
            <p className="text-sm text-clinical-muted">
              {snapshot.certification
                ? `Versão aprovada ${snapshot.certification.version}. Alterações geram adendo, sem substituir a versão anterior.`
                : "Rascunho compartilhado. A aprovação registra a versão no prontuário interno; não autoriza emissão de documento médico externo."}
            </p>
            <Field
              label={
                snapshot.certification ? "Justificativa do adendo" : "Justificativa da aprovação"
              }
            >
              <Textarea
                value={approvalReason}
                maxLength={500}
                onChange={(e) => setApprovalReason(e.target.value)}
              />
            </Field>
            <Button
              disabled={
                save.isPending ||
                review.pending ||
                !reviewTarget ||
                !title.trim() ||
                !richTextToPlainText(content).trim() ||
                pendingFields > 0 ||
                approvalReason.trim().length < 5 ||
                (Boolean(snapshot.certification) && !dirty)
              }
              onClick={() => {
                const flushed = flushClinicalEditor(editor);
                if (flushed && stableJsonStringify(flushed) !== stableJsonStringify(content)) {
                  setContent(flushed);
                  toast({
                    title: "Edição atualizada. Revise novamente o conteúdo.",
                    tone: "warning",
                  });
                  return;
                }
                review.prepare();
              }}
            >
              {snapshot.certification ? "Aprovar adendo" : "Aprovar versão final"}
            </Button>
          </div>
          {pendingFields > 0 && (
            <p className="text-sm text-clinical-muted">
              Preencha ou remova os campos IA pendentes antes de aprovar o documento.
            </p>
          )}
          {aiAllowed && (fields.length > 0 || !fieldsOnlyTemplate) && (
            <Button
              type="button"
              variant="secondary"
              disabled={save.isPending}
              onClick={() => {
                setAssistOpen(!assistOpen);
                assist.reset();
              }}
            >
              <Sparkles size={15} />{" "}
              {assistOpen
                ? "Fechar revisão IA"
                : fields.length
                  ? "Preencher campo com IA"
                  : "Revisar redação com IA"}
            </Button>
          )}
          {(dirty || snapshot.updatedAt !== document.updatedAt) && (
            <Button variant="secondary" disabled={save.isPending} onClick={reload}>
              Recarregar versão salva
            </Button>
          )}
        </div>
      )}
      {review.error && (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {review.error.message}
        </p>
      )}
      {review.prepared && (
        <EmissionReviewDialog
          title="Revisar versão interna"
          patient={patient}
          pending={review.pending}
          blocked={review.blocked}
          error={review.error}
          warnings={review.warnings}
          decisionLocked={review.decisionLocked}
          acknowledged={review.warningAck}
          acknowledgementReason={review.warningReason}
          onAcknowledged={review.setWarningAck}
          onAcknowledgementReason={review.setWarningReason}
          confirmLabel={snapshot.certification ? "Confirmar adendo" : "Confirmar versão final"}
          onCancel={review.cancel}
          onConfirm={review.confirm}
        >
          <CanonicalDocumentReview review={review.prepared.review} />
        </EmissionReviewDialog>
      )}

      {canWrite && aiAllowed && assistOpen && (fields.length > 0 || !fieldsOnlyTemplate) && (
        <div className="mt-3 grid gap-3 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3">
          {fields.length ? (
            <Field label="Campo a preencher">
              <Select
                value={fieldId}
                onChange={(event) => {
                  setFieldId(event.target.value);
                  assist.reset();
                }}
              >
                <option value="">Selecione o campo</option>
                {fields.map((field) => (
                  <option key={field.id} value={field.id}>
                    {field.label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Instrução de revisão (somente proposta; exige aprovação manual)">
              <Textarea
                value={assistInstruction}
                maxLength={1000}
                placeholder="Ex.: Organizar em parágrafos objetivos sem alterar fatos clínicos."
                onChange={(event) => setAssistInstruction(event.target.value)}
              />
            </Field>
          )}
          {selectedField && (
            <p className="text-sm text-clinical-muted">{selectedField.instruction}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={
                assist.isPending ||
                (fields.length
                  ? !selectedField
                  : !assistInstruction.trim() || !richTextToPlainText(content).trim())
              }
              onClick={() =>
                assist.mutate({
                  choiceAt: aiChoiceAt,
                  source: flushClinicalEditor(editor) ?? content,
                  ...(selectedField && { field: selectedField }),
                })
              }
            >
              {assist.isPending ? (
                <>
                  <ActivityIcon kind="edit" size={16} />
                  <span>Gerando proposta...</span>
                </>
              ) : (
                "Gerar proposta"
              )}
            </Button>
          </div>
          {assist.error && (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              {assist.error.message}
            </p>
          )}
          {proposal && (
            <div className="grid gap-2 rounded-lg border border-clinical-border bg-clinical-surface p-3 text-sm">
              <p className="font-semibold">Proposta para revisão clínica</p>
              <p className="text-clinical-muted">{proposal.summary}</p>
              {proposal.fieldStatus && proposal.fieldStatus !== "filled" ? (
                <p className="text-sm text-clinical-muted">
                  Campo mantido pendente: revise a informação clínica antes de preencher.
                </p>
              ) : (
                <p className="whitespace-pre-wrap">{proposal.proposedText}</p>
              )}
              {proposal.citations.map((citation) => (
                <p
                  key={citation.sourceKind + citation.sourceId + citation.excerpt}
                  className="text-xs text-clinical-muted"
                >
                  {citation.title}: {citation.excerpt}
                </p>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={Boolean(selectedField && proposal.fieldStatus !== "filled")}
                  onClick={async () => {
                    if (selectedField && proposal.fieldStatus !== "filled") return;
                    const epoch = applyEpoch.current;
                    const current = await getConsultation(consultationId).catch(() => undefined);
                    if (
                      !current ||
                      current.consultation.patientId !== patient.id ||
                      !matchesConsultationAiGrant(
                        current.consultation,
                        assist.variables?.choiceAt,
                      ) ||
                      epoch !== applyEpoch.current ||
                      flushClinicalEditor(editor)
                    ) {
                      toast({
                        title:
                          "Não foi possível confirmar a proposta para este atendimento. Gere uma nova proposta.",
                        tone: "warning",
                      });
                      return;
                    }
                    const updated = selectedField
                      ? fillClinicalTemplateField(content, selectedField.id, proposal.proposedText)
                      : docFromPlainText(proposal.proposedText);
                    if (!updated) return;
                    setContent(updated);
                    markDirty();
                    assist.reset();
                    setAssistOpen(false);
                  }}
                >
                  {selectedField ? "Aplicar somente neste campo" : "Aplicar no editor"}
                </Button>
                <Button type="button" variant="secondary" onClick={() => assist.reset()}>
                  Descartar proposta
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      <SelectedDocumentRevisionHistory
        key={snapshot.id}
        documentId={snapshot.id}
        sourceHead={document.sourceHead ?? snapshot.sourceHead}
      />
    </Panel>
  );
}
