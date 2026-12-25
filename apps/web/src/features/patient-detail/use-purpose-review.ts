import { useLayoutEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  reviewLayoutRequest,
  reviewIdentityCheck,
  assertPreparedIdentity,
  assertReviewedReuse,
  type DocumentReviewSubject,
  type ReviewOptions,
} from "@pluma/client-runtime/document-review-ui";
import type { DocumentContent } from "@pluma/contracts/clinical/document-purpose";
import type {
  DocumentReviewResult,
  DocumentReuseSource,
  DocumentTarget,
  ConfirmDocumentReviewResult,
  ConfirmDocumentReview,
} from "@pluma/contracts/clinical/document-review";
import { stableJsonStringify } from "@pluma/shared/json";
import { confirmDocumentReview, prepareDocumentReview } from "../../lib/api";
import type { useClinicalFormDraft } from "./use-clinical-form-draft";

type Draft = Pick<
  ReturnType<typeof useClinicalFormDraft>,
  "token" | "scopeForReview" | "assertPreparedReview"
>;
type Editor = { patientId: string; consultationId: string | null };
type Prepared = { key: string; token: string; requestId: string; review: DocumentReviewResult };
export function usePurposeReview({
  draft,
  editor,
  target,
  reuseSource,
  content,
  options,
  subject,
  needsCompanion = false,
  verifyTarget,
  onConfirmed,
}: {
  draft: Draft;
  editor: Editor;
  target: DocumentTarget | null;
  reuseSource?: DocumentReuseSource;
  content: DocumentContent;
  options: ReviewOptions;
  subject: DocumentReviewSubject;
  needsCompanion?: boolean;
  verifyTarget: () => void;
  onConfirmed: (
    token: string,
    revision: string | null,
    result: ConfirmDocumentReviewResult,
  ) => Promise<void>;
}) {
  const key = stableJsonStringify({
    token: draft.token,
    editor,
    target,
    content,
    options,
    subject,
  });
  const latest = useRef<string | null>(null);
  useLayoutEffect(() => {
    latest.current = key;
    return () => {
      latest.current = null;
    };
  }, [key]);
  const assertIntent = (reviewed: string) => {
    if (latest.current !== reviewed)
      throw new Error("O formulário ou a conferência mudou. Revise novamente.");
  };
  const frozenCommand = useRef<ConfirmDocumentReview | null>(null);
  const [decisionLocked, setDecisionLocked] = useState(false);
  const [warningAck, setWarningAck] = useState(false);
  const [warningReason, setWarningReason] = useState("");
  const prepare = useMutation({
    mutationFn: async (reviewed: { key: string; token: string }): Promise<Prepared> => {
      assertIntent(reviewed.key);
      verifyTarget();
      if (!target) throw new Error("Reabra o documento para confirmar sua revisão de origem.");
      if (target.operation !== "create" && options.amendmentReason.trim().length < 5)
        throw new Error("Informe o motivo da alteração.");
      const identityCheck = reviewIdentityCheck(options, subject, needsCompanion);
      const editorScope = await draft.scopeForReview(editor, reviewed.token);
      assertIntent(reviewed.key);
      verifyTarget();
      draft.assertPreparedReview(editor, reviewed.token, editorScope);
      const review = await prepareDocumentReview({
        target,
        ...(reuseSource && { reuseSource }),
        editorScope,
        mode: options.mode,
        content,
        ...(identityCheck && { identityCheck }),
        ...reviewLayoutRequest(options),
      });
      assertIntent(reviewed.key);
      draft.assertPreparedReview(editor, reviewed.token, editorScope);
      assertReviewedReuse(review.snapshot.reuseSource, reuseSource);
      if (
        review.snapshot.kind !== content.kind ||
        review.snapshot.mode !== options.mode ||
        stableJsonStringify(review.snapshot.target) !== stableJsonStringify(target) ||
        stableJsonStringify(review.snapshot.editorScope) !== stableJsonStringify(editorScope)
      )
        throw new Error("A revisão retornada não corresponde ao documento solicitado.");
      assertPreparedIdentity(review, subject, identityCheck, editor.patientId, options.layout);
      return { ...reviewed, review, requestId: crypto.randomUUID() };
    },
  });
  const prepared = prepare.data;
  const warnings = [
    ...new Set(
      prepared?.review.issues
        .filter((item) => item.severity === "warning")
        .map((item) => item.message) ?? [],
    ),
  ];
  const commit = useMutation({
    mutationFn: async (entry: Prepared) => {
      assertIntent(entry.key);
      verifyTarget();
      const { review } = entry;
      if (review.status !== "reviewable")
        throw new Error("A revisão não permite confirmar este documento.");
      draft.assertPreparedReview(editor, entry.token, review.snapshot.editorScope);
      const nextCommand: ConfirmDocumentReview = {
        kind: review.snapshot.kind,
        reviewId: review.reviewId,
        requestId: entry.requestId,
        approved: true as const,
        ...(warnings.length && {
          warningOverride: {
            acknowledged: true as const,
            reviewedWarnings: warnings,
            reason: warningReason.trim(),
          },
        }),
        ...(target?.operation !== "create" && { amendmentReason: options.amendmentReason.trim() }),
      };
      if (!frozenCommand.current) {
        if (warnings.length && (!warningAck || warningReason.trim().length < 5))
          throw new Error("Confirme os alertas e a decisão clínica.");
        frozenCommand.current = nextCommand;
        setDecisionLocked(true);
      }
      const command = frozenCommand.current;
      if (command.requestId !== entry.requestId || command.reviewId !== review.reviewId)
        throw new Error("Prepare uma nova revisão do documento.");
      const result = await confirmDocumentReview(command);
      if (result.kind !== review.snapshot.kind)
        throw new Error("Resposta da revisão não corresponde ao documento.");
      return { entry, result };
    },
    onSuccess: async ({ entry, result }) => {
      const scope = entry.review.snapshot.editorScope;
      if (latest.current === entry.key)
        await onConfirmed(
          entry.token,
          scope.kind === "active" ? scope.expectedDraftRevision : null,
          result,
        );
      prepare.reset();
    },
  });
  return {
    prepared,
    warnings,
    warningAck,
    warningReason,
    decisionLocked,
    setWarningAck: (value: boolean) => {
      if (!decisionLocked) setWarningAck(value);
    },
    setWarningReason: (value: string) => {
      if (!decisionLocked) setWarningReason(value);
    },
    blocked: !prepared || prepared.key !== key || prepared.review.status !== "reviewable",
    pending: prepare.isPending || commit.isPending,
    error: prepare.error ?? commit.error,
    prepare: () => {
      commit.reset();
      frozenCommand.current = null;
      setDecisionLocked(false);
      setWarningAck(false);
      setWarningReason("");
      prepare.mutate({ key, token: draft.token });
    },
    confirm: () => {
      if (prepared) commit.mutate(prepared);
    },
    cancel: () => {
      prepare.reset();
      commit.reset();
      frozenCommand.current = null;
      setDecisionLocked(false);
    },
  };
}
