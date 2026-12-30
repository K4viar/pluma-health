import type { ScribeClaimEvidence, ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { matchesConsultationAiGrant } from "@pluma/contracts/consultation";
import { TransportError } from "@pluma/contracts/errors";
import {
  claimCanInsert,
  claimEvidenceLabel,
  claimSupportLabel,
  createScribeClaimReview,
  insertScribeDecision,
  scribeClaimsMatchTranscripts,
  scribeNoteVersion,
  scribeReceiptLabel,
  scribeSourceChangedMessage,
  transcriptSpeakerStamp,
} from "@pluma/client-runtime/scribe-review";
import type { EncounterRealtimeClient } from "@pluma/client-runtime/realtime";
import { clinicalSectionLabel } from "@pluma/shared/rich-text";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Hub } from "../../hub";
import { Action, Field, Message, Section, SelectField } from "../../ui";

function ClaimEvidence({ evidence }: { evidence: ScribeClaimEvidence }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <Message>{claimEvidenceLabel(evidence) + "\n" + evidence.excerpt}</Message>
      <Action
        secondary
        label={expanded ? "Ocultar identificação da fonte" : "Identificação da fonte"}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded && <Message>{evidence.sourceId + " · versão " + evidence.sourceSnapshot}</Message>}
    </>
  );
}

