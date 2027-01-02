import { SelectedDocumentRevisionHistory } from "./revision-history";
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { stableJsonStringify } from "@pluma/shared/json";
import { initialReviewOptions, reviewOptionsError } from "@pluma/client-runtime/document-review-ui";
import {
  renewRichDocumentPurpose,
  type RichDocumentContent,
  type TypedRichDocumentPurpose,
} from "@pluma/contracts/clinical/document-purpose";
import type { EncounterDocument } from "@pluma/contracts/clinical/encounter-documents";
import type { EditorScope, DocumentTarget } from "@pluma/contracts/clinical/document-review";
import { Button, Panel, SectionHeader } from "../../components/ui/primitives";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { queryKeys, listConsultations } from "../../lib/api";
import { listEncounterDocuments, updateEncounterDocument } from "../../lib/api/encounter-documents";
import { VidaasSigningPanel } from "../vidaas-signing-panel";
import { useChartCommitGuard } from "./chart-commit-guard";
import { CanonicalDocumentReview, DocumentReviewOptions } from "./document-review-ui";
import { RichPurposeFields } from "./document-purpose-fields";
import { EmissionReviewDialog } from "./emission-review-dialog";
import { DocumentDeliveryToggle } from "./record-list";
import { usePurposeReview } from "./use-purpose-review";
import type { Patient } from "./types";

export function isTypedRichDocument(
  document: EncounterDocument,
): document is EncounterDocument & { purpose: TypedRichDocumentPurpose } {
  return !!document.purpose && document.purpose.kind !== "internal_record";
}

