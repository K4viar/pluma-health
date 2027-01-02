import { knownInputs, reviewScoreInputs } from "@pluma/medcalc-core/calculator-fields";
import {
  formatScoreUnitLabel,
  type ComputableScoreCard,
  type EvidenceRef,
  type PartialScoreCard,
  type ScoreProposalCard,
  type TriStateField,
} from "@pluma/contracts";
import { NoiseRings } from "@pluma/ui";
import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { CalculatorActionButton } from "./shared/components/calculator/CalculatorActionButton";
import { CalculatorLoadingPanel } from "./shared/components/calculator/CalculatorLoading";
import {
  calculatorInteractiveFocusClassName,
  calculatorToneStyles,
} from "./shared/components/calculator/styles";
import {
  displayFieldValue,
  ScoreFieldInputs,
  scoreFieldLabel,
  useScoreFieldMetadata,
} from "./score-card-fields";
import {
  recalculateScore,
  referencesFor,
  updateScoreInput,
  type FieldValue,
  type ScoreInputs,
} from "./score-card-model";

export type EmbeddedScoreCardProps = {
  card: ScoreProposalCard;
  renderFieldReview?: (name: string) => React.ReactNode;
  onInsertIntoNote?: (card: ComputableScoreCard) => void | Promise<void>;
  onApproveScore?: (card: ComputableScoreCard) => void | Promise<void>;
  onRecalculated?: (updated: ComputableScoreCard) => void;
  approving?: boolean;
  approved?: boolean;
  className?: string;
};

const FullCalculator = lazy(() => import("./score-card-full-calculator"));

const stateLabels: Record<TriStateField["state"], string> = {
  Confirmed: "Confirmado",
  ExplicitlyDenied: "Negado explicitamente",
  Missing: "Ausente",
};

const sourceLabels: Record<EvidenceRef["sourceKind"], string> = {
  manual_note: "Anotação manual",
  structured_chart: "Prontuário estruturado",
  audio_transcript: "Transcrição de áudio",
  lab_result: "Resultado laboratorial",
  vital_sign: "Sinal vital",
  clinician_input: "Informado pelo profissional",
};

function severityBadge(severity: string) {
  switch (severity) {
    case "low":
      return { text: "Baixa", tone: "success" } as const;
    case "moderate":
      return { text: "Moderada", tone: "warning" } as const;
    case "high":
      return { text: "Alta", tone: "danger" } as const;
    case "critical":
      return { text: "Crítica", tone: "danger" } as const;
    case "none":
      return { text: "Sem alerta", tone: "neutral" } as const;
    case "info":
      return { text: "Informativa", tone: "info" } as const;
    default:
      return { text: "Gravidade não classificada", tone: "neutral" } as const;
  }
}

function FieldEvidence({ name, field }: { name: string; field: TriStateField }) {
  const { evidence } = field;
  return (
    <details className="min-w-0">
      <summary
        className={`w-fit max-w-full cursor-pointer rounded-md border border-clinical-border-strong bg-clinical-surface-subtle px-2.5 py-1 text-xs text-clinical-text ${calculatorInteractiveFocusClassName}`}
      >
        <span className="font-medium">{scoreFieldLabel(name)}</span> · {stateLabels[field.state]}
        {field.state === "Confirmed" ? ` · ${displayFieldValue(field.value)}` : ""}
      </summary>
      <dl className="mt-1 space-y-1 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3 text-sm text-clinical-text">
        <div>
          <dt className="font-semibold">Fonte</dt>
          <dd>{sourceLabels[evidence.sourceKind]}</dd>
        </div>
        {evidence.sourceId !== null ? (
          <div>
            <dt className="font-semibold">Identificador da fonte</dt>
            <dd>{evidence.sourceId}</dd>
          </div>
        ) : null}
        {evidence.excerpt ? (
          <div>
            <dt className="font-semibold">Trecho</dt>
            <dd>{evidence.excerpt}</dd>
          </div>
        ) : null}
        {evidence.checkedSources ? (
          <div>
            <dt className="font-semibold">Fontes consultadas</dt>
            <dd>{evidence.checkedSources.join(", ")}</dd>
          </div>
        ) : null}
        {evidence.timestampMs !== undefined ? (
          <div>
            <dt className="font-semibold">Posição na fonte</dt>
            <dd>{evidence.timestampMs} ms</dd>
          </div>
        ) : null}
        {evidence.note ? (
          <div>
            <dt className="font-semibold">Observação</dt>
            <dd>{evidence.note}</dd>
          </div>
        ) : null}
        {field.state === "Missing" && field.reason ? (
          <div>
            <dt className="font-semibold">Motivo</dt>
            <dd>{field.reason}</dd>
          </div>
        ) : null}
      </dl>
    </details>
  );
}

