import { useLayoutEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  collectReviewWarnings,
  confirmPurposeReview,
  preparePurposeReview,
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
  const verify = (reviewed: string) => {
    if (latest.current !== reviewed)
      throw new Error("O formulário ou a conferência mudou. Revise novamente.");
    verifyTarget();
  };
  const frozenCommand = useRef<ConfirmDocumentReview | null>(null);
  const [decisionLocked, setDecisionLocked] = useState(false);
  const [warningAck, setWarningAck] = useState(false);
  const [warningReason, setWarningReason] = useState("");
  const prepare = useMutation({
    mutationFn: async (reviewed: { key: string; token: string }): Promise<Prepared> => {
      const review = await preparePurposeReview({
        target,
        reuseSource,
        content,
        options,
        subject,
        patientId: editor.patientId,
        needsCompanion,
        verify: () => verify(reviewed.key),
        scopeForReview: () => draft.scopeForReview(editor, reviewed.token),
        assertPreparedReview: (scope) => draft.assertPreparedReview(editor, reviewed.token, scope),
        prepare: prepareDocumentReview,
      });
      return { ...reviewed, review, requestId: crypto.randomUUID() };
    },
  });
  const prepared = prepare.data;
  const warnings = collectReviewWarnings(prepared?.review);
  const commit = useMutation({
    mutationFn: async (entry: Prepared) => {
      const result = await confirmPurposeReview({
        review: entry.review,
        requestId: entry.requestId,
        target,
        warnings,
        warningAck,
        warningReason,
        amendmentReason: options.amendmentReason,
        frozenCommand: frozenCommand.current,
        freezeCommand: (command) => {
          frozenCommand.current = command;
          setDecisionLocked(true);
        },
        verify: () => verify(entry.key),
        assertPreparedReview: (scope) => draft.assertPreparedReview(editor, entry.token, scope),
        confirm: confirmDocumentReview,
      });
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
