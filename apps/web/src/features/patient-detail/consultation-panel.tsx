import {
  clinicalReviewFields,
  clinicalReviewOptions,
  type RxSuggestionContext,
} from "@pluma/client-runtime/rx-library";
import {
  clinicalTemplateFields,
  clinicalTemplateFieldKey,
  readClinicalTemplateField,
  countClinicalTemplateFields,
  hasClinicalTemplatePolicy,
  richTextToPlainText,
} from "@pluma/shared/rich-text";
import { useToast } from "@pluma/ui";
import type { RefObject } from "react";
import { withAsyncCleanup } from "../../lib/async-cleanup";
import { readRichText, toEditorContent } from "../../lib/rich-text";
import {
  getLibraryTemplate,
  listLibraryTemplates,
  recordLibraryTemplateUse,
} from "../../lib/api/library";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  consultationAllowsAi,
  type Consultation,
  type EncounterDraft,
  type RichTextContent,
  type SaveEncounterDraftInput,
} from "@pluma/contracts/consultation";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { ChevronDown, ChevronUp, Save } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useLayoutEffect,
  useImperativeHandle,
  type Ref,
} from "react";
import type { Editor, EditorEvents, JSONContent } from "@tiptap/react";
import type { EncounterRealtimeClient } from "@pluma/client-runtime";
import type { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { ClinicalEditor, flushClinicalEditor } from "../../components/clinical-editor";
import { useConfirmDialog } from "../../components/confirm-dialog";
import {
  ActivityIcon,
  Button,
  Field,
  Input,
  LoadingNotice,
  Panel,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import {
  deleteEncounterDraft,
  type getEncounterDraft,
  clinicalApi,
  completeConsultation,
  getConsultation,
  getSession,
  type listConsultations,
  queryKeys,
  saveEncounterDraft,
  updateConsultation,
} from "../../lib/api";
import { consultationDraftLabel } from "./helpers";
import { scribeSectionBlocks } from "@pluma/client-runtime/acoustic-review";
import { getAccessEpoch } from "../../lib/access-scope";
import { structureClinicalNote } from "../../lib/clinical-note-structuring";
import {
  CLINICAL_TEMPLATE_VARIABLES,
  buildClinicalEditorVariables,
  buildClinicalVariableMap,
  resolveTemplateVariables,
} from "../../lib/template-variables";
import { ClinicalDraftShortcut, ReturnPlanCopy } from "./return-plan-copy";
import { EncounterCompletionReview } from "./encounter-completion-review";
import type { Patient } from "./types";

type DraftStatus = "saved" | "unsaved" | "saving" | "autosaved" | "recovered" | "error";
type DraftSnapshot = Omit<SaveEncounterDraftInput, "expectedRevision">;

type EncounterDraftPersistence = {
  encounterId: string;
  queryClient: ReturnType<typeof useQueryClient>;
  savingRef: RefObject<boolean>;
  editVersionRef: RefObject<number>;
  savedDraftVersionRef: RefObject<number>;
  pendingDraftRef: RefObject<Promise<EncounterDraft> | null>;
  latestDraftRef: RefObject<DraftSnapshot>;
  draftRevisionRef: RefObject<string | null>;
  setDraftStatus: (status: DraftStatus) => void;
  setDraftError: (error: string | null) => void;
};

async function persistEncounterDraft(input: EncounterDraftPersistence): Promise<void> {
  const {
    encounterId,
    queryClient,
    savingRef,
    editVersionRef,
    savedDraftVersionRef,
    pendingDraftRef,
    latestDraftRef,
    draftRevisionRef,
    setDraftStatus,
    setDraftError,
  } = input;

  if (savingRef.current) return;
  if (editVersionRef.current <= savedDraftVersionRef.current) {
    return;
  }
  if (pendingDraftRef.current) {
    await pendingDraftRef.current;
    if (editVersionRef.current > savedDraftVersionRef.current) {
      await persistEncounterDraft(input);
    }
    return;
  }

  const epoch = getAccessEpoch();
  const draftKey = queryKeys.encounterDraft(encounterId);
  const capturedVersion = editVersionRef.current;
  setDraftStatus("saving");
  setDraftError(null);
  const request = saveEncounterDraft(encounterId, {
    ...latestDraftRef.current,
    expectedRevision: draftRevisionRef.current,
  }).then((result) => {
    if (!result.draft) {
      throw new Error("O servidor não devolveu o rascunho salvo.");
    }
    return result.draft;
  });
  pendingDraftRef.current = request;
  await withAsyncCleanup(
    async () => {
      try {
        const saved = await request;
        if (epoch === null || epoch !== getAccessEpoch())
          throw new Error("O acesso ao atendimento mudou.");
        draftRevisionRef.current = saved.revision;
        savedDraftVersionRef.current = capturedVersion;
        queryClient.setQueryData(draftKey, { draft: saved });
        if (editVersionRef.current === capturedVersion) {
          setDraftStatus("autosaved");
        } else {
          setDraftStatus("unsaved");
        }
      } catch (error) {
        setDraftStatus("error");
        setDraftError(errorMessage(error));
        throw error;
      }
    },
    async () => {
      pendingDraftRef.current = null;
    },
  );

  if (editVersionRef.current > savedDraftVersionRef.current) {
    await persistEncounterDraft(input);
  }
}

export interface EncounterNoteActions {
  applyScribe: (proposal: ScribeDraftProposal) => boolean;
  append: (lines: string[]) => boolean;
  insertScore: (summary: string) => boolean;
  canEdit: () => boolean;
  prepareProposals: () => Promise<void>;
}

type CompletionReview = {
  canConfirm: boolean;
  recording: boolean;
  signedDocuments?: readonly { id: string; title: string; signatureLabel: string }[];
  onClose: () => void;
  onEdit: () => void;
};

export function ConsultationPanel({
  encounter,
  patient,
  safetyEntries,
  draftQuery,
  view,
  review,
  onSaved,
  realtime,
  synced,
  canWrite,
  actionsRef,
  onClinicalContextChange,
}: {
  encounter: Consultation;
  patient?: Patient;
  safetyEntries?: readonly PatientSafetyEntry[];
  draftQuery: UseQueryResult<Awaited<ReturnType<typeof getEncounterDraft>>>;
  view: "information" | "evolution" | null;
  review: CompletionReview | null;
  onSaved: () => Promise<void>;
  realtime: EncounterRealtimeClient | undefined;
  synced: boolean;
  canWrite: boolean;
  actionsRef: Ref<EncounterNoteActions>;
  onClinicalContextChange?: (context: RxSuggestionContext) => void;
}) {
  if (!draftQuery.data)
    return view ? (
      <DraftLoadState error={draftQuery.isError} retry={() => void draftQuery.refetch()} />
    ) : null;
  return (
    <EncounterNoteEditor
      key={encounter.id}
      encounter={encounter}
      patient={patient}
      safetyEntries={safetyEntries}
      draftQuery={draftQuery}
      initialDraft={draftQuery.data.draft}
      view={view}
      review={review}
      onSaved={onSaved}
      realtime={realtime}
      synced={synced}
      canWrite={canWrite}
      actionsRef={actionsRef}
      {...(onClinicalContextChange ? { onClinicalContextChange } : {})}
    />
  );
}

function EncounterNoteEditor({
  encounter,
  patient,
  safetyEntries,
  view,
  review,
  onSaved,
  draftQuery,
  initialDraft,
  realtime,
  synced,
  canWrite,
  actionsRef,
  onClinicalContextChange,
}: {
  encounter: Consultation;
  patient: Patient | undefined;
  safetyEntries: readonly PatientSafetyEntry[] | undefined;
  view: "information" | "evolution" | null;
  review: CompletionReview | null;
  onSaved: () => Promise<void>;
  draftQuery: UseQueryResult<Awaited<ReturnType<typeof getEncounterDraft>>>;
  initialDraft: EncounterDraft | null;
  realtime: EncounterRealtimeClient | undefined;
  synced: boolean;
  canWrite: boolean;
  actionsRef: Ref<EncounterNoteActions>;
  onClinicalContextChange?: (context: RxSuggestionContext) => void;
}) {
  const queryClient = useQueryClient();
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { toast } = useToast();
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const [title, setTitle] = useState(initialDraft?.title ?? encounter.title);
  const [date, setDate] = useState(initialDraft?.consultationDate ?? encounter.consultationDate);
  const [clinicalReview, setClinicalReview] = useState<Consultation["clinicalReview"]>(
    initialDraft?.clinicalReview,
  );
  const [reasonForEncounter, setReasonForEncounter] = useState(
    initialDraft?.reasonForEncounter ?? encounter.reasonForEncounter,
  );
  const [assessment, setAssessment] = useState(initialDraft?.assessment ?? encounter.assessment);
  const [plan, setPlan] = useState(initialDraft?.plan ?? encounter.plan);
  const [summaryExpanded, setSummaryExpanded] = useState(true);
  const summaryId = useId();
  const variableContext = patient
    ? {
        patient,
        ...(safetyEntries && { safetyEntries }),
        consultationDate: date || encounter.consultationDate,
        clinician: session.data?.user ?? null,
      }
    : undefined;
  const editorVariables = variableContext
    ? buildClinicalEditorVariables(variableContext)
    : CLINICAL_TEMPLATE_VARIABLES;
  const reasonInput = useRef<HTMLTextAreaElement>(null);
  const assessmentInput = useRef<HTMLTextAreaElement>(null);
  const planInput = useRef<HTMLTextAreaElement>(null);
  const completionFocus = useRef<HTMLTextAreaElement | null>(null);
  const [content, setContent] = useState<RichTextContent>(
    initialDraft?.richTextContentJson ?? encounter.richTextContentJson,
  );
  const [editor, setEditor] = useState<Editor | null>(null);
  useEffect(() => {
    if (!editor) return undefined;
    function reportSoap({ editor: current, transaction }: EditorEvents["transaction"]) {
      if (!transaction.docChanged || transaction.getMeta("preventUpdate") !== false) return;
      const structured = structureClinicalNote(readRichText(transaction.before.toJSON()));
      if (transaction.doc.eq(editorDocument(current, structured))) {
        toast({ title: "Evolução estruturada em SOAP", tone: "success" });
      }
    }
    editor.on("transaction", reportSoap);
    return () => {
      editor.off("transaction", reportSoap);
    };
  }, [editor, toast]);
  const [recoverRichDraft, setRecoverRichDraft] = useState(false);
  const initializedEditor = useRef<Editor | null>(null);
  const [dirty, setDirty] = useState(Boolean(initialDraft));
  const [protectingBeforeLeave, setProtectingBeforeLeave] = useState(false);
  const [draftStatus, setDraftStatus] = useState<DraftStatus>(initialDraft ? "recovered" : "saved");
  const [draftError, setDraftError] = useState<string | null>(null);
  const [editVersion, setEditVersion] = useState(initialDraft ? 1 : 0);
  const draftRevisionRef = useRef<string | null>(initialDraft?.revision ?? null);
  const editVersionRef = useRef(initialDraft ? 1 : 0);
  const savedDraftVersionRef = useRef(initialDraft ? 1 : 0);
  const pendingDraftRef = useRef<Promise<EncounterDraft> | null>(null);
  const savingRef = useRef(false);
  const latestDraftRef = useRef<DraftSnapshot>({
    title,
    consultationDate: date,
    ...(clinicalReview && { clinicalReview }),
    reasonForEncounter,
    assessment,
    plan,
    richTextContentJson: content,
  });
  useLayoutEffect(() => {
    latestDraftRef.current = {
      title,
      consultationDate: date,
      ...(clinicalReview && { clinicalReview }),
      reasonForEncounter,
      assessment,
      plan,
      richTextContentJson: content,
    };
  }, [title, date, clinicalReview, reasonForEncounter, assessment, plan, content]);
  useEffect(() => {
    if (!onClinicalContextChange) return undefined;
    const timer = window.setTimeout(() => {
      onClinicalContextChange({
        title,
        chiefComplaint: reasonForEncounter,
        assessment,
        plan,
        clinicalContext: richTextToPlainText(content),
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [assessment, content, onClinicalContextChange, plan, reasonForEncounter, title]);
  useLayoutEffect(() => {
    if (review || !view || (view === "evolution" && !summaryExpanded) || !completionFocus.current)
      return;
    const input = completionFocus.current;
    completionFocus.current = null;
    input.focus({ preventScroll: true });
    input.scrollIntoView({ block: "center" });
  }, [review, summaryExpanded, view]);

  const saveMutation = useMutation({
    mutationFn: async (complete: boolean) => {
      if (savingRef.current) throw new Error("O salvamento já está em andamento.");
      if (!canWrite) throw new Error("Você não tem permissão para alterar a evolução.");
      if (!editor || !realtime || realtime.getConnectionState() !== "connected")
        throw new Error("Aguarde a reconexão do editor antes de salvar.");
      if (recoverRichDraft) throw new Error("Revise a recuperação do rascunho antes de salvar.");
      const { richTextContentJson: _, ...fields } = latestDraftRef.current;
      if (
        complete &&
        [fields.reasonForEncounter, fields.assessment, fields.plan].some((value) => !value.trim())
      )
        throw new Error("Preencha motivo, avaliação e conduta antes de concluir.");

      savingRef.current = true;
      const epoch = getAccessEpoch();
      const version = editVersionRef.current;
      const reviewedRichContent = readRichText(editor.getJSON());
      const plainText = realtime.doc.getText("note").toString();
      const draftKey = queryKeys.encounterDraft(encounter.id);
      const consultationsKey = queryKeys.consultations(encounter.patientId);
      let finalConsultation: Consultation | null = null;
      await withAsyncCleanup(
        async () => {
          await pendingDraftRef.current;
          if (epoch !== getAccessEpoch() || realtime.getConnectionState() !== "connected")
            throw new Error("O editor perdeu a conexão antes do salvamento.");
          const snapshot = await clinicalApi.commitYjsSnapshot(encounter.id, {
            expectedUpdatedAt: encounter.updatedAt,
          });
          const persistedAfterSnapshot = await getConsultation(encounter.id).then(
            ({ consultation }) => consultation,
            (error: unknown) => {
              if (
                typeof error === "object" &&
                error !== null &&
                "status" in error &&
                error.status === 404
              )
                return null;
              throw error;
            },
          );
          if (epoch !== getAccessEpoch()) throw new Error("O acesso ao atendimento mudou.");
          if (
            !persistedAfterSnapshot ||
            persistedAfterSnapshot.patientId !== encounter.patientId ||
            persistedAfterSnapshot.status !== "in_progress" ||
            persistedAfterSnapshot.yjsSnapshotBlobId !== snapshot.snapshotBlobId ||
            persistedAfterSnapshot.title !== encounter.title ||
            persistedAfterSnapshot.consultationDate !== encounter.consultationDate ||
            clinicalReviewFields.some(
              ([key]) =>
                persistedAfterSnapshot.clinicalReview?.[key] !== encounter.clinicalReview?.[key],
            ) ||
            persistedAfterSnapshot.reasonForEncounter !== encounter.reasonForEncounter ||
            persistedAfterSnapshot.assessment !== encounter.assessment ||
            persistedAfterSnapshot.plan !== encounter.plan
          )
            throw new Error("O atendimento mudou durante o salvamento. Revise e tente novamente.");
          const reviewedContent: RichTextContent = plainText
            ? {
                type: "doc",
                content: [
                  { type: "paragraph", content: [{ type: "text", text: plainText }] },
                  ...(reviewedRichContent.content ?? []),
                ],
              }
            : reviewedRichContent;
          if (
            !editorDocument(editor, persistedAfterSnapshot.richTextContentJson).eq(
              editorDocument(editor, reviewedContent),
            )
          )
            throw new Error(
              "As alterações ainda estão sincronizando. Revise a evolução e salve novamente.",
            );

          const { consultation: saved } = await updateConsultation(encounter.id, {
            ...fields,
            ...(fields.clinicalReview && { clinicalReviewDate: fields.consultationDate }),
            expectedUpdatedAt: persistedAfterSnapshot.updatedAt,
            expectedDraftRevision: draftRevisionRef.current,
          });
          finalConsultation = saved;
          draftRevisionRef.current = null;
          savedDraftVersionRef.current = version;
          queryClient.setQueryData(draftKey, { draft: null });
          if (editVersionRef.current === version) {
            setClinicalReview(undefined);
            setDirty(false);
            setDraftStatus("saved");
            setDraftError(null);
          }
          if (complete) {
            if (
              epoch !== getAccessEpoch() ||
              realtime.getConnectionState() !== "connected" ||
              realtime.doc.getText("note").toString() !== plainText ||
              editVersionRef.current !== version ||
              !editor.state.doc.eq(editorDocument(editor, reviewedRichContent))
            )
              throw new Error("A evolução mudou durante o salvamento. Revise antes de concluir.");
            const { consultation: completed } = await completeConsultation(encounter.id, {
              expectedUpdatedAt: saved.updatedAt,
            });
            finalConsultation = completed;
          }
        },
        async () => {
          savingRef.current = false;
          if (finalConsultation && epoch === getAccessEpoch()) {
            const committed = finalConsultation;
            let updatedInPlace = false;
            queryClient.setQueryData<Awaited<ReturnType<typeof listConsultations>>>(
              consultationsKey,
              (current) => {
                if (!current) return current;
                updatedInPlace = true;
                const replaced = current.consultations.some((item) => item.id === committed.id);
                return {
                  consultations: replaced
                    ? current.consultations.map((item) =>
                        item.id === committed.id ? committed : item,
                      )
                    : [committed, ...current.consultations],
                };
              },
            );
            if (updatedInPlace) {
              if (complete) {
                void Promise.all([
                  queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
                  queryClient.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
                  queryClient.invalidateQueries({
                    queryKey: queryKeys.clinicalSummary(encounter.patientId),
                  }),
                ]);
              }
              return;
            }
          }
          await onSaved();
        },
      );
    },
    onSuccess: (_, complete) => {
      if (complete) review?.onClose();
    },
  });

  const persistDraft = useCallback(() => {
    // The editor coalesces serialization; a draft write must never capture
    // the snapshot from before the last keystrokes.
    const flushed = flushClinicalEditor(editor);
    if (flushed) {
      latestDraftRef.current = { ...latestDraftRef.current, richTextContentJson: flushed };
      setContent(flushed);
    }
    return persistEncounterDraft({
      encounterId: encounter.id,
      queryClient,
      savingRef,
      editVersionRef,
      savedDraftVersionRef,
      pendingDraftRef,
      latestDraftRef,
      draftRevisionRef,
      setDraftStatus,
      setDraftError,
    });
  }, [encounter.id, queryClient, editor]);

  useEffect(() => {
    if (saveMutation.isPending || editVersion <= savedDraftVersionRef.current) {
      return undefined;
    }
    const timeout = window.setTimeout(() => {
      void persistDraft().catch(() => undefined);
    }, 600);
    return () => window.clearTimeout(timeout);
  }, [editVersion, persistDraft, saveMutation.isPending]);

  const canEdit = () =>
    Boolean(
      canWrite &&
      editor &&
      !editor.isDestroyed &&
      realtime?.getConnectionState() === "connected" &&
      !savingRef.current &&
      !recoverRichDraft,
    );
  const append = (lines: string[]) => {
    if (!editor || !canEdit() || !lines.length) return false;
    return editor.commands.insertContentAt(
      editor.state.doc.content.size,
      lines.flatMap((line) =>
        line
          .split(/\r?\n/u)
          .flatMap((text) =>
            text ? [{ type: "paragraph", content: [{ type: "text", text }] }] : [],
          ),
      ),
    );
  };
  useImperativeHandle(actionsRef, () => ({
    canEdit,
    prepareProposals: async () => {
      if (!canEdit()) throw new Error("Aguarde a sincronização da evolução.");
      const epoch = getAccessEpoch();
      await persistDraft();
      if (epoch !== getAccessEpoch() || !canEdit())
        throw new Error("O acesso à evolução mudou. Tente novamente.");
    },
    append,
    insertScore: (summary) => {
      if (!editor || !canEdit() || !summary.trim()) return false;
      // The result is explicitly approved, so this is a clinician edit, not Scribe
      // mutating the fixed content of a semantic template.
      let headingPosition: number | undefined;
      let nextHeading: number | undefined;
      editor.state.doc.forEach((node, offset) => {
        if (node.type.name === "heading") {
          if (headingPosition !== undefined && nextHeading === undefined) nextHeading = offset;
          if (headingPosition === undefined && node.textContent === "Escores e calculadoras")
            headingPosition = offset;
        }
      });
      const paragraph = { type: "paragraph", content: [{ type: "text", text: summary }] };
      return editor.commands.insertContentAt(
        nextHeading ?? editor.state.doc.content.size,
        headingPosition === undefined
          ? [
              {
                type: "heading",
                attrs: { level: 2 },
                content: [{ type: "text", text: "Escores e calculadoras" }],
              },
              paragraph,
            ]
          : [paragraph],
      );
    },
    applyScribe: (proposal) => {
      if (!editor || !canEdit() || (!proposal.fieldReviews && proposal.pendingReview?.length))
        return false;
      const original = readRichText(editor.getJSON());
      const fields = clinicalTemplateFields(original);
      if (countClinicalTemplateFields(original) || hasClinicalTemplatePolicy(original)) {
        const replacements: { from: number; to: number; replacement: JSONContent[] }[] = [];
        editor.state.doc.descendants((node, position) => {
          const field = readClinicalTemplateField(node.toJSON());
          if (!field || fields.filter(({ id }) => id === field.id).length !== 1) return;
          const key = clinicalTemplateFieldKey(field);
          const value = proposal.sections[key]?.trim();
          if (
            !value ||
            (proposal.fieldReviews && proposal.fieldReviews[key]?.status !== "filled") ||
            proposal.pendingReview?.some((item) => item.targetPath === key) ||
            proposal.conflicts.some(({ field: conflict }) => conflict === key)
          )
            return;
          const marks = node.marks.map((mark) => mark.toJSON());
          const replacement = value
            .split(/\r?\n/u)
            .flatMap((text, index): JSONContent[] => [
              ...(index ? [{ type: "hardBreak" }] : []),
              ...(text ? [{ type: "text", text, marks }] : []),
            ]);
          replacements.push({ from: position, to: position + node.nodeSize, replacement });
        });
        if (!replacements.length) return false;
        // Replace individual ranges, not the full Yjs document.
        const transaction = editor.state.tr;
        for (const { from, to, replacement } of replacements.toReversed()) {
          transaction.replaceWith(
            from,
            to,
            replacement.map((node) => editor.schema.nodeFromJSON(node)),
          );
        }
        editor.view.dispatch(transaction);
        return true;
      }
      // A semantic proposal that has no remaining matching fields is stale, not a free-text note.
      if (Object.keys(proposal.sections).some((key) => / \[campo:[0-9a-f-]{36}\]$/iu.test(key)))
        return false;
      const blocks = scribeSectionBlocks(proposal, {
        motivo: reasonForEncounter,
        avaliação: assessment,
        conduta: plan,
        evolução: [editor.getText(), realtime?.doc.getText("note").toString()]
          .filter(Boolean)
          .join("\n"),
      });
      if (!blocks.length) return false;
      return editor.commands.insertContentAt(
        editor.state.doc.content.size,
        blocks.flatMap(({ title: titleLocal, paragraphs }) => {
          const nodes: JSONContent[] = [
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: titleLocal }] },
          ];
          return nodes.concat(
            paragraphs.map((text) => ({
              type: "paragraph",
              content: [{ type: "text", text }],
            })),
          );
        }),
      );
    },
  }));

  useEffect(() => {
    const save = () => {
      if (view !== null && canWrite && !saveMutation.isPending && (dirty || synced)) {
        saveMutation.mutate(false);
      }
    };
    document.addEventListener("pluma-save-consultation", save);
    return () => document.removeEventListener("pluma-save-consultation", save);
  }, [canWrite, dirty, synced, saveMutation, view]);

  const hasUnprotectedChanges = () =>
    editVersionRef.current > savedDraftVersionRef.current || pendingDraftRef.current !== null;
  useBlocker({
    shouldBlockFn: async () => {
      if (savingRef.current) return true;
      if (!hasUnprotectedChanges()) {
        return false;
      }
      setProtectingBeforeLeave(true);
      const blocked = await persistDraft().then(
        () => false,
        () => true,
      );
      setProtectingBeforeLeave(false);
      return blocked;
    },
    enableBeforeUnload: hasUnprotectedChanges,
  });

  const markDirty = () => {
    const version = editVersionRef.current + 1;
    editVersionRef.current = version;
    setEditVersion(version);
    setDirty(true);
    setDraftStatus("unsaved");
    setDraftError(null);
  };

  const handleEditorReady = useCallback(
    (next: Editor | null) => {
      setEditor(next);
      if (!next || !canWrite || initializedEditor.current === next) return;
      initializedEditor.current = next;
      const saved = richContentFromConsultation(
        encounter,
        realtime?.doc.getText("note").toString(),
      );
      if (initialDraft) {
        const draft = initialDraft.richTextContentJson;
        const reviewedDraft = editorDocument(next, draft);
        const reviewedSaved = editorDocument(next, saved);
        if (!reviewedDraft.eq(next.state.doc) && !reviewedDraft.eq(reviewedSaved)) {
          if (reviewedSaved.eq(next.state.doc)) next.commands.setContent(reviewedDraft);
          else setRecoverRichDraft(true);
        }
      }
      setContent(readRichText(next.getJSON()));
    },
    [canWrite, encounter, initialDraft, realtime],
  );

  const discardMutation = useMutation({
    mutationFn: async () => {
      savingRef.current = true;
      return withAsyncCleanup(
        async () => {
          await pendingDraftRef.current?.catch(() => undefined);
          const { consultation: saved } = await getConsultation(encounter.id);
          if (saved.patientId !== encounter.patientId)
            throw new Error("Atendimento não encontrado.");
          await deleteEncounterDraft(encounter.id, draftRevisionRef.current);
          return saved;
        },
        async () => {
          savingRef.current = false;
        },
      );
    },
    onSuccess: (saved) => {
      setTitle(saved.title);
      setDate(saved.consultationDate);
      setClinicalReview(undefined);
      setReasonForEncounter(saved.reasonForEncounter);
      setAssessment(saved.assessment);
      setPlan(saved.plan);
      setRecoverRichDraft(false);
      setDirty(false);
      setDraftStatus("saved");
      setDraftError(null);
      draftRevisionRef.current = null;
      editVersionRef.current = 0;
      savedDraftVersionRef.current = 0;
      setEditVersion(0);
      queryClient.setQueryData(queryKeys.encounterDraft(encounter.id), { draft: null });
    },
  });

  const reloadProtectedDraft = async () => {
    const result = await draftQuery.refetch();
    if (result.isError) {
      setDraftStatus("error");
      setDraftError(errorMessage(result.error));
      return;
    }
    const draft = result.data?.draft ?? null;
    if (draft) {
      setTitle(draft.title);
      setDate(draft.consultationDate);
      setClinicalReview(draft.clinicalReview);
      setReasonForEncounter(draft.reasonForEncounter);
      setAssessment(draft.assessment);
      setPlan(draft.plan);
      if (editor)
        editor.commands.setContent(editorDocument(editor, draft.richTextContentJson), {
          emitUpdate: false,
        });
      setContent(draft.richTextContentJson);
      setRecoverRichDraft(false);
      setDirty(true);
      draftRevisionRef.current = draft.revision;
      editVersionRef.current = 1;
      savedDraftVersionRef.current = 1;
      setEditVersion(1);
      setDraftStatus("recovered");
      setDraftError(null);
      return;
    }
    setTitle(encounter.title);
    setDate(encounter.consultationDate);
    setClinicalReview(undefined);
    setReasonForEncounter(encounter.reasonForEncounter);
    setAssessment(encounter.assessment);
    setPlan(encounter.plan);
    setRecoverRichDraft(false);
    setDirty(false);
    draftRevisionRef.current = null;
    editVersionRef.current = 0;
    savedDraftVersionRef.current = 0;
    setEditVersion(0);
    setDraftStatus("saved");
    setDraftError(null);
  };

  if (draftQuery.isPending || draftQuery.isError)
    return view ? (
      <DraftLoadState error={draftQuery.isError} retry={() => void draftQuery.refetch()} />
    ) : null;

  const completionFields = [
    { label: "Motivo", complete: Boolean(reasonForEncounter.trim()), input: reasonInput },
    { label: "Avaliação", complete: Boolean(assessment.trim()), input: assessmentInput },
    { label: "Conduta", complete: Boolean(plan.trim()), input: planInput },
  ];
  const summaryCount = [reasonForEncounter, assessment, plan].filter((value) =>
    value.trim(),
  ).length;
  const canSave =
    canWrite &&
    editor &&
    !editor.isDestroyed &&
    synced &&
    realtime?.getConnectionState() === "connected" &&
    !recoverRichDraft &&
    !saveMutation.isPending &&
    !discardMutation.isPending;
  const notePanel = (
    <Panel className={view ? "min-w-0 text-clinical-text" : "hidden"}>
      <fieldset disabled={!canWrite || discardMutation.isPending} className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h3 className="text-sm font-semibold">Registro do atendimento</h3>
          {view === "evolution" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-1 text-left"
              aria-expanded={summaryExpanded}
              aria-controls={summaryId}
              onClick={() => setSummaryExpanded(!summaryExpanded)}
            >
              <span>Resumo obrigatório ({summaryCount}/3)</span>
              <span className="inline-flex items-center gap-1 text-clinical-muted">
                {summaryExpanded ? "Ocultar" : "Expandir"}
                {summaryExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </span>
            </Button>
          )}
        </div>
        <div
          id={summaryId}
          hidden={view === "evolution" && !summaryExpanded}
          className="grid gap-3 lg:grid-cols-3"
        >
          <Field label="Motivo do atendimento">
            <Textarea
              ref={reasonInput}
              className={view === "evolution" ? "min-h-16!" : "min-h-28"}
              value={reasonForEncounter}
              onChange={(event) => {
                setReasonForEncounter(event.target.value);
                markDirty();
              }}
            />
          </Field>
          <Field label="Avaliação">
            <Textarea
              ref={assessmentInput}
              className={view === "evolution" ? "min-h-16!" : "min-h-28"}
              value={assessment}
              onChange={(event) => {
                setAssessment(event.target.value);
                markDirty();
              }}
            />
          </Field>
          <Field label="Conduta">
            <Textarea
              ref={planInput}
              className={view === "evolution" ? "min-h-16!" : "min-h-28"}
              value={plan}
              onChange={(event) => {
                setPlan(event.target.value);
                markDirty();
              }}
            />
          </Field>
          {canWrite && (
            <>
              <ClinicalDraftShortcut
                encounterId={encounter.id}
                patientId={encounter.patientId}
                visitType={encounter.visitType}
                assessment={assessment}
                plan={plan}
                disabled={saveMutation.isPending}
                change={(field, value) => {
                  if (field === "plan") setPlan(value);
                  else setAssessment(value);
                  markDirty();
                }}
              />
              <ReturnPlanCopy
                key={encounter.id}
                consultationId={encounter.id}
                patientId={encounter.patientId}
                disabled={saveMutation.isPending}
                plan={plan}
                onApply={(value) => {
                  setPlan(value);
                  markDirty();
                }}
              />
            </>
          )}
        </div>
        <div
          hidden={view !== "information"}
          className={view === "information" ? "grid gap-3 sm:grid-cols-[1fr_160px]" : "hidden"}
        >
          <Field label="Título">
            <Input
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                markDirty();
              }}
            />
          </Field>
          <Field label="Data clínica">
            <Input
              value={date}
              type="date"
              lang="pt-BR"
              onChange={(event) => {
                setDate(event.target.value);
                setClinicalReview(undefined);
                markDirty();
              }}
            />
          </Field>
        </div>

        {view === "information" && (
          <div className="grid gap-3 sm:grid-cols-2">
            {clinicalReviewFields.map(([key, label]) => (
              <Field key={key} label={label}>
                <Select
                  value={
                    clinicalReview?.[key] ??
                    (date === encounter.consultationDate
                      ? encounter.clinicalReview?.[key]
                      : undefined) ??
                    "unknown"
                  }
                  onChange={(event) => {
                    const option = clinicalReviewOptions.find(
                      ([value]) => value === event.target.value,
                    );
                    if (option) {
                      setClinicalReview((current) => ({ ...current, [key]: option[0] }));
                      markDirty();
                    }
                  }}
                >
                  {clinicalReviewOptions.map(([value, text]) => (
                    <option key={value} value={value}>
                      {text}
                    </option>
                  ))}
                </Select>
              </Field>
            ))}
          </div>
        )}
        <div hidden={view !== "evolution"}>
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium text-clinical-text">Evolução detalhada</div>
              {view === "evolution" && (
                <ClinicalTemplatePicker
                  editor={editor}
                  disabled={!canWrite || saveMutation.isPending || recoverRichDraft}
                  visitType={encounter.visitType ?? null}
                  context={variableContext}
                  label="Aplicar modelo de evolução"
                  placeholder="Modelo"
                  replacementPrompt="Substituir o conteúdo da evolução por este modelo?"
                />
              )}
            </div>
            {synced && realtime ? (
              <ClinicalEditor
                clinicalShortcuts
                yjsDoc={realtime.doc}
                editable={canWrite}
                allowDictation={consultationAllowsAi(encounter.aiPreference)}
                variables={editorVariables}
                onReady={handleEditorReady}
                onChange={(value) => {
                  latestDraftRef.current = {
                    ...latestDraftRef.current,
                    richTextContentJson: value,
                  };
                  setContent(value);
                }}
                onEdit={(remote) => {
                  if (!remote) markDirty();
                }}
              />
            ) : (
              <LoadingNotice kind="sync" size={22}>
                Sincronizando a evolução...
              </LoadingNotice>
            )}
            {synced && realtime?.getConnectionState() !== "connected" ? (
              <output className="block mt-2 text-sm text-clinical-warning-ink">
                Evolução desconectada. Aguarde a reconexão para salvar no prontuário.
              </output>
            ) : null}
            {recoverRichDraft ? (
              <div className="mt-2 grid gap-2 rounded-md border border-clinical-warning p-3 text-sm">
                <p>Há diferenças entre o rascunho protegido e a evolução compartilhada.</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    onClick={async () => {
                      if (
                        editor &&
                        initialDraft &&
                        (await confirm({
                          title: "Substituir evolução compartilhada?",
                          description:
                            "O conteúdo do rascunho protegido substituirá a evolução atual.",
                          confirmLabel: "Substituir",
                          tone: "danger",
                        })) &&
                        !editor.isDestroyed &&
                        editor.isEditable
                      ) {
                        editor.commands.setContent(
                          editorDocument(editor, initialDraft.richTextContentJson),
                        );
                        setRecoverRichDraft(false);
                      }
                    }}
                  >
                    Recuperar evolução do rascunho
                  </Button>
                  <Button variant="secondary" onClick={() => setRecoverRichDraft(false)}>
                    Usar evolução compartilhada
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {saveMutation.error || discardMutation.error ? (
          <p className="text-sm text-clinical-danger-ink" role="alert">
            {(saveMutation.error ?? discardMutation.error)?.message}
          </p>
        ) : null}
        {draftError ? (
          <div
            className="rounded-md border border-clinical-border bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink"
            role="alert"
          >
            <p>{draftError}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={() => void persistDraft().catch(() => undefined)}
              >
                Tentar proteger novamente
              </Button>
              <Button
                variant="secondary"
                onClick={async () => {
                  if (
                    await confirm({
                      title: "Recarregar versão do servidor?",
                      description:
                        "A versão criptografada mais recente substituirá as alterações atuais.",
                      confirmLabel: "Recarregar versão",
                      tone: "danger",
                    })
                  ) {
                    void reloadProtectedDraft();
                  }
                }}
              >
                Recarregar versão do servidor
              </Button>
            </div>
          </div>
        ) : null}
        <div className="sticky bottom-0 z-[5] flex flex-wrap items-center gap-2 border-t border-clinical-border bg-clinical-surface py-2">
          <Button
            title="Salvar atendimento (Ctrl+S)"
            disabled={!canSave}
            onClick={() => saveMutation.mutate(false)}
          >
            {saveMutation.isPending ? (
              <ActivityIcon kind="upload" size={16} className="text-current" />
            ) : (
              <Save size={16} />
            )}
            {saveMutation.isPending ? "Salvando..." : "Salvar atendimento"}
          </Button>
          <Button
            variant="secondary"
            disabled={!dirty || discardMutation.isPending || saveMutation.isPending || !editor}
            onClick={async () => {
              if (
                await confirm({
                  title: "Descartar rascunho pessoal?",
                  description:
                    "Os campos voltarão ao último salvamento. A evolução compartilhada será preservada.",
                  confirmLabel: "Descartar rascunho",
                  tone: "danger",
                })
              ) {
                discardMutation.mutate();
              }
            }}
          >
            {discardMutation.isPending ? "Descartando..." : "Descartar rascunho pessoal"}
          </Button>
          <output
            className={
              protectingBeforeLeave
                ? "pointer-events-none fixed bottom-4 left-1/2 z-50 inline-flex -translate-x-1/2 items-center gap-2 rounded-md border border-clinical-border bg-clinical-surface px-3 py-2 text-sm text-clinical-text shadow"
                : "inline-flex items-center gap-1.5 text-sm text-clinical-muted"
            }
          >
            {protectingBeforeLeave ? (
              <>
                <ActivityIcon kind="upload" size={16} />
                <span>Salvando rascunho antes de sair...</span>
              </>
            ) : saveMutation.isSuccess &&
              !dirty &&
              draftStatus === "saved" &&
              !saveMutation.isPending ? (
              "Salvo no prontuário"
            ) : (
              <>
                {draftStatus === "saving" ? <ActivityIcon kind="upload" size={14} /> : null}
                <span>{consultationDraftLabel(draftStatus, dirty)}</span>
              </>
            )}
          </output>
        </div>
      </fieldset>
    </Panel>
  );
  return (
    <>
      {notePanel}
      {confirmDialog}
      {review && canWrite && (
        <EncounterCompletionReview
          fields={completionFields}
          signedDocuments={review.signedDocuments}
          canConfirm={Boolean(review.canConfirm && canSave)}
          recording={review.recording}
          pending={saveMutation.isPending && saveMutation.variables}
          error={saveMutation.variables ? saveMutation.error : null}
          onClose={() => {
            if (saveMutation.variables && saveMutation.isError) saveMutation.reset();
            review.onClose();
          }}
          onEdit={() => {
            completionFocus.current =
              completionFields.find(({ complete }) => !complete)?.input.current ?? null;
            setSummaryExpanded(true);
            review.onEdit();
          }}
          onConfirm={() => saveMutation.mutate(true)}
        />
      )}
    </>
  );
}

export function ClinicalTemplatePicker({
  editor,
  context,
  disabled,
  label,
  placeholder,
  replacementPrompt,
  visitType,
}: {
  visitType?: Consultation["visitType"];
  editor: Editor | null;
  context: Parameters<typeof buildClinicalVariableMap>[0] | undefined;
  disabled: boolean;
  label: string;
  placeholder: string;
  replacementPrompt: string;
}) {
  const queryClient = useQueryClient();
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { toast } = useToast();
  const templatesKey = [...queryKeys.clinicalLibraryRoot, "templates"];
  const templates = useQuery({
    queryKey: templatesKey,
    queryFn: () => listLibraryTemplates(),
  });
  const [insertAtCursor, setInsertAtCursor] = useState(false);
  const [specialty, setSpecialty] = useState("");
  const [notice, setNotice] = useState("");
  const live = useRef<string | null>(null);
  const stamp = JSON.stringify([
    context?.patient.id,
    context?.patient.revision.head,
    context?.consultationDate,
    context && buildClinicalVariableMap(context),
    disabled,
    visitType,
  ]);
  useLayoutEffect(() => {
    live.current = stamp;
    return () => {
      live.current = null;
    };
  }, [stamp]);
  const orderedTemplates = templates.data
    ?.filter(
      (item) =>
        !item.purposeTemplate &&
        (!specialty || item.specialty === specialty) &&
        (!item.workflow ||
          (visitType !== undefined &&
            item.workflow.kind !== "exam_request" &&
            (!("visitTypes" in item.workflow) ||
              !item.workflow.visitTypes.length ||
              (!!visitType && item.workflow.visitTypes.includes(visitType))))),
    )
    .toSorted(
      (a, b) =>
        Number(b.isDefault) - Number(a.isDefault) || Number(b.isFavorite) - Number(a.isFavorite),
    );

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {notice && <p role="alert">{notice}</p>}
      <Select
        value={specialty}
        aria-label="Especialidade do modelo"
        onChange={(e) => setSpecialty(e.target.value)}
      >
        <option value="">Todas as especialidades</option>
        {[...new Set(templates.data?.map((t) => t.specialty).filter(Boolean))]
          .toSorted()
          .map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
      </Select>
      <Select
        disabled={disabled || !editor || templates.isPending}
        aria-label={label}
        className="w-auto max-w-full"
        value=""
        onChange={async (event) => {
          const template = templates.data?.find(({ id }) => id === event.target.value);
          if (!template || template.purposeTemplate || !editor || editor.isDestroyed) return;
          const doc = editor.state.doc,
            cursor = editor.state.selection,
            epoch = getAccessEpoch();
          if (epoch === null || !template.contentRevision) return;
          const content = context
            ? resolveTemplateVariables(template.contentJson, buildClinicalVariableMap(context))
            : template.contentJson;
          setNotice("");
          if (
            !(await confirm({
              title:
                !insertAtCursor && !editor.isEmpty
                  ? replacementPrompt
                  : "Conferir conteúdo do modelo",
              description: richTextToPlainText(content) || "Estrutura sem texto clínico.",
              confirmLabel:
                !insertAtCursor && !editor.isEmpty ? "Substituir" : "Aplicar ao rascunho",
              tone: !insertAtCursor && !editor.isEmpty ? "danger" : "primary",
            }))
          )
            return;
          const current = await getLibraryTemplate(template.id).catch((e: unknown) => {
            setNotice(errorMessage(e));
            return null;
          });
          if (!current) return;
          {
            if (
              current.contentRevision !== template.contentRevision ||
              epoch !== getAccessEpoch() ||
              live.current !== stamp ||
              editor.isDestroyed ||
              !editor.isEditable ||
              editor.state.doc !== doc ||
              !editor.state.selection.eq(cursor)
            ) {
              setNotice("O contexto, o modelo ou a evolução mudou. Confira novamente.");
              return;
            }
          }
          const nodes = toEditorContent(content).content;
          const applied = insertAtCursor
            ? nodes?.length &&
              editor.chain().focus().insertContentAt(editor.state.selection.from, nodes).run()
            : editor.commands.setContent(editorDocument(editor, content));
          if (applied) {
            // Emit template replacement/insertion synchronously so controlled
            // parent validation (pending AI fields, save/certify gates) updates
            // immediately instead of waiting for the 250 ms coalesce timer.
            flushClinicalEditor(editor);
            toast({
              title: insertAtCursor ? "Modelo inserido no cursor" : "Modelo aplicado",
              tone: "success",
            });
            void recordLibraryTemplateUse(template.id)
              .then(() => queryClient.invalidateQueries({ queryKey: templatesKey }))
              .catch(() => undefined);
          }
        }}
      >
        <option value="">{placeholder}</option>
        {orderedTemplates?.map((template) => (
          <option key={template.id} value={template.id}>
            {template.isFavorite ? "★ " : ""}
            {template.title}
            {template.isDefault ? " (Padrão)" : ""}
          </option>
        ))}
      </Select>
      <Select
        aria-label="Modo de aplicação do modelo"
        className="w-auto max-w-full"
        disabled={disabled || !editor}
        value={insertAtCursor ? "insert" : "replace"}
        onChange={(event) => setInsertAtCursor(event.target.value === "insert")}
      >
        <option value="replace">Substituir</option>
        <option value="insert">Inserir no cursor</option>
      </Select>
      {confirmDialog}
    </div>
  );
}

function editorDocument(editor: Editor, content: RichTextContent) {
  return content.content?.length
    ? editor.schema.nodeFromJSON(content)
    : (editor.schema.topNodeType.createAndFill() ?? editor.state.doc);
}

function richContentFromConsultation(
  encounter: Consultation,
  plainText: string | undefined,
): RichTextContent {
  const { richTextContentJson } = encounter;
  const [first, ...rest] = richTextContentJson.content ?? [];
  if (
    encounter.yjsSnapshotBlobId &&
    plainText &&
    first &&
    typeof first === "object" &&
    !Array.isArray(first) &&
    first.type === "paragraph" &&
    Array.isArray(first.content) &&
    first.content.length === 1
  ) {
    const [node] = first.content;
    if (
      node &&
      typeof node === "object" &&
      !Array.isArray(node) &&
      node.type === "text" &&
      node.text === plainText
    )
      return { type: "doc", content: rest };
  }
  return richTextContentJson;
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Não foi possível proteger o rascunho. A navegação foi bloqueada.";
}
function DraftLoadState({ error, retry }: { error: boolean; retry: () => void }) {
  return (
    <Panel>
      {error ? (
        <>
          <p className="text-sm text-clinical-danger-ink" role="alert">
            Não foi possível verificar o rascunho criptografado. O editor permanece bloqueado para
            evitar perda de dados.
          </p>
          <Button className="mt-3" variant="secondary" onClick={retry}>
            Tentar novamente
          </Button>
        </>
      ) : (
        <output className="block text-sm text-clinical-muted">
          Recuperando rascunho criptografado...
        </output>
      )}
    </Panel>
  );
}
