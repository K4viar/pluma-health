import { useLayoutEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Schema } from "effect";
import {
  collectReviewWarnings,
  confirmPurposeReview,
  preparePurposeReview,
  type ReviewOptions,
} from "@pluma/client-runtime/document-review-ui";
import {
  documentContentSchema,
  type DocumentContent,
} from "@pluma/contracts/clinical/document-purpose";
import type {
  ConfirmDocumentReviewResult,
  ConfirmDocumentReview,
  DocumentReviewResult,
  DocumentReuseSource,
  DocumentTarget,
  EditorScope,
} from "@pluma/contracts/clinical/document-review";
import { stableJsonStringify } from "@pluma/shared/json";
import { formatUserError } from "@pluma/shared/errors";
import { EmissionReviewStep } from "./document-review-ui";
import type { PatientPanelProps } from "./types";

type DraftAdapter = {
  token: string;
  scopeForReview: (token: string) => Promise<EditorScope>;
  assertPreparedReview: (token: string, scope: EditorScope) => void;
  consumed: (token: string) => boolean;
};
type Prepared = { key: string; token: string; requestId: string; review: DocumentReviewResult };
export function usePurposeReview({
  props,
  draft,
  target,
  reuseSource,
  content,
  options,
  needsCompanion = false,
  verifyTarget,
  onSaved,
}: {
  props: PatientPanelProps;
  draft: DraftAdapter;
  target: DocumentTarget | null;
  reuseSource?: DocumentReuseSource;
  content: DocumentContent | null;
  options: ReviewOptions;
  needsCompanion?: boolean;
  verifyTarget: () => void;
  onSaved: (result: ConfirmDocumentReviewResult) => Promise<void>;
}) {
  const { hub, patient } = props;
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const key = stableJsonStringify({ token: draft.token, target, content, options, subject });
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
  const [ack, setAck] = useState(false);
  const [reason, setReason] = useState("");
  const prepare = useMutation({
    mutationFn: async (reviewed: { key: string; token: string }): Promise<Prepared> => {
      verify(reviewed.key);
      if (!target || !content) throw new Error("Confira o conteúdo e a revisão do documento.");
      const decoded = Schema.decodeUnknownResult(documentContentSchema, {
        onExcessProperty: "error",
      })(content);
      if (decoded._tag === "Failure")
        throw new Error("Confira as datas, os períodos e os campos do documento.");
      const review = await preparePurposeReview({
        target,
        reuseSource,
        content: decoded.success,
        options,
        subject,
        patientId: patient.id,
        needsCompanion,
        verify: () => verify(reviewed.key),
        scopeForReview: () => draft.scopeForReview(reviewed.token),
        assertPreparedReview: (scope) => draft.assertPreparedReview(reviewed.token, scope),
        prepare: (request) => hub.documents.prepareDocumentReview(request),
        missingTargetMessage: "Confira o conteúdo e a revisão do documento.",
      });
      return { ...reviewed, requestId: hub.newRequestId(), review };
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
        warningAck: ack,
        warningReason: reason,
        amendmentReason: options.amendmentReason,
        frozenCommand: frozenCommand.current,
        freezeCommand: (command) => {
          frozenCommand.current = command;
          setDecisionLocked(true);
        },
        verify: () => verify(entry.key),
        assertPreparedReview: (scope) => draft.assertPreparedReview(entry.token, scope),
        confirm: (command) => hub.documents.confirmDocumentReview(command),
      });
      return { entry, result };
    },
    onSuccess: async ({ entry, result }) => {
      if (latest.current === entry.key && draft.consumed(entry.token)) await onSaved(result);
      prepare.reset();
    },
  });
  const pending = prepare.isPending || commit.isPending;
  const blocked = !prepared || prepared.key !== key || prepared.review.status !== "reviewable";
  const cancel = () => {
    if (!pending) {
      prepare.reset();
      commit.reset();
      frozenCommand.current = null;
      setDecisionLocked(false);
    }
  };
  return {
    pending,
    error: prepare.error
      ? formatUserError(prepare.error)
      : commit.error
        ? formatUserError(commit.error)
        : null,
    prepare: () => {
      commit.reset();
      frozenCommand.current = null;
      setDecisionLocked(false);
      setAck(false);
      setReason("");
      prepare.mutate({ key, token: draft.token });
    },
    active: !!prepared,
    step: prepared ? (
      <EmissionReviewStep
        review={prepared.review}
        warnings={warnings}
        ack={ack}
        onAck={(value) => {
          if (!decisionLocked) setAck(value);
        }}
        reason={reason}
        onReason={(value) => {
          if (!decisionLocked) setReason(value);
        }}
        confirmLabel={
          blocked
            ? null
            : pending
              ? target?.operation === "create"
                ? "Emitindo…"
                : "Salvando alteração…"
              : target?.operation === "create"
                ? "Confirmar emissão"
                : "Confirmar alteração"
        }
        pending={pending}
        notice={prepared.key !== key ? "O formulário mudou. Volte e revise novamente." : null}
        error={commit.error ? formatUserError(commit.error) : null}
        onConfirm={() => commit.mutate(prepared)}
        onBack={cancel}
      />
    ) : null,
  };
}
