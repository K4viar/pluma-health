import type { ConfirmDocumentReview } from "@pluma/contracts/clinical/document-review";
import type { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatUserError } from "@pluma/shared/errors";
import { useLayoutEffect, useRef, useState } from "react";
import { matchesConsultationAiGrant } from "@pluma/contracts/consultation";
import type { DocumentReviewResult } from "@pluma/contracts/clinical/document-review";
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
import { Action, Field, Message, Section } from "../../ui";
import { keyedContent } from "../../list-content";
import type { PatientPanelProps } from "./types";
import { rxReviewAvailability } from "./rx-review";

export function RxReview({
  props,
  proposal,
  connected,
  mark,
}: {
  props: PatientPanelProps;
  proposal: PrescriptionProposal;
  connected: boolean;
  mark: (path: string) => React.ReactNode;
}) {
  const { hub, patient, canWrite, open } = props;
  const queries = useQueryClient();
  const safety = useQuery({
    queryKey: ["chart", patient.id, "safety"],
    enabled: canWrite,
    queryFn: () => hub.records.listPatientSafetyEntries(patient.id),
  });
  const [selection, setSelection] = useState(() =>
    proposal.medications.map((item) => ({ checked: !item.conditional, quantity: "" })),
  );
  const [options, setOptions] = useState(initialReviewOptions);
  const confirmation = useRef<ConfirmDocumentReview | null>(null);
  const [prepared, setPrepared] = useState<{
    result: DocumentReviewResult;
    intent: string;
    requestId: string;
    warnings: string[];
  }>();
  const [reason, setReason] = useState("");
  const selected = proposal.medications.flatMap((medication, index) => {
    const entry = selection[index];
    return entry?.checked ? [{ medication, quantity: entry.quantity.trim() }] : [];
  });
  const valid =
    selected.length > 0 &&
    new Set(selected.map(({ medication }) => medication.dcb)).size === selected.length &&
    selected.every(({ quantity }) => quantity.length > 0);
  const { blocked, canReview } = rxReviewAvailability(
    proposal,
    canWrite && safety.isSuccess && connected && valid,
  );
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const optionsError = reviewOptionsError(options, subject);
  const epoch = hub.http.accessEpoch();
  const aiChoiceAt = props.encounter?.aiPreferenceRecordedAt ?? null;
  const intent = stableJsonStringify([
    epoch,
    proposal.proposalId,
    aiChoiceAt,
    selection,
    options,
    subject.sourceHead,
    canReview,
  ]);
  const live = useRef<string | null>(intent);
  useLayoutEffect(() => {
    live.current = intent;
    return () => {
      live.current = null;
    };
  }, [intent, live]);
  const currentReview = prepared?.intent === intent ? prepared : undefined;
  const assertIntent = (reviewedIntent: string) => {
    props.assertEncounterCurrent?.();
    if (
      !canReview ||
      live.current !== reviewedIntent ||
      epoch === null ||
      hub.http.accessEpoch() !== epoch
    )
      throw new Error("Confira o contexto e a seleção novamente.");
  };
  const verifiedEncounter = async (reviewedIntent: string) => {
    assertIntent(reviewedIntent);
    const { consultation } = await hub.consultations.getConsultation(proposal.encounterId);
    assertIntent(reviewedIntent);
    if (
      consultation.patientId !== patient.id ||
      !matchesConsultationAiGrant(consultation, aiChoiceAt)
    )
      throw new Error("A escolha de IA ou o atendimento mudou.");
    return consultation;
  };
  const review = useMutation({
    mutationFn: async (reviewedIntent: string) => {
      const encounter = await verifiedEncounter(reviewedIntent);
      const identityCheck = reviewIdentityCheck(options, subject);
      const editorScope = {
        kind: "active" as const,
        patientId: patient.id,
        consultationId: encounter.id,
        expectedEncounterUpdatedAt: encounter.updatedAt,
        expectedDraftRevision: null,
      };
      const result = await hub.clinical.prepareRxReview(proposal.encounterId, {
        proposalId: proposal.proposalId,
        selectedMedications: selected.map(({ medication }) => medication.dcb),
        quantities: selected.map(({ quantity }) => quantity),
        editorScope,
        mode: options.mode,
        ...(identityCheck && { identityCheck }),
        ...reviewLayoutRequest(options),
      });
      assertPreparedRxReview(result, {
        subject,
        identityCheck,
        editorScope,
        target: { operation: "create" },
        mode: options.mode,
        layout: options.layout,
        proposal: {
          proposalId: proposal.proposalId,
          protocolId: proposal.protocolId,
          medications: selected.map(({ medication, quantity }) => ({
            medicationName: medication.dcb,
            quantity,
          })),
        },
      });
      const current = await verifiedEncounter(reviewedIntent);
      if (current.updatedAt !== encounter.updatedAt)
        throw new Error("O atendimento mudou. Revise novamente.");
      return {
        result,
        intent: reviewedIntent,
        requestId: hub.newRequestId(),
        warnings: [
          ...new Set(
            result.issues.filter((item) => item.severity === "warning").map((item) => item.message),
          ),
        ],
      };
    },
    onSuccess: (value) => {
      if (live.current === value.intent) {
        setPrepared(value);
        setReason("");
      }
    },
  });
  const approve = useMutation({
    mutationFn: async (reviewed: NonNullable<typeof prepared>) => {
      const encounter = await verifiedEncounter(reviewed.intent);
      const scope = reviewed.result.snapshot.editorScope;
      if (
        reviewed.result.status !== "reviewable" ||
        scope.kind !== "active" ||
        scope.expectedEncounterUpdatedAt !== encounter.updatedAt ||
        (reviewed.warnings.length && reason.trim().length < 5)
      )
        throw new Error("Revise a emissão e os alertas.");
      const command = exactRxConfirmCommand(
        confirmation.current,
        reviewed.result,
        reviewed.requestId,
        true,
        reason,
      );
      confirmation.current = command;
      const result = await hub.documents.confirmDocumentReview(command);
      assertConfirmedRxReview(result, reviewed.result);
      return result.entity;
    },
    onSuccess: () => queries.invalidateQueries({ queryKey: ["chart", patient.id] }),
  });
  const change = (index: number, patch: Partial<(typeof selection)[number]>) => {
    setSelection((current) =>
      current.map((entry, offset) => (offset === index ? { ...entry, ...patch } : entry)),
    );
    setPrepared(undefined);
    setReason("");
  };
  const busy = review.isPending || approve.isPending;
  return (
    <Section title="Proposta de prescrição">
      {mark("protocolId")}
      {keyedContent(proposal.alerts).map(({ key, value: alert }) => (
        <Message key={key} error={alert.severity !== "info"}>
          {alert.message}
        </Message>
      ))}
      {blocked && <Message error>Emissão bloqueada pelo motor de segurança.</Message>}
      {safety.error && (
        <Action
          label="Recarregar segurança clínica"
          secondary
          onPress={() => {
            void safety.refetch();
          }}
        />
      )}
      {keyedContent(proposal.medications).map(({ key, value: medication }, index) => (
        <Section key={key} title={medication.dcb}>
          {mark("medications." + index)}
          <Message>{`${medication.dose.value} ${medication.dose.unit} · ${medication.route} · ${medication.frequency} · ${medication.duration}`}</Message>
          {medication.conditional && <Message>Medicamento condicional.</Message>}
          {!blocked && canWrite && !approve.data && (
            <>
              <Action
                label={selection[index]?.checked ? "Remover da emissão" : "Incluir na emissão"}
                secondary
                disabled={busy}
                onPress={() => change(index, { checked: !selection[index]?.checked })}
              />
              {selection[index]?.checked && (
                <Field
                  label={`Quantidade de ${medication.dcb}`}
                  maxLength={120}
                  value={selection[index]?.quantity ?? ""}
                  editable={!busy}
                  onChangeText={(quantity) => change(index, { quantity })}
                />
              )}
            </>
          )}
        </Section>
      ))}
      {approve.data ? (
        <Action
          label="Ver receita emitida"
          secondary
          onPress={() => {
            if (approve.data) open({ name: "print", kind: "prescription", id: approve.data.id });
          }}
        />
      ) : (
        !blocked &&
        canWrite && (
          <>
            {!currentReview ? (
              <>
                <DocumentReviewOptions
                  hub={hub}
                  options={options}
                  subject={subject}
                  disabled={busy}
                  onChange={(value) => {
                    setOptions(value);
                    setPrepared(undefined);
                    setReason("");
                  }}
                />
                {optionsError && <Message>{optionsError}</Message>}
                <Action
                  label="Revisar emissão proposta"
                  disabled={!canReview || busy || Boolean(optionsError)}
                  onPress={() => review.mutate(intent)}
                />
              </>
            ) : (
              <Section title="Conferir emissão">
                <CanonicalDocumentReview review={currentReview.result} />
                {currentReview.result.status === "reviewable" &&
                  currentReview.warnings.length > 0 && (
                    <Field
                      label="Justificativa após revisar os alertas"
                      value={reason}
                      editable={!busy && approve.variables?.requestId !== currentReview.requestId}
                      onChangeText={setReason}
                    />
                  )}
                {currentReview.result.status === "reviewable" && (
                  <Action
                    label="Confirmar emissão"
                    disabled={
                      !canReview ||
                      busy ||
                      (currentReview.warnings.length > 0 && reason.trim().length < 5)
                    }
                    onPress={() => approve.mutate(currentReview)}
                  />
                )}
                <Action
                  label="Voltar e corrigir"
                  secondary
                  disabled={busy}
                  onPress={() => {
                    setPrepared(undefined);
                    setReason("");
                  }}
                />
              </Section>
            )}
          </>
        )
      )}
      {review.error && <Message error>{formatUserError(review.error)}</Message>}
      {approve.error && <Message error>{formatUserError(approve.error)}</Message>}
    </Section>
  );
}
