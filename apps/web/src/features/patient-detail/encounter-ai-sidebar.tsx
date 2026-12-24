import type { ConfirmDocumentReview } from "@pluma/contracts/clinical/document-review";
import {
  extractProtocolDraftOptions,
  filterRxCatalog,
  formatRxConductText,
  rxSettingLabel,
  suggestReferenceProtocols,
  type RxSuggestionContext,
} from "@pluma/client-runtime/rx-library";
import { clinicalSectionLabel } from "@pluma/shared/rich-text";
import type { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import type { ComputableScoreCard, ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import type { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import type { RxProtocol } from "@pluma/contracts/rx/protocol";
import type { JsonValue } from "@pluma/contracts/shared";
import { EmbeddedScoreCard } from "@pluma/medcalc-ui/embedded-score-card.tsx";
import { DotCircle, DotSquare, keyedJsonItems, NoiseRings, RxProposalCard } from "@pluma/ui";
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
import { EmissionReviewDialog } from "./emission-review-dialog";
import { useChartCommitGuard } from "./chart-commit-guard";
import { getAccessEpoch } from "../../lib/access-scope";
import { stableJsonStringify } from "@pluma/shared/json";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BookOpen, FilePlus2, Plus, Search, Sparkles } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  Field,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
} from "../../components/ui/primitives";
import {
  clinicalApi,
  getAiSettings,
  listRxCatalog,
  getPatient,
  getConsultation,
  confirmDocumentReview,
  queryKeys,
} from "../../lib/api";
import { useAbortableRequest } from "../../lib/use-abortable-request";
import { useCalculatorDiscovery } from "../settings/calculator-discovery";
import { AiSetupLink } from "../settings/ai-setup-link";
import type { EncounterProposalEvent } from "./encounter-live";
import { ReviewLink, type EncounterAudioReview } from "./encounter-audio-review";
import { ReviewedEncounterProposal } from "./reviewed-encounter-proposal";
import type { RxDraftApplication } from "./rx-library";
import { ScribeReviewDocument } from "./scribe-review-document";
import { scoreSummary } from "./encounter-proposals";
import { EncounterCalculatorPicker } from "./encounter-calculators";

type ProposalKind = EncounterProposalEvent["kind"];
const emptyMessages: Record<ProposalKind, string> = {
  scribe: "Sem novas seções para revisar.",
  score: "Nenhum escore sugerido.",
  rx: "Nenhuma prescrição sugerida.",
};

export function EncounterAiSidebar({
  encounterId,
  aiChoiceAt,
  audioReview,
  liveProposals,
  receiveProposal,
  canInsert,
  generatingAutomatically,
  canPrescribe,
  isEditorReady,
  prepareProposals,
  onApplyScribe,
  onInsertScore,
  onScoreApproved,
  onPrescriptionApproved,
  clinicalContext,
  onApplyRxDraft,
}: {
  encounterId: string;
  aiChoiceAt: string | null;
  audioReview: EncounterAudioReview;
  liveProposals: Readonly<Record<string, EncounterProposalEvent>>;
  receiveProposal: (event: EncounterProposalEvent) => void;
  canInsert: boolean;
  generatingAutomatically: boolean;
  canPrescribe: boolean;
  isEditorReady: () => boolean;
  prepareProposals: () => Promise<void>;
  onApplyScribe: (proposal: ScribeDraftProposal) => Promise<boolean | null>;
  onInsertScore: (summary: string) => boolean;
  onScoreApproved: () => Promise<void>;
  onPrescriptionApproved: () => Promise<void>;
  clinicalContext?: RxSuggestionContext;
  onApplyRxDraft?: (application: RxDraftApplication) => void;
}) {
  const providers = useQuery({ queryKey: queryKeys.aiSettings, queryFn: getAiSettings });
  const discovery = useCalculatorDiscovery(canInsert);
  const discoveryEnabled = discovery.preferences.data?.enabled !== false;
  const missingScore =
    discoveryEnabled && providers.isSuccess && providers.data.score_router?.kind !== "d1_2b";
  const missingScoreExtractor = providers.isSuccess && !providers.data.score_extractor;
  const missingRx = providers.isSuccess && !providers.data.rx_selector;
  const request = useAbortableRequest();
  const [cancelled, setCancelled] = useState(false);
  const propose = useMutation({
    mutationFn: async ({
      kind,
      signal,
      calculatorId,
    }: {
      kind: ProposalKind;
      signal: AbortSignal;
      calculatorId?: string;
    }): Promise<EncounterProposalEvent[]> => {
      await prepareProposals();
      signal.throwIfAborted();
      switch (kind) {
        case "scribe":
          return [{ kind, proposal: await clinicalApi.proposeScribe(encounterId, {}, signal) }];
        case "score":
          return (
            await clinicalApi.proposeScores(
              encounterId,
              calculatorId ? { calculatorId } : {},
              signal,
            )
          ).map((proposal) => ({
            kind,
            proposal,
          }));
        case "rx":
          return (await clinicalApi.proposeRx(encounterId, {}, signal)).map((proposal) => ({
            kind,
            proposal,
          }));
      }

      throw new Error("O tipo de proposta clínica não está disponível.");
    },
    onSuccess: (events, { signal }) => {
      if (!signal.aborted) events.forEach(receiveProposal);
    },
  });

  const startProposal = (kind: ProposalKind, calculatorId?: string) => {
    setCancelled(false);
    propose.mutate({ kind, signal: request.start(), ...(calculatorId && { calculatorId }) });
  };
  const byKind = new Map<string, EncounterProposalEvent>();
  for (const event of Object.values(liveProposals)) {
    const id =
      event.kind === "scribe"
        ? "scribe"
        : event.kind === "score"
          ? "score:" + event.proposal.calculatorId
          : "rx:" + event.proposal.protocolId;
    const previous = byKind.get(id);
    if (
      previous?.kind === "scribe" &&
      event.kind === "scribe" &&
      previous.proposal.createdAt > event.proposal.createdAt
    )
      continue;
    byKind.set(id, event);
  }
  return (
    <aside data-testid="ephemeral-ai-sidebar" aria-label="Propostas de IA">
      <Panel>
        <SectionHeader title="Propostas de IA" />
        {(missingScore || missingScoreExtractor || missingRx) && (
          <p className="mb-3 text-sm text-clinical-muted">
            {(missingScore || missingScoreExtractor) && missingRx
              ? "Configure a seleção de escores e prescrições para usar as sugestões."
              : missingScoreExtractor
                ? "Configure a extração de escores para preencher calculadoras com IA, ou abra a calculadora diretamente no MedCalc."
                : missingScore
                  ? "Escolha uma calculadora ou ative a seleção automática em Recursos locais."
                  : "Configure a seleção de prescrições para usar a sugestão."}{" "}
            <AiSetupLink />.
          </p>
        )}
        <div className="grid gap-4">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              data-testid="scribe-merge-button"
              disabled={propose.isPending || generatingAutomatically || !canInsert}
              onClick={() => startProposal("scribe")}
            >
              Gerar rascunho clínico
            </Button>
            <Button
              variant="secondary"
              disabled={
                propose.isPending ||
                generatingAutomatically ||
                !canInsert ||
                missingScore ||
                !discoveryEnabled ||
                discovery.preferences.isPending
              }
              onClick={() => startProposal("score")}
            >
              Sugerir escores
            </Button>
            <EncounterCalculatorPicker
              disabled={propose.isPending || generatingAutomatically || !canInsert}
              onSelect={(id) => startProposal("score", id)}
            />
            <Button
              variant="secondary"
              disabled={propose.isPending || generatingAutomatically || !canInsert || missingRx}
              onClick={() => startProposal("rx")}
            >
              Sugerir prescrições
            </Button>
          </div>
          {!discoveryEnabled && (
            <p className="text-sm text-clinical-muted">
              A descoberta automática está desativada. Você pode escolher uma calculadora acima.
            </p>
          )}
          {discovery.change.error && (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              {discovery.change.error.message}
            </p>
          )}
          {propose.isPending && !cancelled ? (
            <div className="grid gap-3 rounded-xl border border-clinical-primary/25 bg-clinical-surface-subtle/80 p-3.5">
              <div className="flex items-center gap-3">
                {propose.variables?.kind === "scribe" ? (
                  <DotSquare
                    animation="edit"
                    size={36}
                    decorative
                    className="text-clinical-primary"
                  />
                ) : propose.variables?.kind === "score" ? (
                  <NoiseRings
                    animation="analyze"
                    size={36}
                    decorative
                    className="text-clinical-primary"
                  />
                ) : (
                  <DotCircle
                    animation="process"
                    size={36}
                    decorative
                    className="text-clinical-primary"
                  />
                )}
                <output className="grid min-w-0 gap-0.5 text-sm">
                  <span className="font-medium text-clinical-text">
                    {propose.variables?.kind === "scribe"
                      ? "Redigindo rascunho clínico…"
                      : propose.variables?.kind === "score"
                        ? "Analisando critérios e escores…"
                        : "Avaliando protocolos de prescrição…"}
                  </span>
                  <span className="text-xs text-clinical-muted">
                    Cloud ZDR segue a política de proteção configurada e autorizada.
                  </span>
                </output>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  request.cancel();
                  setCancelled(true);
                }}
              >
                Cancelar geração
              </Button>
            </div>
          ) : null}
          {cancelled && (
            <output className="block">
              Geração cancelada. Nenhuma proposta nova será aplicada.
            </output>
          )}
          {propose.isError && !cancelled ? (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              {propose.error.message} <AiSetupLink />.
            </p>
          ) : null}
          {propose.isSuccess && !propose.data.length && propose.variables && !cancelled ? (
            propose.variables.kind === "score" && propose.variables.calculatorId ? (
              <output className="block rounded-md border border-clinical-border bg-clinical-surface-subtle p-2.5 text-sm text-clinical-text">
                Ainda não há dados clínicos suficientes neste atendimento para preencher esta
                calculadora automaticamente. Registre a evolução ou sinais vitais, ou{" "}
                <Link
                  to="/calculators/$calculatorId"
                  params={{ calculatorId: propose.variables.calculatorId }}
                  className="font-medium text-clinical-primary underline underline-offset-4"
                >
                  abra no MedCalc
                </Link>
                .
              </output>
            ) : (
              <output className="block text-sm">{emptyMessages[propose.variables.kind]}</output>
            )
          ) : null}
          {[...byKind.values()].map((event) => (
            <ReviewedEncounterProposal
              key={event.proposal.proposalId}
              event={event}
              review={audioReview}
              regenerate={
                canInsert && !propose.isPending
                  ? () =>
                      startProposal(
                        event.kind,
                        event.kind === "score" ? event.proposal.calculatorId : undefined,
                      )
                  : undefined
              }
            >
              {(current) => {
                if (current.kind === "scribe")
                  return (
                    <ScribeReview
                      draft={current.proposal}
                      canInsert={canInsert}
                      review={audioReview}
                      onApply={() => onApplyScribe(current.proposal)}
                    />
                  );
                if (current.kind === "score")
                  return (
                    <ScoreReview
                      key={current.proposal.proposalId}
                      card={current.proposal}
                      discoveryExcluded={
                        discovery.preferences.data?.excludedIds.includes(
                          current.proposal.calculatorId,
                        ) ?? false
                      }
                      discoveryDisabled={discovery.change.isPending || !discovery.preferences.data}
                      onChangeDiscovery={(enabled) =>
                        discovery.change.mutate({
                          calculatorId: current.proposal.calculatorId,
                          enabled,
                        })
                      }
                      canInsert={canInsert}
                      isEditorReady={isEditorReady}
                      encounterId={encounterId}
                      onInsert={onInsertScore}
                      onApproved={onScoreApproved}
                      review={audioReview}
                    />
                  );
                return (
                  <RxReview
                    key={current.proposal.proposalId}
                    proposal={current.proposal}
                    encounterId={encounterId}
                    aiChoiceAt={aiChoiceAt}
                    canPrescribe={canPrescribe}
                    onApproved={onPrescriptionApproved}
                    review={audioReview}
                  />
                );
              }}
            </ReviewedEncounterProposal>
          ))}
        </div>
      </Panel>

      <ReferenceRxSuggestions
        canInsert={canInsert}
        canPrescribe={canPrescribe}
        onInsertConduct={onInsertScore}
        {...(clinicalContext ? { clinicalContext } : {})}
        {...(onApplyRxDraft ? { onApplyRxDraft } : {})}
      />
    </aside>
  );
}

