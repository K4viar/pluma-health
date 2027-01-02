import { amendScribeReview, openAudioReviewPoints } from "@pluma/client-runtime/acoustic-review";
import type { EncounterRealtimeClient } from "@pluma/client-runtime/realtime";
import {
  scribeClaimsMatchTranscripts,
  scribeSourceChangedMessage,
  transcriptSpeakerStamp,
} from "@pluma/client-runtime/scribe-review";
import { clinicalSectionLabel } from "@pluma/shared/rich-text";
import { ScribeClaimCards } from "./scribe-claim-cards";
import type { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import type { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import type { PendingReviewItem } from "@pluma/contracts/realtime/audio-stream";
import type {
  ApproveScoreInput,
  ResolveAcousticUncertaintyInput,
} from "@pluma/contracts/realtime/encounter-api";
import type { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { useClinicalAlert } from "../../clinical-alert";
import { keyedContent } from "../../list-content";
import { calculatorRegistry } from "@pluma/medcalc-core";
import { Action, Message, Section, SelectField } from "../../ui";
import { humanizeValue } from "../../humanize-value";
import { useCalculatorDiscovery } from "../settings/calculator-discovery";
import { AudioReviewDialog, reviewTargetLabel } from "./audio-review";
import { appendSharedNote } from "./capture";
import { noteText } from "./note-edit";
import { RxReview } from "./rx-proposals";
import { ScoreCompletion } from "./score-completion";
import type { PatientPanelProps } from "./types";

export function EncounterProposals({
  props,
  client,
  encounterId,
  choiceAt,
  manualSections,
  editable,
  recording,
  generatingAutomatically,
  prepareProposals,
}: {
  props: PatientPanelProps;
  client: EncounterRealtimeClient;
  encounterId: string;
  choiceAt: string | null;
  manualSections: Readonly<Record<string, string>>;
  editable: boolean;
  recording: boolean;
  generatingAutomatically: boolean;
  prepareProposals: () => Promise<void>;
}) {
  const { hub, patient, open, user } = props;
  const discovery = useCalculatorDiscovery(hub, user.id, editable);
  const alert = useClinicalAlert();
  const queries = useQueryClient();
  const [receivedDraft, setDraft] = useState<ScribeDraftProposal>();
  const [speakerBaseline, setSpeakerBaseline] = useState<{ id: string; stamp: string } | null>(
    null,
  );
  const sourceDraft = receivedDraft?.aiChoiceAt === choiceAt ? receivedDraft : undefined;
  const [calculatorId, setCalculatorId] = useState("");
  const [cards, setCards] = useState<readonly ScoreProposalCard[]>([]);
  const [prescriptions, setPrescriptions] = useState<readonly PrescriptionProposal[]>();
  const [selection, setSelection] = useState<string>();
  const [task, setTask] = useState<"scribe" | "scores" | "rx">("scribe");
  const [refreshError, setRefreshError] = useState("");
  const refreshes = useRef(new Set<string>());
  const read = useQuery({
    queryKey: ["chart", patient.id, "transcripts", encounterId],
    queryFn: () => hub.clinical.listEncounterTranscripts(encounterId),
  });
  const request = useRef<AbortController | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const providers = useQuery({
    queryKey: ["ai-settings"],
    queryFn: hub.settings.getAiSettings,
    enabled: editable,
  });
  const missingRouter = providers.isSuccess && providers.data.score_router?.kind !== "d1_2b";
  const missingRx = providers.isSuccess && !providers.data.rx_selector;
  const missingText = providers.isSuccess && !providers.data.scribe;
  useEffect(() => () => request.current?.abort(), []);
  function startProposal() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setCancelled(false);
    return controller.signal;
  }
  const scribe = useMutation({
    mutationFn: async (signal: AbortSignal) => {
      await prepareProposals();
      signal.throwIfAborted();
      return hub.clinical.proposeScribe(encounterId, {}, signal);
    },
    onSuccess: (result, signal) => {
      if (signal.aborted) return;
      setRefreshError("");
      setSpeakerBaseline(null);
      setDraft(result);
    },
  });
  const scores = useMutation({
    mutationFn: ({ selectedId, signal }: { selectedId?: string; signal: AbortSignal }) =>
      hub.clinical.proposeScores(
        encounterId,
        selectedId ? { calculatorId: selectedId } : {},
        signal,
      ),
    onSuccess: (result, { signal }) => {
      if (signal.aborted) return;
      setRefreshError("");
      setCards(result);
    },
  });
  const rx = useMutation({
    mutationFn: (signal: AbortSignal) => hub.clinical.proposeRx(encounterId, {}, signal),
    onSuccess: (result, signal) => {
      if (signal.aborted) return;
      setRefreshError("");
      setPrescriptions(result);
    },
  });
  const generating = scribe.isPending || scores.isPending || rx.isPending;
  const approveScore = useMutation({
    mutationFn: (input: typeof ApproveScoreInput.Encoded) =>
      hub.clinical.approveScore(encounterId, input),
    onSuccess: async (score) => {
      const result = `${score.calculatorName}: ${score.scoreDisplay} · ${score.category}. ${score.interpretation}`;
      const existing = noteText(client.doc.getXmlFragment("default"));
      if (!existing.includes(result)) {
        if (!existing.includes("Escores e calculadoras"))
          appendSharedNote(client, "Escores e calculadoras", "heading");
        appendSharedNote(client, result);
      }
      await queries.invalidateQueries({ queryKey: ["chart", patient.id, "longitudinal"] });
    },
  });
  useEffect(
    () =>
      client.onProposal((event) => {
        if (event.proposal.encounterId !== encounterId || event.proposal.patientId !== patient.id)
          return;
        if (event.kind === "scribe") setDraft(event.proposal);
        if (event.kind === "score")
          setCards((current) => [
            ...current.filter((x) => x.calculatorId !== event.proposal.calculatorId),
            event.proposal,
          ]);
        if (event.kind === "rx")
          setPrescriptions((current) => [
            ...(current ?? []).filter((x) => x.protocolId !== event.proposal.protocolId),
            event.proposal,
          ]);
        void queries.invalidateQueries({
          queryKey: ["chart", patient.id, "transcripts", encounterId],
        });
      }),
    [client, encounterId, patient.id, queries],
  );
  const turns = (read.data ?? []).filter(
    (t) => t.patientId === patient.id && t.encounterId === encounterId,
  );
  const currentSpeakerStamp = read.isSuccess ? transcriptSpeakerStamp(turns) : null;
  if (
    sourceDraft?.grounding &&
    currentSpeakerStamp !== null &&
    speakerBaseline?.id !== sourceDraft.proposalId
  )
    setSpeakerBaseline({ id: sourceDraft.proposalId, stamp: currentSpeakerStamp });
  const speakerChanged =
    Boolean(sourceDraft?.grounding) &&
    read.isSuccess &&
    (!scribeClaimsMatchTranscripts(sourceDraft!, turns) ||
      (speakerBaseline?.id === sourceDraft!.proposalId &&
        speakerBaseline.stamp !== currentSpeakerStamp));
  const allPoints = turns.flatMap((t) => t.uncertainties ?? []);
  const closed = allPoints.filter((point) => point.status && point.status !== "open");
  const changedSources =
    sourceDraft?.grounding &&
    closed.some(
      (point) =>
        point.resolvedAt && Date.parse(point.resolvedAt) > Date.parse(sourceDraft.createdAt),
    );
  let draft = changedSources ? undefined : sourceDraft;
  for (const turn of turns) {
    if (!draft?.pendingReview?.length) break;
    for (const point of turn.uncertainties ?? []) {
      if (draft && point.status && point.status !== "open")
        draft = amendScribeReview(draft, point, turn.text);
    }
  }
  const regenerateId = sourceDraft && !draft ? sourceDraft.proposalId : undefined;
  const pending = [
    ...(sourceDraft?.pendingReview ?? []),
    ...cards.flatMap((card) => card.pendingReview ?? []),
    ...(prescriptions ?? []).flatMap((item) => item.pendingReview ?? []),
  ];
  const points = openAudioReviewPoints(turns, pending);
  const selected = points.find((p) => p.id === selection);
  const index = selected ? points.indexOf(selected) : -1;
  const refreshNeeded = (items: readonly PendingReviewItem[] | undefined) =>
    closed.some((point) => items?.some((item) => item.uncertaintyId === point.id));
  useEffect(() => {
    if (recording) return;
    const failRefresh = (error: unknown) =>
      setRefreshError(
        error instanceof Error ? error.message : "Não foi possível atualizar a proposta.",
      );
    const closedPoints = (read.data ?? [])
      .filter((t) => t.encounterId === encounterId && t.patientId === patient.id)
      .flatMap((t) => t.uncertainties ?? [])
      .filter((p) => p.status && p.status !== "open");
    const dependencies = (items?: readonly PendingReviewItem[]) =>
      closedPoints.filter((p) => items?.some((item) => item.uncertaintyId === p.id));
    if (regenerateId && !refreshes.current.has(regenerateId)) {
      refreshes.current.add(regenerateId);
      void hub.clinical
        .proposeScribe(encounterId)
        .then((updated) =>
          setDraft((current) => (current?.proposalId === regenerateId ? updated : current)),
        )
        .catch(failRefresh);
    }
    for (const card of cards) {
      if (!dependencies(card.pendingReview).length || refreshes.current.has(card.proposalId))
        continue;
      refreshes.current.add(card.proposalId);
      void hub.clinical
        .recalculateReviewedScore(encounterId, card.proposalId)
        .then((updated) =>
          setCards((current) =>
            current.map((old) => (old.proposalId === card.proposalId ? updated : old)),
          ),
        )
        .catch(failRefresh);
    }
    const changed =
      prescriptions?.filter(
        (p) => dependencies(p.pendingReview).length && !refreshes.current.has(p.proposalId),
      ) ?? [];
    if (changed.length) {
      for (const item of changed) refreshes.current.add(item.proposalId);
      void hub.clinical.proposeRx(encounterId).then(setPrescriptions).catch(failRefresh);
    }
  }, [hub, encounterId, patient.id, recording, read.data, regenerateId, cards, prescriptions]);
  const resolve = useMutation({
    mutationFn: ({ id, input }: { id: string; input: ResolveAcousticUncertaintyInput }) =>
      hub.clinical.resolveAcousticUncertainty(encounterId, id, input),
    onSuccess: async (resolved) => {
      setSelection(undefined);
      setRefreshError("");
      queries.setQueryData<typeof read.data>(
        ["chart", patient.id, "transcripts", encounterId],
        (previous) =>
          previous?.map((turn) =>
            turn.uncertainties?.some((p) => p.id === resolved.id)
              ? {
                  ...turn,
                  uncertainties: turn.uncertainties.map((p) =>
                    p.id === resolved.id ? resolved : p,
                  ),
                }
              : turn,
          ),
      );
      await queries.invalidateQueries({
        queryKey: ["chart", patient.id, "transcripts", encounterId],
      });
    },
    onError: () => {
      void read.refetch();
    },
  });
  const mark = (items: readonly PendingReviewItem[] | undefined, path: string) =>
    (items ?? [])
      .filter(
        (item) =>
          item.targetPath === path && points.some((point) => point.id === item.uncertaintyId),
      )
      .map((item) => (
        <Action
          key={item.uncertaintyId}
          label={`Confirmar trecho de áudio em ${reviewTargetLabel(path)}`}
          secondary
          onPress={() => setSelection(item.uncertaintyId)}
        />
      ));
  if (recording) return null;
  return (
    <Section title="Propostas clínicas">
      {generating && !cancelled && (
        <>
          <Message activity="analyze">
            Gerando proposta… O provedor configurado não retém os dados enviados.
          </Message>
          <Action
            secondary
            label="Cancelar geração"
            onPress={() => {
              request.current?.abort();
              setCancelled(true);
            }}
          />
        </>
      )}
      {cancelled && <Message>Geração cancelada.</Message>}
      {editable &&
        (missingText ||
          missingRx ||
          (missingRouter && discovery.preferences.data?.enabled !== false)) && (
          <>
            {missingText && (
              <Message>Configure o modelo de texto para redigir a partir da transcrição.</Message>
            )}
            {missingRouter && discovery.preferences.data?.enabled !== false && (
              <Message>Ative a seleção de escores ou escolha uma calculadora manualmente.</Message>
            )}
            {missingRx && (
              <Message>Configure a seleção de prescrições para receber sugestões.</Message>
            )}
            <Action
              secondary
              label="Configurar IA"
              onPress={() => open({ name: "settings", section: "ai" })}
            />
          </>
        )}
      {read.error && <Message error>{read.error.message}</Message>}
      {points.length > 0 && (
        <Action
          secondary
          label={
            points.length === 1
              ? "1 ponto de áudio para confirmar"
              : `${points.length} pontos de áudio para confirmar`
          }
          onPress={() => setSelection(points[0]!.id)}
        />
      )}
      {!!refreshError && (
        <Message error>{refreshError} Gere uma nova proposta para continuar a revisão.</Message>
      )}
      {resolve.error && <Message error>{resolve.error.message}</Message>}
      {selected && (
        <AudioReviewDialog
          hub={hub}
          key={selected.id}
          encounterId={encounterId}
          point={selected}
          targets={pending.filter((i) => i.uncertaintyId === selected.id)}
          index={index}
          total={points.length}
          busy={resolve.isPending || !editable}
          close={() => setSelection(undefined)}
          move={(offset) =>
            setSelection(points[(index + offset + points.length) % points.length]!.id)
          }
          resolve={(input) => resolve.mutate({ id: selected.id, input })}
        />
      )}
      {(
        [
          ["scribe", "Redigir"],
          ["scores", "Escores"],
          ["rx", "Prescrição"],
        ] as const
      ).map(([id, label]) => (
        <Action key={id} label={label} secondary={task !== id} onPress={() => setTask(id)} />
      ))}
      {task === "scribe" && (
        <>
          <Action
            label={scribe.isPending ? "Gerando rascunho clínico…" : "Gerar rascunho clínico"}
            loading={scribe.isPending}
            secondary
            disabled={!editable || generating || generatingAutomatically}
            onPress={() => scribe.mutate(startProposal())}
          />
          {scribe.error && !cancelled && <Message error>{scribe.error.message}</Message>}
          {speakerChanged && <Message error>{scribeSourceChangedMessage}</Message>}
          {!speakerChanged &&
            draft?.encounterId === encounterId &&
            draft.patientId === patient.id && (
              <>
                {keyedContent(draft.conflicts).map(({ key, value: conflict }) => (
                  <Message
                    key={key}
                    error
                  >{`Conflito em ${clinicalSectionLabel(conflict.field)}. Valor manual preservado.`}</Message>
                ))}
                {draft.generation === "sources" && (
                  <Message>
                    Organizado a partir das fontes registradas, sem geração por um modelo.
                  </Message>
                )}
                {Object.entries(draft.fieldReviews ?? {})
                  .filter(([, field]) => field.status !== "filled")
                  .map(([key, field]) => (
                    <Fragment key={key}>
                      <Message>{clinicalSectionLabel(key) + " — campo pendente"}</Message>
                      <Message>{field.reason}</Message>
                      {mark(draft.pendingReview, key)}
                    </Fragment>
                  ))}
                {!draft.grounding &&
                  Object.entries(draft.sections).map(([heading, text]) => (
                    <Fragment key={heading}>
                      <Message>{clinicalSectionLabel(heading)}</Message>
                      <Message>{text}</Message>
                    </Fragment>
                  ))}
                {draft.pendingReview?.map((p) => (
                  <Fragment key={p.uncertaintyId + ":" + p.targetPath}>
                    {mark([p], p.targetPath)}
                  </Fragment>
                ))}
                <ScribeClaimCards
                  key={[
                    draft.proposalId,
                    editable,
                    client.doc.clientID,
                    hub.http.accessEpoch(),
                  ].join(":")}
                  client={client}
                  hub={hub}
                  draft={draft}
                  editable={editable}
                  manualSections={manualSections}
                />
              </>
            )}
        </>
      )}
      {task === "scores" && (
        <>
          <Action
            label={
              scores.isPending && !scores.variables?.selectedId
                ? "Sugerindo escores…"
                : "Sugerir escores"
            }
            loading={scores.isPending && !scores.variables?.selectedId}
            secondary
            disabled={
              !editable ||
              generating ||
              generatingAutomatically ||
              missingRouter ||
              discovery.preferences.isPending ||
              discovery.preferences.data?.enabled === false
            }
            onPress={() => scores.mutate({ signal: startProposal() })}
          />
          {discovery.preferences.data?.enabled === false && (
            <Message>
              Descoberta automática desativada. Calcular sob demanda continua disponível.
            </Message>
          )}
          {discovery.change.error && <Message error>{discovery.change.error.message}</Message>}
          <SelectField
            label="Calcular sob demanda"
            options={[
              ["", "Selecione uma calculadora"],
              ...calculatorRegistry.map(({ id, name }) => [id, name] as const),
            ]}
            value={calculatorId}
            onChange={setCalculatorId}
            disabled={!editable || scores.isPending}
          />
          <Action
            label={
              scores.isPending && Boolean(scores.variables?.selectedId)
                ? "Calculando com IA…"
                : "Calcular com IA"
            }
            loading={scores.isPending && Boolean(scores.variables?.selectedId)}
            secondary
            disabled={!editable || generating || !calculatorId}
            onPress={() => scores.mutate({ selectedId: calculatorId, signal: startProposal() })}
          />
          {scores.error && !cancelled && <Message error>{scores.error.message}</Message>}
          {cards
            .filter((card) => card.patientId === patient.id && card.encounterId === encounterId)
            .map((score) => {
              const disabled =
                !editable ||
                !!score.pendingReview?.length ||
                approveScore.isPending ||
                approveScore.data?.proposalId === score.proposalId;
              const approvingThisScore =
                approveScore.isPending && approveScore.variables?.proposalId === score.proposalId;
              return (
                <Fragment key={score.proposalId}>
                  <Message>{score.calculatorName}</Message>
                  {refreshNeeded(score.pendingReview) ? (
                    <Message>
                      {refreshError
                        ? "O escore exige uma nova proposta."
                        : "Atualizando o escore após a revisão do áudio…"}
                    </Message>
                  ) : (
                    <>
                      {Object.entries(score.fields).map(([name, value]) => (
                        <Fragment key={name}>
                          <Message>{`${reviewTargetLabel("fields." + name)}: ${value.state === "Confirmed" ? humanizeValue(value.value) : value.state === "ExplicitlyDenied" ? "Negado explicitamente" : "Ausente"}`}</Message>
                          {mark(score.pendingReview, "fields." + name)}
                        </Fragment>
                      ))}
                      {score.kind === "computable" ? (
                        <>
                          <Message>{`${score.scoreDisplay} · ${score.category} · ${score.interpretation}`}</Message>
                          {score.trace ? (
                            <Message>{`Variante ${score.trace.variantLabel} (${score.trace.variantId}) · v${score.trace.clinicalVersion} · motor v${score.trace.engineVersion}`}</Message>
                          ) : null}
                          <Action
                            label={
                              approvingThisScore ? "Aprovando escore…" : "Revisar e aprovar escore"
                            }
                            loading={approvingThisScore}
                            secondary
                            disabled={disabled}
                            onPress={() =>
                              alert(
                                "Aprovar escore?",
                                score.calculatorName + "\n" + score.scoreDisplay,
                                [
                                  { text: "Cancelar", style: "cancel" },
                                  {
                                    text: "Confirmar aprovação",
                                    onPress: () =>
                                      approveScore.mutate({ proposalId: score.proposalId }),
                                  },
                                ],
                              )
                            }
                          />
                        </>
                      ) : (
                        <ScoreCompletion
                          card={score}
                          hub={hub}
                          disabled={disabled}
                          onApprove={(fields) =>
                            approveScore.mutate({ proposalId: score.proposalId, fields })
                          }
                        />
                      )}
                    </>
                  )}
                  <Action
                    label="Abrir calculadora completa"
                    secondary
                    onPress={() => open({ name: "calculator", calculatorId: score.calculatorId })}
                  />
                </Fragment>
              );
            })}
          {approveScore.error && <Message error>{approveScore.error.message}</Message>}
        </>
      )}
      {task === "rx" && (
        <>
          <Action
            label="Sugerir prescrições"
            secondary
            disabled={!editable || generating || generatingAutomatically || missingRx}
            onPress={() => rx.mutate(startProposal())}
          />
          {rx.error && !cancelled && <Message error>{rx.error.message}</Message>}
          {prescriptions?.length === 0 && <Message>Nenhuma proposta disponível.</Message>}
          {prescriptions
            ?.filter((p) => p.patientId === patient.id && p.encounterId === encounterId)
            .map((p) =>
              refreshNeeded(p.pendingReview) ? (
                <Message key={p.proposalId}>
                  {refreshError
                    ? "A prescrição exige uma nova proposta."
                    : "Atualizando a proposta de prescrição…"}
                </Message>
              ) : (
                <RxReview
                  key={p.proposalId}
                  props={props}
                  proposal={p}
                  connected={editable}
                  mark={(path) => mark(p.pendingReview, path)}
                />
              ),
            )}
        </>
      )}
    </Section>
  );
}