/** Additional documents have their own revision head and no clinical-form draft stream. */
export function useEncounterDocumentReviewAdapter(
  patientId: string,
  consultationId: string,
  snapshot: EncounterDocument,
  token: string,
) {
  const guard = useChartCommitGuard();
  const client = useQueryClient();
  const verifyTarget = () => {
    guard({ patientId, consultationId });
    const records = client.getQueryState<Awaited<ReturnType<typeof listEncounterDocuments>>>(
      queryKeys.encounterDocuments(consultationId),
    );
    const current =
      records?.status === "success" && !records.isInvalidated
        ? records.data?.documents.find((item) => item.id === snapshot.id)
        : undefined;
    if (
      !current ||
      current.patientId !== patientId ||
      current.consultationId !== consultationId ||
      current.updatedAt !== snapshot.updatedAt ||
      !snapshot.sourceHead ||
      current.sourceHead !== snapshot.sourceHead
    )
      throw new Error("A revisão do documento mudou. Recarregue antes de continuar.");
  };
  const currentScope = (): EditorScope => {
    verifyTarget();
    const cached = client.getQueryState<Awaited<ReturnType<typeof listConsultations>>>(
      queryKeys.consultations(patientId),
    );
    const current =
      cached?.status === "success" && !cached.isInvalidated
        ? cached.data?.consultations.find(
            (item) =>
              item.id === consultationId &&
              item.patientId === patientId &&
              item.status === "in_progress",
          )
        : undefined;
    if (!current) throw new Error("O atendimento atual não foi confirmado.");
    return {
      kind: "active",
      patientId,
      consultationId,
      expectedEncounterUpdatedAt: current.updatedAt,
      expectedDraftRevision: null,
    };
  };
  const assertPreparedReview = (
    _editor: { patientId: string; consultationId: string | null },
    reviewedToken: string,
    scope: EditorScope,
  ) => {
    if (
      reviewedToken !== token ||
      stableJsonStringify(currentScope()) !== stableJsonStringify(scope)
    )
      throw new Error("O documento ou o contexto da revisão mudou.");
  };
  return {
    verifyTarget,
    draft: {
      token,
      async scopeForReview(
        _editor: { patientId: string; consultationId: string | null },
        reviewedToken: string,
      ) {
        if (reviewedToken !== token) throw new Error("O conteúdo mudou.");
        return currentScope();
      },
      assertPreparedReview,
    },
  };
}
export function TypedAdditionalDocument({
  document,
  patient,
  consultationId,
  canWrite,
  onBusy,
  onDirty,
  onSaved,
  onTrash,
}: {
  document: EncounterDocument & { purpose: TypedRichDocumentPurpose };
  patient: Patient;
  consultationId: string;
  canWrite: boolean;
  onBusy: (busy: boolean) => void;
  onDirty: (dirty: boolean) => void;
  onSaved: () => Promise<void>;
  onTrash: () => void;
}) {
  const [snapshot, setSnapshot] = useState(document);
  const [purpose, setPurpose] = useState<TypedRichDocumentPurpose>(document.purpose);
  const [editing, setEditing] = useState(!document.certification);
  const [options, setOptions] = useState(initialReviewOptions);
  const [dirty, setDirty] = useState(false);
  const [trashConfirm, setTrashConfirm] = useState(false);
  const content: RichDocumentContent = {
    kind: "encounterDocument",
    purpose,
    title: snapshot.title,
    documentKind: snapshot.kind,
    templateId: snapshot.templateId,
    contentJson: snapshot.contentJson,
  };
  const token = stableJsonStringify(content);
  const { draft, verifyTarget } = useEncounterDocumentReviewAdapter(
    patient.id,
    consultationId,
    snapshot,
    token,
  );
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const target: DocumentTarget | null = snapshot.sourceHead
    ? {
        operation: snapshot.certification ? "amend" : "certify",
        id: snapshot.id,
        expectedUpdatedAt: snapshot.updatedAt,
        expectedSourceHead: snapshot.sourceHead,
      }
    : null;
  const mark = (value: TypedRichDocumentPurpose) => {
    setPurpose(value);
    setDirty(true);
    onDirty(true);
  };
  const reload = () => {
    setSnapshot(document);
    setPurpose(document.purpose);
    setEditing(!document.certification);
    setOptions(initialReviewOptions());
    setDirty(false);
    onDirty(false);
  };
  const save = useMutation({
    mutationFn: async () => {
      verifyTarget();
      return updateEncounterDocument(consultationId, snapshot.id, {
        title: snapshot.title,
        purpose,
        expectedUpdatedAt: snapshot.updatedAt,
      });
    },
    onSuccess: async ({ document: saved }) => {
      if (!isTypedRichDocument(saved)) throw new Error("A finalidade do rascunho mudou.");
      setSnapshot(saved);
      setPurpose(saved.purpose);
      setDirty(false);
      onDirty(false);
      await onSaved();
    },
  });
  const review = usePurposeReview({
    draft,
    editor: { patientId: patient.id, consultationId },
    target,
    content,
    options,
    subject,
    verifyTarget,
    onConfirmed: async (_token, _revision, result) => {
      if (result.kind !== "encounterDocument" || !isTypedRichDocument(result.entity))
        throw new Error("A revisão não confirmou a finalidade escolhida.");
      setSnapshot(result.entity);
      setPurpose(result.entity.purpose);
      setEditing(false);
      setDirty(false);
      onDirty(false);
      setOptions(initialReviewOptions());
      await onSaved();
    },
  });
  const pending = save.isPending || review.pending;
  useEffect(() => {
    onBusy(pending);
    return () => onBusy(false);
  }, [pending, onBusy]);
  const optionsError = reviewOptionsError(options, subject);
  const blocker = useBlocker({
    shouldBlockFn: () => dirty || pending,
    enableBeforeUnload: dirty || pending,
    withResolver: true,
  });
  return (
    <Panel>
      <SectionHeader title={snapshot.title} />
      <p className="text-xs text-clinical-muted">
        {snapshot.certification
          ? `Versão aprovada ${snapshot.certification.version}. Alterações criam adendo auditável.`
          : "Rascunho compartilhado do atendimento, sem emissão. Este modelo tem finalidade fixa; não equivale a documento assinado."}
      </p>
      <ConfirmDialog
        open={blocker.status === "blocked"}
        title="Sair sem salvar?"
        description="As alterações deste documento ainda não foram confirmadas."
        confirmLabel="Sair sem salvar"
        tone="danger"
        pending={pending}
        onConfirm={() => {
          if (!pending) blocker.proceed?.();
        }}
        onCancel={() => blocker.reset?.()}
      />
      {snapshot.updatedAt !== document.updatedAt && (
        <div className="grid gap-2">
          <p role="alert">Há uma versão mais recente deste documento.</p>
          <Button variant="secondary" onClick={reload}>
            Recarregar versão atual
          </Button>
        </div>
      )}
      <fieldset disabled={!canWrite || !editing || pending} className="grid gap-3">
        <RichPurposeFields purpose={purpose} onChange={mark} />
      </fieldset>
      {canWrite && editing && (
        <>
          <DocumentReviewOptions
            options={options}
            subject={subject}
            onChange={setOptions}
            amendment
            disabled={pending}
          />
          {optionsError && <p role="alert">{optionsError}</p>}
          {save.error && <p role="alert">{save.error.message}</p>}
          {review.error && <p role="alert">{review.error.message}</p>}
          <div className="flex flex-wrap gap-2">
            {!snapshot.certification && (
              <Button
                variant="secondary"
                disabled={pending || !dirty}
                onClick={() => save.mutate()}
              >
                Salvar rascunho
              </Button>
            )}
            <Button disabled={pending || !target || !!optionsError} onClick={review.prepare}>
              {snapshot.certification ? "Revisar adendo" : "Revisar versão final"}
            </Button>
            {snapshot.certification && (
              <Button variant="secondary" disabled={pending} onClick={reload}>
                Cancelar adendo
              </Button>
            )}
            {!snapshot.certification && (
              <Button variant="secondary" disabled={pending} onClick={() => setTrashConfirm(true)}>
                Enviar para lixeira
              </Button>
            )}
          </div>
        </>
      )}
      {canWrite && !editing && snapshot.certification && (
        <Button
          variant="secondary"
          onClick={() => {
            const renewed = renewRichDocumentPurpose(snapshot.purpose);
            if (renewed.kind !== "internal_record") setPurpose(renewed);
            setEditing(true);
            setOptions(initialReviewOptions());
          }}
        >
          Preparar adendo
        </Button>
      )}
      {review.prepared && (
        <EmissionReviewDialog
          title="Revisar conteúdo e finalidade"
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
      <ConfirmDialog
        open={trashConfirm}
        title="Enviar documento para a lixeira?"
        description="Você poderá restaurar o rascunho pela lixeira do atendimento."
        confirmLabel="Enviar para lixeira"
        tone="danger"
        onConfirm={() => {
          verifyTarget();
          setTrashConfirm(false);
          onTrash();
        }}
        onCancel={() => setTrashConfirm(false)}
      />
      {!dirty &&
        !editing &&
        snapshot.issue?.mode === "electronic_candidate" &&
        snapshot.issue.identity.kind === "complete" &&
        snapshot.updatedAt === document.updatedAt && (
          <VidaasSigningPanel
            key={snapshot.updatedAt}
            kind="encounterDocument"
            sourceId={snapshot.id}
            sourceHead={snapshot.sourceHead}
            updatedAt={snapshot.updatedAt}
            patientId={snapshot.patientId}
          />
        )}
      {!dirty &&
        !editing &&
        snapshot.certification &&
        snapshot.issue &&
        snapshot.issue.mode !== "clinical_record" &&
        snapshot.updatedAt === document.updatedAt && (
          <DocumentDeliveryToggle
            documentType="encounterDocument"
            documentId={snapshot.id}
            patientId={snapshot.patientId}
            sourceHead={snapshot.sourceHead}
            issue={snapshot.issue}
            deliveredAt={snapshot.deliveredAt}
            canWrite={canWrite}
            onUpdated={onSaved}
          />
        )}
      <SelectedDocumentRevisionHistory
        key={snapshot.id}
        documentId={snapshot.id}
        sourceHead={document.sourceHead ?? snapshot.sourceHead}
      />
    </Panel>
  );
}
