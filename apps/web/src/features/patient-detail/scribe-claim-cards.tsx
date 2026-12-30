import {
  claimCanInsert,
  claimEvidenceLabel,
  claimSupportLabel,
  createScribeClaimReview,
  scribeClaimsMatchTranscripts,
  scribeReceiptLabel,
  scribeSourceChangedMessage,
  transcriptSpeakerStamp,
  type ReviewDestination,
} from "@pluma/client-runtime/scribe-review";
import type { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { matchesConsultationAiGrant } from "@pluma/contracts/consultation";
import { TransportError } from "@pluma/contracts/errors";
import { clinicalSectionLabel } from "@pluma/shared/rich-text";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Field, Select, Textarea } from "../../components/ui/primitives";
import { clinicalApi, getConsultation, queryKeys } from "../../lib/api";

export function ScribeClaimCards({
  draft,
  canInsert,
  destination,
}: {
  draft: ScribeDraftProposal;
  canInsert: boolean;
  destination: () => ReviewDestination | null;
}) {
  const [targetError, setTargetError] = useState("");
  const [speakerBaseline, setSpeakerBaseline] = useState<string | null>(null);
  const authBaselineRef = useRef<string | null>(null);
  const [review] = useState(() => createScribeClaimReview(draft));
  const state = useSyncExternalStore(review.subscribe, review.getSnapshot);
  useLayoutEffect(() => () => review.cancel(), [review]);
  const queries = useQueryClient();
  const historyKey = queryKeys.reviewedEncounterProposal(draft.encounterId, "scribe-receipts");
  const transcriptsQuery = useQuery({
    queryKey: queryKeys.encounterTranscripts(draft.encounterId),
    queryFn: () => clinicalApi.listEncounterTranscripts(draft.encounterId),
    enabled: canInsert && Boolean(draft.grounding),
  });
  if (transcriptsQuery.isSuccess && speakerBaseline === null)
    setSpeakerBaseline(transcriptSpeakerStamp(transcriptsQuery.data));
  const history = useQuery({
    queryKey: historyKey,
    queryFn: () => clinicalApi.scribeReceipts(draft.encounterId),
    enabled: canInsert && Boolean(draft.grounding),
  });
  if (!draft.grounding)
    return (
      <p>
        Proposta anterior sem evidência por afirmação. Somente leitura. Gere outra proposta para
        revisar.
      </p>
    );
  const previous = history.data?.receipts.find(
    (r) =>
      r.proposalId === draft.proposalId &&
      r.patientId === draft.patientId &&
      r.consultationId === draft.encounterId,
  );
  const receipt = previous ?? (state.kind === "receipt" ? state.receipt : undefined);
  const decisions =
    state.kind === "choose"
      ? state.choices
      : state.kind === "receipt" || state.kind === "stale"
        ? []
        : state.command.decisions;
  const ready = canInsert && state.kind === "choose" && history.isSuccess && !receipt;
  const submit = () => {
    const target = destination();
    if (!target) {
      setTargetError("Aguarde a sincronização da evolução. Nenhuma decisão enviada.");
      return;
    }
    setTargetError("");
    void review.submit({
      newId: () => crypto.randomUUID(),
      destination: target,
      authorize: async () => {
        const [{ consultation }, turns] = await Promise.all([
          getConsultation(draft.encounterId),
          clinicalApi.listEncounterTranscripts(draft.encounterId),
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
        clinicalApi.decideScribe(draft.encounterId, command).finally(() => {
          void queries.invalidateQueries({ queryKey: historyKey });
        }),
    });
  };
  return (
    <div className="grid gap-2 text-sm">
      <p>
        Compare cada afirmação com sua fonte e escolha o que fazer. Itens sem escolha não entram na
        evolução.
      </p>
      {draft.grounding.omitted > 0 && (
        <p>
          {draft.grounding.omitted} afirmação(ões) fora do limite desta proposta; não serão
          inseridas.
        </p>
      )}
      {draft.grounding.claims.map((claim, index) => {
        const choice = decisions.find((d) => d.claimId === claim.id);
        const item = receipt?.items.find((i) => i.claimId === claim.id);
        return (
          <fieldset
            key={claim.id}
            data-testid="scribe-claim"
            className="grid min-w-0 gap-2 rounded border border-clinical-border p-2 break-words"
          >
            <legend>
              {index + 1}. {clinicalSectionLabel(claim.section)}
            </legend>
            <p>
              <strong>Texto proposto:</strong> {claim.text}
            </p>
            <p>{claimSupportLabel(claim)}</p>
            {claim.evidence.length === 0 && <p>Nenhum trecho disponível.</p>}
            {claim.evidence.map((ref) => (
              <blockquote
                key={ref.sourceSnapshot + ":" + ref.excerpt}
                className="border-l-2 border-clinical-border pl-2"
              >
                <p>{claimEvidenceLabel(ref)}</p>
                <p>{ref.excerpt}</p>
                <details>
                  <summary>Identificação da fonte</summary>
                  <p>
                    {ref.sourceId} · versão {ref.sourceSnapshot}
                  </p>
                </details>
              </blockquote>
            ))}
            {receipt ? (
              <p>
                {item
                  ? {
                      accept: "Aceita para rascunho",
                      edit: "Editada pelo profissional",
                      reject: "Rejeitada",
                    }[item.action]
                  : "Sem decisão neste lote"}
              </p>
            ) : (
              <>
                <Field label={"Decisão sobre a afirmação " + (index + 1)}>
                  <Select
                    value={choice?.action ?? ""}
                    disabled={!ready}
                    onChange={(e) => {
                      const action = e.target.value;
                      review.choose(
                        claim.id,
                        action === "accept" || action === "reject"
                          ? { claimId: claim.id, action }
                          : action === "edit"
                            ? { claimId: claim.id, action, text: claim.text }
                            : undefined,
                      );
                    }}
                  >
                    <option value="">Sem decisão</option>
                    {claimCanInsert(draft, claim) && (
                      <>
                        <option value="accept">Aceitar para rascunho</option>
                        <option value="edit">Editar como texto meu</option>
                      </>
                    )}
                    <option value="reject">Rejeitar</option>
                  </Select>
                </Field>
                {choice?.action === "edit" && (
                  <Field label="Texto de sua autoria">
                    <Textarea
                      value={choice.text}
                      maxLength={8000}
                      disabled={!ready}
                      onChange={(event) =>
                        review.choose(claim.id, { ...choice, text: event.target.value })
                      }
                    />
                  </Field>
                )}
              </>
            )}
          </fieldset>
        );
      })}
      {targetError && <p role="alert">{targetError}</p>}
      {history.isError && (
        <p role="alert">
          {history.error.message}{" "}
          <button type="button" onClick={() => void history.refetch()}>
            Consultar decisões novamente
          </button>
        </p>
      )}
      {state.kind !== "choose" && <output>{state.message}</output>}
      {receipt ? (
        <p>{scribeReceiptLabel(receipt)}</p>
      ) : state.kind === "stale" ? null : (
        <Button
          variant="secondary"
          disabled={
            !canInsert ||
            !history.isSuccess ||
            state.kind === "sending" ||
            !decisions.length ||
            decisions.some(
              (d) =>
                d.action === "edit" &&
                (!d.text.trim() ||
                  d.text.trim() ===
                    draft.grounding?.claims.find((c) => c.id === d.claimId)?.text.trim()),
            )
          }
          onClick={submit}
        >
          {state.kind === "retry" ? "Consultar a mesma decisão" : "Confirmar decisões selecionadas"}
        </Button>
      )}
    </div>
  );
}