export function ScribeClaimCards({
  draft,
  client,
  hub,
  editable,
  manualSections,
}: {
  draft: ScribeDraftProposal;
  client: EncounterRealtimeClient;
  hub: Hub;
  editable: boolean;
  manualSections: Readonly<Record<string, string>>;
}) {
  const [review] = useState(() => createScribeClaimReview(draft));
  const [speakerBaseline, setSpeakerBaseline] = useState<string | null>(null);
  const authBaselineRef = useRef<string | null>(null);
  const state = useSyncExternalStore(review.subscribe, review.getSnapshot);
  const manual = useRef(manualSections);
  useLayoutEffect(() => {
    manual.current = manualSections;
  }, [manualSections]);
  useLayoutEffect(() => () => review.cancel(), [review]);
  const epoch = hub.http.accessEpoch();
  const queries = useQueryClient();
  const transcriptsQuery = useQuery({
    queryKey: ["chart", draft.patientId, "transcripts", draft.encounterId],
    queryFn: () => hub.clinical.listEncounterTranscripts(draft.encounterId),
    enabled: editable && Boolean(draft.grounding) && epoch !== null,
  });
  if (transcriptsQuery.isSuccess && speakerBaseline === null)
    setSpeakerBaseline(transcriptSpeakerStamp(transcriptsQuery.data));
  const historyKey = ["chart", draft.patientId, "scribe-receipts", draft.encounterId, epoch];
  const history = useQuery({
    queryKey: historyKey,
    queryFn: () => hub.clinical.scribeReceipts(draft.encounterId),
    enabled: editable && Boolean(draft.grounding) && epoch !== null,
  });
  if (!draft.grounding)
    return (
      <Message>
        Proposta anterior sem evidência por afirmação. Somente leitura. Gere outra proposta para
        revisar.
      </Message>
    );
  const previous = history.data?.receipts.find(
    (r) =>
      r.proposalId === draft.proposalId &&
      r.patientId === draft.patientId &&
      r.consultationId === draft.encounterId,
  );
  const receipt = previous ?? (state.kind === "receipt" ? state.receipt : undefined);
  const choices =
    state.kind === "choose"
      ? state.choices
      : state.kind === "receipt" || state.kind === "stale"
        ? []
        : state.command.decisions;
  const ready =
    editable && epoch !== null && state.kind === "choose" && history.isSuccess && !receipt;
  const submit = () => {
    if (epoch === null || draft.aiChoiceAt === undefined) return;
    const scope = { epoch, choiceAt: draft.aiChoiceAt };
    const version = scribeNoteVersion(client.doc, manual.current);
    const current = () =>
      client.getConnectionState() === "connected" &&
      epoch === hub.http.accessEpoch() &&
      version === scribeNoteVersion(client.doc, manual.current);
    void review.submit({
      newId: hub.newRequestId,
      destination: {
        current,
        insert: (r) =>
          current() && insertScribeDecision(client.doc, draft, r, manual.current, scope),
      },
      authorize: async () => {
        const [{ consultation }, turns] = await Promise.all([
          hub.consultations.getConsultation(draft.encounterId),
          hub.clinical.listEncounterTranscripts(draft.encounterId),
        ]);
        if (
          consultation.id !== draft.encounterId ||
          consultation.patientId !== draft.patientId ||
          !matchesConsultationAiGrant(consultation, draft.aiChoiceAt)
        )
          return false;
        const stamp = transcriptSpeakerStamp(turns);
        const baseline = speakerBaseline ?? authBaselineRef.current;
        if (baseline === null) authBaselineRef.current = stamp;
        if (
          !scribeClaimsMatchTranscripts(draft, turns) ||
          (baseline !== null && baseline !== stamp)
        )
          throw new TransportError({ status: 409, message: scribeSourceChangedMessage });
        return true;
      },
      decide: (command) =>
        hub.clinical.decideScribe(draft.encounterId, command).finally(() => {
          void queries.invalidateQueries({ queryKey: historyKey });
        }),
    });
  };
  return (
    <Section title="Revisão por afirmação">
      <Message>
        Compare cada afirmação com sua fonte. Itens sem escolha não entram na evolução.
      </Message>
      {draft.grounding.omitted > 0 && (
        <Message>
          {draft.grounding.omitted} afirmação(ões) fora do limite desta proposta; não serão
          inseridas.
        </Message>
      )}
      {draft.grounding.claims.map((claim, i) => {
        const choice = choices.find((d) => d.claimId === claim.id);
        const item = receipt?.items.find((d) => d.claimId === claim.id);
        return (
          <Section
            key={claim.id}
            title={String(i + 1) + ". " + clinicalSectionLabel(claim.section)}
          >
            <Message>{"Texto proposto: " + claim.text}</Message>
            <Message>{claimSupportLabel(claim)}</Message>
            {!claim.evidence.length && <Message>Nenhum trecho disponível.</Message>}
            {claim.evidence.map((ref) => (
              <ClaimEvidence key={ref.sourceSnapshot + ":" + ref.excerpt} evidence={ref} />
            ))}
            {receipt ? (
              <Message>
                {item
                  ? {
                      accept: "Aceita para rascunho",
                      edit: "Editada pelo profissional",
                      reject: "Rejeitada",
                    }[item.action]
                  : "Sem decisão neste lote"}
              </Message>
            ) : (
              <>
                <SelectField
                  label={"Decisão sobre a afirmação " + (i + 1)}
                  disabled={!ready}
                  value={choice?.action ?? ""}
                  options={[
                    ["", "Sem decisão"],
                    ...(claimCanInsert(draft, claim)
                      ? ([
                          ["accept", "Aceitar para rascunho"],
                          ["edit", "Editar como texto meu"],
                        ] as const)
                      : []),
                    ["reject", "Rejeitar"],
                  ]}
                  onChange={(action) => {
                    review.choose(
                      claim.id,
                      action === "edit"
                        ? { claimId: claim.id, action, text: claim.text }
                        : action === "accept" || action === "reject"
                          ? { claimId: claim.id, action }
                          : undefined,
                    );
                  }}
                />
                {choice?.action === "edit" && (
                  <Field
                    multiline
                    maxLength={8000}
                    editable={ready}
                    label="Texto de sua autoria"
                    value={choice.text}
                    onChangeText={(text) => review.choose(claim.id, { ...choice, text })}
                  />
                )}
              </>
            )}
          </Section>
        );
      })}
      {history.error && (
        <>
          <Message error>{history.error.message}</Message>
          <Action
            label="Consultar decisões novamente"
            secondary
            onPress={() => void history.refetch()}
          />
        </>
      )}
      {state.kind !== "choose" && <Message>{state.message}</Message>}
      {receipt ? (
        <Message>{scribeReceiptLabel(receipt)}</Message>
      ) : state.kind === "stale" ? null : (
        <Action
          label={
            state.kind === "retry" ? "Consultar a mesma decisão" : "Confirmar decisões selecionadas"
          }
          disabled={
            !editable ||
            !history.isSuccess ||
            state.kind === "sending" ||
            !choices.length ||
            choices.some(
              (d) =>
                d.action === "edit" &&
                (!d.text.trim() ||
                  d.text.trim() ===
                    draft.grounding?.claims.find((c) => c.id === d.claimId)?.text.trim()),
            )
          }
          onPress={submit}
        />
      )}
    </Section>
  );
}