function PartialScoreFields({
  card,
  values,
  onRecalculated,
  onDraftChange,
}: {
  card: PartialScoreCard;
  values: ScoreInputs;
  onRecalculated: (updated: ComputableScoreCard) => void;
  onDraftChange: (values: ScoreInputs) => void;
}) {
  const metadata = useScoreFieldMetadata(card.calculatorId);
  const version = useRef(0);
  const invalidFields = useRef(new Set<string>());
  const [status, setStatus] = useState<{ kind: "pending" } | { kind: "error"; message: string }>();
  useEffect(
    () => () => {
      version.current += 1;
    },
    [],
  );

  async function calculateDraft(draft: ScoreInputs) {
    const request = ++version.current;
    setStatus(undefined);
    if (!metadata) return;
    if (invalidFields.current.size > 0) {
      setStatus({
        kind: "error",
        message: "Corrija os campos com formato inválido antes de calcular.",
      });
      return;
    }
    const review = reviewScoreInputs(card, metadata.schema, draft);
    if (review.conflicts.length) {
      setStatus({
        kind: "error",
        message: "Informe apenas uma das medidas alternativas (ex.: FC ou RR, não ambos).",
      });
      return;
    }
    if (review.missing.length) return;
    setStatus({ kind: "pending" });

    let result: ComputableScoreCard;
    try {
      result = await recalculateScore(card, review.values, review.fields);
    } catch (error) {
      if (request === version.current) {
        setStatus({
          kind: "error",
          message: error instanceof Error ? error.message : "Não foi possível calcular o escore.",
        });
      }
      return;
    }
    if (request === version.current) onRecalculated(result);
  }

  function update(id: string, value: FieldValue | undefined) {
    const draft = updateScoreInput(values, id, value);
    onDraftChange(draft);
    void calculateDraft(draft);
  }

  const review = metadata ? reviewScoreInputs(card, metadata.schema, values) : undefined;
  return (
    <section
      aria-label="Dados pendentes"
      aria-busy={status?.kind === "pending"}
      className="space-y-2"
    >
      <h4 className="font-semibold">Dados pendentes</h4>
      {card.interimUnavailable && (
        <p role="alert">
          Avaliação parcial indisponível. Nenhum total calculado. Revise a segurança clínica
          diretamente.
        </p>
      )}
      {card.interimInterpretation ? (
        <div role="alert">
          <p className="font-medium">Avaliação parcial — sem escore total</p>
          <p>{card.interimInterpretation.summary}</p>
          {card.interimInterpretation.warnings?.map((w) => (
            <p key={w.message}>{w.message}</p>
          ))}
        </div>
      ) : null}
      {metadata && review ? (
        <ScoreFieldInputs
          metadata={metadata.fields}
          ids={review.editable}
          values={values}
          onChange={update}
          onFormatError={(id, hasError) => {
            if (hasError) invalidFields.current.add(id);
            else invalidFields.current.delete(id);
          }}
        />
      ) : metadata === null ? (
        <p role="alert">Os campos da calculadora estão indisponíveis.</p>
      ) : (
        <CalculatorLoadingPanel label="Carregando campos da calculadora" />
      )}
      {status?.kind === "pending" ? (
        <output className="inline-flex items-center gap-2 text-sm text-clinical-text">
          <NoiseRings animation="analyze" size={20} decorative className="text-clinical-primary" />
          <span>Calculando escore…</span>
        </output>
      ) : null}
      {status?.kind === "error" ? (
        <>
          <p role="alert">{status.message}</p>
          <CalculatorActionButton onClick={() => calculateDraft(values)}>
            Calcular novamente
          </CalculatorActionButton>
        </>
      ) : null}
    </section>
  );
}

