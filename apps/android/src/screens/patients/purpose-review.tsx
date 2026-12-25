import { useLayoutEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Schema } from "effect";
import {
  assertPreparedIdentity,
  assertReviewedReuse,
  reviewLayoutRequest,
  reviewIdentityCheck,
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
import { Action, ActionRow, Dialog, Field, Message, SwitchRow } from "../../ui";
import { CanonicalDocumentReview } from "./document-review-ui";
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
      if (target.operation !== "create" && options.amendmentReason.trim().length < 5)
        throw new Error("Informe o motivo da alteração.");
      const identityCheck = reviewIdentityCheck(options, subject, needsCompanion);
      const editorScope = await draft.scopeForReview(reviewed.token);
      verify(reviewed.key);
      draft.assertPreparedReview(reviewed.token, editorScope);
      const review = await hub.documents.prepareDocumentReview({
        target,
        ...(reuseSource && { reuseSource }),
        editorScope,
        mode: options.mode,
        content: decoded.success,
        ...(identityCheck && { identityCheck }),
        ...reviewLayoutRequest(options),
      });
      verify(reviewed.key);
      draft.assertPreparedReview(reviewed.token, editorScope);
      assertReviewedReuse(review.snapshot.reuseSource, reuseSource);
      if (
        review.snapshot.kind !== content.kind ||
        review.snapshot.mode !== options.mode ||
        stableJsonStringify(review.snapshot.target) !== stableJsonStringify(target) ||
        stableJsonStringify(review.snapshot.editorScope) !== stableJsonStringify(editorScope)
      )
        throw new Error("A revisão não corresponde ao documento solicitado.");
      assertPreparedIdentity(review, subject, identityCheck, patient.id, options.layout);
      return { ...reviewed, requestId: hub.newRequestId(), review };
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
      verify(entry.key);
      const { review } = entry;
      if (review.status !== "reviewable") throw new Error("Revisão bloqueada.");
      draft.assertPreparedReview(entry.token, review.snapshot.editorScope);
      const nextCommand: ConfirmDocumentReview = {
        kind: review.snapshot.kind,
        reviewId: review.reviewId,
        requestId: entry.requestId,
        approved: true,
        ...(warnings.length && {
          warningOverride: {
            acknowledged: true,
            reviewedWarnings: warnings,
            reason: reason.trim(),
          },
        }),
        ...(target?.operation !== "create" && { amendmentReason: options.amendmentReason.trim() }),
      };
      if (!frozenCommand.current) {
        if (warnings.length && (!ack || reason.trim().length < 5))
          throw new Error("Confirme os alertas e a decisão clínica.");
        frozenCommand.current = nextCommand;
        setDecisionLocked(true);
      }
      const command = frozenCommand.current;
      if (command.requestId !== entry.requestId || command.reviewId !== review.reviewId)
        throw new Error("Prepare uma nova revisão do documento.");
      const result = await hub.documents.confirmDocumentReview(command);
      if (result.kind !== review.snapshot.kind)
        throw new Error("Resposta não corresponde ao documento.");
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
    dialog: prepared ? (
      <Dialog title="Revisar conteúdo e emissão" onClose={cancel}>
        <CanonicalDocumentReview review={prepared.review} />
        {warnings.length > 0 && (
          <>
            <SwitchRow
              label="Revisei os alertas e assumo a decisão clínica"
              value={ack}
              onValueChange={(value) => {
                if (!decisionLocked) setAck(value);
              }}
            />
            <Field
              label="Motivo da decisão clínica"
              value={reason}
              multiline
              onChangeText={(value) => {
                if (!decisionLocked) setReason(value);
              }}
              editable={!pending && !decisionLocked}
            />
          </>
        )}
        {prepared.key !== key && (
          <Message error>O formulário mudou. Volte e revise novamente.</Message>
        )}
        {commit.error && <Message error>{formatUserError(commit.error)}</Message>}
        <ActionRow>
          <Action label="Voltar e corrigir" secondary disabled={pending} onPress={cancel} />
          {!blocked && (
            <Action
              label={
                pending
                  ? target?.operation === "create"
                    ? "Emitindo…"
                    : "Salvando alteração…"
                  : target?.operation === "create"
                    ? "Confirmar emissão"
                    : "Confirmar alteração"
              }
              loading={pending}
              disabled={pending || (warnings.length > 0 && (!ack || reason.trim().length < 5))}
              onPress={() => commit.mutate(prepared)}
            />
          )}
        </ActionRow>
      </Dialog>
    ) : null,
  };
}