const emptyRxCatalog: readonly RxProtocol[] = [];

function ReferenceRxSuggestions({
  clinicalContext,
  canInsert,
  canPrescribe,
  onInsertConduct,
  onApplyRxDraft,
}: {
  clinicalContext?: RxSuggestionContext;
  canInsert: boolean;
  canPrescribe: boolean;
  onInsertConduct: (summary: string) => boolean;
  onApplyRxDraft?: (application: RxDraftApplication) => void;
}) {
  const catalog = useQuery({ queryKey: ["rx-catalog"], queryFn: listRxCatalog });
  const [manualQuery, setManualQuery] = useState("");
  const [toggledCards, setToggledCards] = useState<Readonly<Record<string, boolean>>>({});
  const all = catalog.data?.protocols ?? emptyRxCatalog;

  const contextual = clinicalContext
    ? suggestReferenceProtocols(all, { ...clinicalContext, origin: "reference", maxResults: 4 })
    : [];
  const manualMatches = manualQuery.trim()
    ? filterRxCatalog(all, {
        setting: "",
        specialty: "",
        query: manualQuery,
        drug: "",
        origin: "reference",
      })
        .slice(0, 4)
        .map((protocol) => ({ protocol, matchedTerms: [] as readonly string[] }))
    : [];
  const displayed = manualQuery.trim() ? manualMatches : contextual;

  return (
    <Panel className="mt-2 grid gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="grid gap-0.5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-clinical-text">
            <BookOpen size={15} aria-hidden="true" className="text-clinical-primary" />
            Sugestões do acervo clínico
          </h3>
          <p className="text-xs text-clinical-muted">
            Correspondência local com a evolução. Preenchimento em rascunho com revisão obrigatória.
          </p>
        </div>
        {contextual.length > 0 && !manualQuery.trim() ? (
          <Badge tone="blue">{contextual.length}</Badge>
        ) : null}
      </div>

      <div className="relative">
        <Search
          size={14}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-clinical-muted"
        />
        <Input
          aria-label="Buscar nos protocolos de referência"
          className="pl-8 text-xs"
          placeholder="Buscar nos 132 protocolos (ex.: gota, herpes, cólica)..."
          value={manualQuery}
          onChange={(event) => setManualQuery(event.target.value)}
        />
      </div>

      {catalog.isPending ? (
        <LoadingNotice kind="load" size={16} className="text-xs text-clinical-muted">
          Carregando acervo clínico…
        </LoadingNotice>
      ) : displayed.length === 0 ? (
        <p className="text-xs text-clinical-muted">
          {manualQuery.trim()
            ? "Nenhum protocolo encontrado para esta busca."
            : "Descreva a queixa, hipótese ou evolução para ver sugestões do acervo clínico."}
        </p>
      ) : (
        <div className="grid gap-2.5">
          {displayed.map(({ protocol, matchedTerms }, index) => {
            const options = extractProtocolDraftOptions(protocol);
            const isOpen = toggledCards[protocol.protocolId] ?? index === 0;
            return (
              <details
                key={protocol.protocolId}
                open={isOpen}
                className="rounded-lg border border-clinical-border bg-clinical-surface-subtle p-2.5 text-xs"
              >
                <summary
                  onClick={(event) => {
                    event.preventDefault();
                    setToggledCards((current) => ({
                      ...current,
                      [protocol.protocolId]: !isOpen,
                    }));
                  }}
                  className="cursor-pointer list-none focus-visible:outline-2 focus-visible:outline-clinical-primary"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-semibold text-clinical-text">{protocol.name}</span>
                    <Badge tone="slate">{rxSettingLabel(protocol.careSetting)}</Badge>
                  </div>
                  {matchedTerms.length > 0 ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-clinical-muted">
                      <Sparkles size={11} aria-hidden="true" className="text-clinical-primary" />
                      <span>Relacionado a: {matchedTerms.slice(0, 3).join(", ")}</span>
                    </div>
                  ) : null}
                </summary>

                <div className="mt-2.5 grid gap-2 border-t border-clinical-border pt-2">
                  <p className="text-clinical-muted">{protocol.indications}</p>
                  {protocol.redFlags?.map((flag) => (
                    <p
                      key={flag}
                      className="rounded border border-clinical-danger/35 bg-clinical-danger-surface p-2 text-clinical-danger-ink"
                    >
                      {flag}
                    </p>
                  ))}
                  {options.length > 0 ? (
                    <div className="grid gap-2">
                      {options.slice(0, 5).map((option) => (
                        <div
                          key={option.id}
                          className="grid gap-1.5 rounded border border-clinical-border bg-clinical-surface p-2"
                        >
                          <div className="font-medium text-clinical-text">
                            {option.medicationName}
                            {option.dosage ? ` · ${option.dosage}` : ""}
                            {option.route ? ` · ${option.route}` : ""}
                          </div>
                          {option.frequency || option.duration ? (
                            <div className="text-clinical-muted">
                              {[option.frequency, option.duration].filter(Boolean).join(" · ")}
                            </div>
                          ) : null}
                          {option.instructions ? (
                            <p className="text-clinical-muted">{option.instructions}</p>
                          ) : null}
                          {option.caution ? (
                            <p className="rounded border border-clinical-warning/35 bg-clinical-warning-surface px-2 py-1 text-clinical-warning-ink">
                              {option.caution}
                            </p>
                          ) : null}
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {canPrescribe && onApplyRxDraft ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                  onApplyRxDraft({
                                    protocolName: protocol.name,
                                    isReference: true,
                                    option,
                                  })
                                }
                              >
                                <FilePlus2 size={13} />
                                Preencher rascunho
                              </Button>
                            ) : null}
                            {canInsert ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  onInsertConduct(formatRxConductText(protocol, option))
                                }
                              >
                                <Plus size={13} />
                                Inserir na evolução
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-clinical-muted">
                      Consulte o protocolo completo na Biblioteca clínica para detalhes adicionais.
                    </p>
                  )}
                </div>
              </details>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

function displayValue(value: JsonValue) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function ScribeReview({
  draft,
  review,
  canInsert,
  onApply,
}: {
  draft: ScribeDraftProposal;
  review: EncounterAudioReview;
  canInsert: boolean;
  onApply: () => Promise<boolean | null>;
}) {
  const [result, setResult] = useState<"applied" | "empty" | null>(null);
  return (
    <section className="grid gap-3 rounded-lg border border-clinical-border p-3">
      <h3 className="font-medium">Rascunho clínico para revisão</h3>
      {draft.generation === "sources" && (
        <p className="text-sm text-clinical-muted">
          Organizado a partir das fontes registradas, sem geração por um modelo.
        </p>
      )}
      <ScribeReviewDocument draft={draft} review={review} />
      {Object.entries(draft.fieldReviews ?? {})
        .filter(([, field]) => field.status !== "filled")
        .map(([key, field]) => (
          <div key={key} className="grid gap-1 rounded border border-clinical-warning p-2 text-sm">
            <strong>{clinicalSectionLabel(key)} — campo pendente</strong>
            <p>{field.reason}</p>
            {draft.pendingReview
              ?.filter((item) => item.targetPath === key)
              .map((item) => (
                <button
                  key={item.uncertaintyId}
                  type="button"
                  className="text-left underline"
                  disabled={!review.available}
                  onClick={() => review.open(item.uncertaintyId)}
                >
                  Revisar áudio
                </button>
              ))}
          </div>
        ))}
      {keyedJsonItems(draft.conflicts).map(({ item: conflict, key }) => (
        <div
          key={key}
          className="grid gap-1 rounded border border-clinical-warning p-2 text-sm break-words"
          data-testid="source-conflict-badge"
        >
          <div>
            <Badge tone="amber">Mantido texto manual</Badge>{" "}
            <strong>{clinicalSectionLabel(conflict.field)}</strong>
          </div>
          <p>
            <strong>Texto manual</strong> · {displayValue(conflict.manualValue)}
          </p>
          <p>
            <strong>
              {conflict.competingSource === "structured_chart"
                ? "Dados do prontuário"
                : "Transcrição"}
            </strong>{" "}
            · {displayValue(conflict.competingValue)}
          </p>
        </div>
      ))}
      {result ? (
        <output className="block text-sm">
          {result === "applied"
            ? "Seções inseridas na evolução."
            : "Nenhuma seção disponível para acrescentar."}
        </output>
      ) : (
        <Button
          variant="secondary"
          className="justify-self-start"
          disabled={
            !canInsert ||
            (draft.fieldReviews
              ? !Object.values(draft.fieldReviews).some((field) => field.status === "filled")
              : Boolean(draft.pendingReview?.length))
          }
          onClick={async () => {
            const applied = await onApply();
            if (applied !== null) setResult(applied ? "applied" : "empty");
          }}
        >
          Inserir seções sem conflito
        </Button>
      )}
    </section>
  );
}

function ScoreReview({
  card,
  review,
  encounterId,
  discoveryExcluded,
  discoveryDisabled,
  onChangeDiscovery,
  canInsert,
  isEditorReady,
  onInsert,
  onApproved,
}: {
  card: ScoreProposalCard;
  discoveryExcluded: boolean;
  discoveryDisabled: boolean;
  onChangeDiscovery: (enabled: boolean) => void;
  review: EncounterAudioReview;
  encounterId: string;
  canInsert: boolean;
  isEditorReady: () => boolean;
  onInsert: (summary: string) => boolean;
  onApproved: () => Promise<void>;
}) {
  const approve = useMutation({
    mutationFn: async ({ proposalId, fields }: ComputableScoreCard) => {
      if (!isEditorReady()) throw new Error("Aguarde a sincronização da evolução.");
      const score = await clinicalApi.approveScore(encounterId, {
        proposalId,
        ...(card.kind === "partial" && { fields }),
      });
      const inserted = onInsert(scoreSummary(score));
      await onApproved();
      if (!inserted)
        throw new Error("Escore aprovado. Reconecte o editor e tente inserir novamente.");
    },
  });
  return (
    <div className="grid gap-2">
      <EmbeddedScoreCard
        card={card}
        renderFieldReview={(name) =>
          card.pendingReview
            ?.filter((item) => item.targetPath === "fields." + name)
            .map((item) => <ReviewLink key={item.uncertaintyId} item={item} review={review} />)
        }
        approving={approve.isPending}
        approved={approve.isSuccess}
        {...(canInsert &&
          !card.pendingReview?.length && {
            onInsertIntoNote: (proposal: ComputableScoreCard) => approve.mutate(proposal),
          })}
      />
      {canInsert && (
        <Button
          variant="ghost"
          disabled={discoveryDisabled}
          onClick={() => onChangeDiscovery(discoveryExcluded)}
        >
          {discoveryExcluded
            ? "Voltar a sugerir automaticamente"
            : "Não sugerir esta calculadora automaticamente"}
        </Button>
      )}
      {approve.error ? (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {approve.error.message}
        </p>
      ) : null}
    </div>
  );
}

function RxReview({
  proposal,
  review,
  encounterId,
  aiChoiceAt,
  canPrescribe,
  onApproved,
}: {
  proposal: PrescriptionProposal;
  review: EncounterAudioReview;
  encounterId: string;
  aiChoiceAt: string | null;
  canPrescribe: boolean;
  onApproved: () => Promise<void>;
}) {
  const guard = useChartCommitGuard();
  const patientQuery = useQuery({
    queryKey: queryKeys.patient(proposal.patientId),
    queryFn: () => getPatient(proposal.patientId),
  });
  const patient = patientQuery.data?.patient;
  const subject =
    patient?.id === proposal.patientId
      ? { name: patient.fullName, cpf: patient.documentId, sourceHead: patient.revision.head }
      : null;
  const [options, setOptions] = useState(initialReviewOptions);
  const confirmation = useRef<ConfirmDocumentReview | null>(null);
  const [selection, setSelection] = useState(() =>
    proposal.medications.map((item) => ({ selected: !item.conditional, quantity: "" })),
  );
  const [prepared, setPrepared] = useState<{
    result: DocumentReviewResult;
    requestId: string;
    intent: string;
    warnings: string[];
  } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [reason, setReason] = useState("");
  const selected = proposal.medications.flatMap((item, index) => {
    const entry = selection[index];
    return entry?.selected ? [{ item, quantity: entry.quantity.trim() }] : [];
  });
  const selectionValid =
    selected.length > 0 &&
    new Set(selected.map(({ item }) => item.dcb)).size === selected.length &&
    selected.every(({ quantity }) => quantity.length > 0);
  const optionsError = subject
    ? reviewOptionsError(options, subject)
    : "Aguarde a identificação do paciente.";
  const blocked =
    proposal.blocked || proposal.alerts.some(({ severity }) => severity === "blocking");
  const epoch = getAccessEpoch();
  const intent = stableJsonStringify([
    epoch,
    proposal.proposalId,
    aiChoiceAt,
    selection,
    options,
    subject?.sourceHead,
    canPrescribe,
  ]);
  const live = useRef<string | null>(intent);
  useLayoutEffect(() => {
    live.current = intent;
    return () => {
      live.current = null;
    };
  }, [intent, live]);
  const currentReview = prepared?.intent === intent ? prepared : null;
  const assertIntent = (reviewedIntent: string) => {
    if (
      !canPrescribe ||
      blocked ||
      proposal.pendingReview?.length ||
      live.current !== reviewedIntent ||
      epoch === null ||
      getAccessEpoch() !== epoch
    )
      throw new Error("O contexto ou a seleção mudou. Revise novamente.");
    guard({ patientId: proposal.patientId, consultationId: encounterId });
  };
  const getVerifiedEncounter = async (reviewedIntent: string) => {
    assertIntent(reviewedIntent);
    const { consultation } = await getConsultation(encounterId);
    assertIntent(reviewedIntent);
    if (
      consultation.patientId !== proposal.patientId ||
      !matchesConsultationAiGrant(consultation, aiChoiceAt)
    )
      throw new Error("A escolha de IA ou o atendimento mudou.");
    return consultation;
  };
  const prepare = useMutation({
    mutationFn: async (reviewedIntent: string) => {
      if (!subject || !selectionValid)
        throw new Error("Confira os medicamentos e a identificação.");
      const encounter = await getVerifiedEncounter(reviewedIntent);
      const identityCheck = reviewIdentityCheck(options, subject);
      const editorScope = {
        kind: "active" as const,
        patientId: proposal.patientId,
        consultationId: encounterId,
        expectedEncounterUpdatedAt: encounter.updatedAt,
        expectedDraftRevision: null,
      };
      const result = await clinicalApi.prepareRxReview(encounterId, {
        proposalId: proposal.proposalId,
        selectedMedications: selected.map(({ item }) => item.dcb),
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
          medications: selected.map(({ item, quantity }) => ({
            medicationName: item.dcb,
            quantity,
          })),
        },
      });
      const current = await getVerifiedEncounter(reviewedIntent);
      if (current.updatedAt !== encounter.updatedAt)
        throw new Error("O atendimento mudou. Revise novamente.");
      return {
        result,
        requestId: crypto.randomUUID(),
        intent: reviewedIntent,
        warnings: [
          ...new Set(
            result.issues.filter((item) => item.severity === "warning").map((item) => item.message),
          ),
        ],
      };
    },
    onSuccess: (result) => {
      if (live.current !== result.intent) return;
      setPrepared(result);
      setAcknowledged(false);
      setReason("");
    },
  });
  const approve = useMutation({
    mutationFn: async (reviewed: NonNullable<typeof prepared>) => {
      const encounter = await getVerifiedEncounter(reviewed.intent);
      const scope = reviewed.result.snapshot.editorScope;
      if (
        reviewed.result.status !== "reviewable" ||
        scope.kind !== "active" ||
        scope.expectedEncounterUpdatedAt !== encounter.updatedAt
      )
        throw new Error("A revisão mudou ou está bloqueada.");
      const command = exactRxConfirmCommand(
        confirmation.current,
        reviewed.result,
        reviewed.requestId,
        acknowledged,
        reason,
      );
      confirmation.current = command;
      const result = await confirmDocumentReview(command);
      assertConfirmedRxReview(result, reviewed.result);
      return result;
    },
    onSuccess: async (_result, reviewed) => {
      if (live.current !== reviewed.intent) return;
      setPrepared(null);
      await onApproved();
    },
  });
  const busy = prepare.isPending || approve.isPending;
  const resetReview = () => {
    setPrepared(null);
    setAcknowledged(false);
    setReason("");
  };
  return (
    <div className="grid gap-2">
      {!blocked && canPrescribe && !approve.isSuccess ? (
        <fieldset className="grid gap-2" disabled={busy}>
          <legend className="text-sm font-medium">Medicamentos e quantidades para emissão</legend>
          {keyedJsonItems(proposal.medications).map(({ item, key }, index) => (
            <div className="grid gap-2" key={key}>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={selection[index]?.selected ?? false}
                  onChange={(event) => {
                    setSelection((current) =>
                      current.map((entry, i) =>
                        i === index ? { ...entry, selected: event.target.checked } : entry,
                      ),
                    );
                    resetReview();
                    approve.reset();
                  }}
                />
                Incluir {item.dcb}
                {item.conditional ? " (condicional)" : ""}
              </label>
              {selection[index]?.selected ? (
                <Field label={`Quantidade · ${item.dcb}`}>
                  <Input
                    value={selection[index]?.quantity ?? ""}
                    maxLength={120}
                    onChange={(event) => {
                      const quantity = event.target.value;
                      setSelection((current) =>
                        current.map((entry, i) => (i === index ? { ...entry, quantity } : entry)),
                      );
                      resetReview();
                    }}
                  />
                </Field>
              ) : null}
            </div>
          ))}
          {subject && (
            <DocumentReviewOptions
              options={options}
              subject={subject}
              disabled={busy}
              onChange={(value) => {
                setOptions(value);
                resetReview();
              }}
            />
          )}
          {optionsError && <p className="text-sm text-clinical-muted">{optionsError}</p>}
        </fieldset>
      ) : null}
      <RxProposalCard
        proposal={proposal}
        renderAudioReview={(path) =>
          proposal.pendingReview
            ?.filter((item) => item.targetPath === path)
            .map((item) => <ReviewLink key={item.uncertaintyId} item={item} review={review} />)
        }
        approving={busy}
        approvalLabel="Revisar emissão proposta"
        approved={approve.isSuccess}
        {...(canPrescribe &&
          !proposal.pendingReview?.length &&
          !blocked &&
          selectionValid &&
          !optionsError && { onApprove: () => prepare.mutate(intent) })}
        errorMessage={prepare.error?.message ?? approve.error?.message ?? null}
      />
      {currentReview && patient && (
        <EmissionReviewDialog
          title="Conferir emissão proposta"
          patient={patient}
          warnings={currentReview.warnings}
          alerts={currentReview.result.snapshot.prescriptionSafety?.alerts ?? []}
          blocked={currentReview.result.status === "blocked"}
          acknowledged={acknowledged}
          acknowledgementReason={reason}
          pending={approve.isPending}
          decisionLocked={approve.variables?.requestId === currentReview.requestId}
          error={approve.error}
          confirmLabel="Confirmar emissão"
          onAcknowledged={setAcknowledged}
          onAcknowledgementReason={setReason}
          onCancel={resetReview}
          onConfirm={() => approve.mutate(currentReview)}
        >
          <CanonicalDocumentReview review={currentReview.result} />
        </EmissionReviewDialog>
      )}
    </div>
  );
}