function ScoreSummary({ card }: { card: ComputableScoreCard }) {
  const severity = severityBadge(card.severity);
  const { engineStamp } = card;
  const references = referencesFor(card);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="font-mono text-xl font-semibold tabular-nums text-clinical-text">
          {card.scoreDisplay}
        </strong>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${calculatorToneStyles[severity.tone].badge}`}
        >
          {severity.text}
        </span>
      </div>
      <p className="font-medium text-clinical-text">{card.category}</p>
      {card.interpretation !== card.category ? (
        <p className="text-sm text-clinical-muted">{card.interpretation}</p>
      ) : null}
      <p className="inline-block rounded-sm border border-clinical-border bg-clinical-surface-subtle px-2 py-0.5 font-mono text-[11px] tabular-nums text-clinical-muted">
        Motor {engineStamp.engine} · v{engineStamp.engineVersion} · Calculadora v
        {card.calculatorVersion}
        {card.trace ? ` · Variante ${card.trace.variantId}` : ""}
        {engineStamp.leanProofArtifact ? ` · ${engineStamp.leanProofArtifact}` : ""}
        {" · "}
        <time dateTime={engineStamp.computedAt}>
          {new Date(engineStamp.computedAt).toLocaleString("pt-BR")}
        </time>
      </p>
      {card.trace ? (
        <details>
          <summary
            className={`w-fit cursor-pointer rounded text-xs text-clinical-muted ${calculatorInteractiveFocusClassName}`}
          >
            Rastreabilidade técnica ({card.trace.variantLabel})
          </summary>
          <dl className="mt-1 space-y-1 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3 text-xs text-clinical-text">
            <div>
              <dt className="font-semibold">Variante / instrumento</dt>
              <dd>
                {card.trace.variantLabel} ({card.trace.variantId}) · {card.trace.calculatorName}
              </dd>
            </div>
            <div>
              <dt className="font-semibold">Unidade do resultado</dt>
              <dd>{formatScoreUnitLabel(card.trace.result.unit)}</dd>
            </div>
            <div>
              <dt className="font-semibold">Método</dt>
              <dd>{card.trace.method}</dd>
            </div>
            <div>
              <dt className="font-semibold">População</dt>
              <dd>{card.trace.population}</dd>
            </div>
            {card.trace.selectors.length > 0 ? (
              <div>
                <dt className="font-semibold">Seletores</dt>
                <dd>
                  {card.trace.selectors
                    .map(
                      (selector) =>
                        `${selector.key}=${selector.value} (${selector.origin === "default" ? "padrão do motor" : selector.origin === "engine_selected" ? "selecionado pelo motor" : "explícito"})`,
                    )
                    .join(" · ")}
                </dd>
              </div>
            ) : null}
            <div>
              <dt className="font-semibold">Entradas utilizadas</dt>
              <dd>
                {card.trace.effectiveInputs
                  .map(
                    (input) =>
                      `${scoreFieldLabel(input.field)}: ${displayFieldValue(input.value)} (${input.origin === "default" ? "padrão" : "explícito"}; ${formatScoreUnitLabel(input.unit)})`,
                  )
                  .join(" · ")}
              </dd>
            </div>
          </dl>
        </details>
      ) : null}
      {references.length ? (
        <details>
          <summary
            className={`w-fit cursor-pointer rounded ${calculatorInteractiveFocusClassName}`}
          >
            Referências
          </summary>
          <ul className="list-disc ps-5 text-sm">
            {references.map((citation) => (
              <li key={citation}>{citation}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function EmbeddedScoreCard(props: EmbeddedScoreCardProps) {
  const [source, setSource] = useState({ card: props.card, revision: 0 });
  if (source.card !== props.card) setSource({ card: props.card, revision: source.revision + 1 });
  return <ScoreCard key={source.revision} {...props} />;
}

function ScoreCard({
  card,
  onInsertIntoNote,
  onApproveScore,
  onRecalculated,
  renderFieldReview,
  approving,
  approved,
  className,
}: EmbeddedScoreCardProps) {
  const [completed, setCompleted] = useState<ComputableScoreCard>();
  const [draft, setDraft] = useState<ScoreInputs>({});
  const [drawerOpen, setDrawerOpen] = useState(false);
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const current = completed ?? card;
  const insert = onInsertIntoNote ?? onApproveScore;

  return (
    <article
      className={`soft-shadow space-y-2.5 break-words rounded-lg border border-clinical-border bg-clinical-surface p-3 text-clinical-text ${className ?? ""}`}
      data-testid="embedded-score-card"
      data-calculator-id={current.calculatorId}
      data-card-kind={current.kind}
    >
      <h3 className="text-[15px] font-medium tracking-[-0.02em] text-clinical-text">
        {current.calculatorName}
      </h3>
      {current.kind === "computable" ? <ScoreSummary card={current} /> : null}
      <section aria-label="Evidências dos campos" className="flex flex-wrap items-start gap-2">
        {Object.entries(current.fields).map(([name, field]) => (
          <div key={name} className="grid min-w-0 gap-1">
            <FieldEvidence name={name} field={field} />
            {renderFieldReview?.(name)}
          </div>
        ))}
      </section>
      {current.kind === "partial" ? (
        <PartialScoreFields
          key={current.calculatorVersion}
          card={current}
          values={draft}
          onDraftChange={setDraft}
          onRecalculated={(updated) => {
            setCompleted(updated);
            onRecalculated?.(updated);
          }}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        {current.kind === "computable" ? (
          <CalculatorActionButton
            variant="primary"
            tone="sage"
            data-testid="score-insert-button"
            disabled={approved || !insert}
            loading={approving ?? false}
            onClick={() => insert?.(current)}
          >
            {approved ? "Inserido na evolução" : approving ? "Inserindo…" : "+ Inserir na evolução"}
          </CalculatorActionButton>
        ) : null}
        <CalculatorActionButton
          data-testid="score-open-full-drawer"
          aria-haspopup="dialog"
          onClick={() => {
            dialog.current?.showModal();
            setDrawerOpen(true);
          }}
        >
          Abrir calculadora completa
        </CalculatorActionButton>
      </div>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onClose={() => setDrawerOpen(false)}
        className="app-dialog-persistent m-auto max-h-[90dvh] w-[min(96vw,72rem)] max-w-none overflow-auto rounded-xl border border-clinical-border bg-clinical-surface-elevated p-5 text-clinical-text shadow-xl backdrop:bg-clinical-bg/70"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h4 id={titleId} className="text-lg font-semibold">
            {current.calculatorName}
          </h4>
          <CalculatorActionButton onClick={() => dialog.current?.close()}>
            Fechar calculadora
          </CalculatorActionButton>
        </div>
        {drawerOpen ? (
          <Suspense fallback={suspenseFallback}>
            <FullCalculator
              card={current}
              initialValues={
                current.kind === "computable"
                  ? knownInputs(current.fields)
                  : { ...knownInputs(current.fields), ...draft }
              }
            />
          </Suspense>
        ) : null}
      </dialog>
    </article>
  );
}

const suspenseFallback = <CalculatorLoadingPanel label="Carregando calculadora" />;
