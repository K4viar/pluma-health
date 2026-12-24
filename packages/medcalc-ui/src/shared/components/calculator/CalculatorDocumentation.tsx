import { DotSquare } from "@pluma/ui";
import { useEffect, useState, useCallback, useRef } from "react";
import type { CalculatorMetadata, CalculatorTool } from "../../../registry/contracts";
import {
  clinicalSourceHref,
  documentationSections,
  getInstrumentDocumentation,
  scientificEvidenceHref,
  sourceVerificationText,
  type ResolvedInstrumentDocumentation,
} from "@pluma/medcalc-core/registry/documentation";
import { loadInstrumentDocumentation } from "../../../registry/documentationLoader";

type DocumentationProps = { meta: CalculatorMetadata; tool?: CalculatorTool | undefined };

import config from "@pluma/medcalc-core/lean-engine/app.json";

export function DocumentationContent({ doc }: { doc: ResolvedInstrumentDocumentation }) {
  return (
    <>
      {documentationSections(doc).map((section) => (
        <section key={section.title}>
          <h3 className="font-bold">{section.title}</h3>
          {section.paragraphs?.map((text) => (
            <p key={text} className="mt-1 whitespace-pre-line break-words">
              {text}
            </p>
          ))}
          {section.items ? (
            <ul className="mt-1 list-disc space-y-2 pl-5">
              {section.items.map((text) => (
                <li key={text} className="break-words">
                  {text}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}
      <h3 className="font-bold">Fontes</h3>
      {doc.sources.length ? (
        <ul className="list-disc space-y-3 pl-5">
          {doc.sources.map((source) => {
            const href = clinicalSourceHref(source);
            const verification = sourceVerificationText(source);
            return (
              <li key={`${source.citation}/${href ?? ""}`}>
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="break-words text-sage-800 underline underline-offset-2 dark:text-sage-200"
                  >
                    {source.citation}
                    <span className="sr-only"> (abre em nova aba)</span>
                  </a>
                ) : (
                  source.citation
                )}
                {verification ? (
                  <p className="mt-1 text-xs leading-relaxed text-clinical-muted">{verification}</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p>Fonte bibliográfica ainda não registrada neste instrumento.</p>
      )}
      <p className="text-xs text-clinical-muted">
        A data da publicação citada ou da consulta técnica não é uma data de revisão clínica humana
        do MedCalc. Referências não representam certificação da implementação.
      </p>
    </>
  );
}

function LoadedDocumentation({ meta, tool }: DocumentationProps) {
  const evidenceHref = scientificEvidenceHref(config, meta, tool, import.meta.env?.BASE_URL ?? "/");
  const [outcome, setOutcome] = useState<DocumentationOutcome | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The full documentation JSON (and its decode worker) loads only when the
  // clinician shows intent: opening the details, or hovering/focusing its
  // summary. The metadata fallback below stays available without it.
  const [requested, setRequested] = useState(false);
  const state: DocumentationState =
    outcome?.meta === meta && outcome.tool === tool && outcome.attempt === attempt
      ? outcome.state
      : { status: "loading", doc: getInstrumentDocumentation(meta, tool) };
  const phase = useRef<DocumentationState["status"] | "idle">("idle");
  const retryAfterReconnect = useRef(false);
  const statusRef = useRef<HTMLOutputElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const focusedRetry = useRef<HTMLButtonElement | null>(null);
  const focusAfterRetry = useRef(false);
  const retry = useCallback(() => {
    if (phase.current !== "failed") return;
    phase.current = "loading";
    retryAfterReconnect.current = false;
    focusedRetry.current = retryRef.current;
    focusAfterRetry.current = document.activeElement === retryRef.current;
    setAttempt((previous) => previous + 1);
  }, []);
  useEffect(() => {
    if (!requested) return undefined;
    let isCurrent = true;
    phase.current = "loading";
    void loadInstrumentDocumentation(meta, tool)
      .then((doc) => {
        if (!isCurrent) return undefined;
        phase.current = "ready";
        retryAfterReconnect.current = false;
        return setOutcome({ meta, tool, attempt, state: { status: "ready", doc } });
      })
      .catch((error: unknown) => {
        if (!isCurrent) return;
        phase.current = "failed";
        setOutcome({
          meta,
          tool,
          attempt,
          state: {
            status: "failed",
            doc: getInstrumentDocumentation(meta, tool),
            message:
              error instanceof DOMException && error.name === "TimeoutError"
                ? "O carregamento da documentação excedeu o tempo limite. Tente novamente; os dados do caso foram mantidos."
                : "A documentação completa não pôde ser carregada. Reconecte ou tente novamente; este aviso não avalia as fontes clínicas nem altera os dados do caso.",
          },
        });
      });
    return () => {
      isCurrent = false;
    };
  }, [meta, tool, attempt, requested]);
  useEffect(() => {
    const onOnline = () => {
      if (phase.current === "loading") retryAfterReconnect.current = true;
      else if (phase.current === "failed") retry();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [retry]);
  useEffect(() => {
    if (state.status !== "failed" || !retryAfterReconnect.current || !navigator.onLine) return;
    retryAfterReconnect.current = false;
    retry();
  }, [state.status, retry]);
  useEffect(() => {
    if (state.status === "loading" || !focusAfterRetry.current) return;
    focusAfterRetry.current = false;
    if (
      state.status === "ready" &&
      (document.activeElement === focusedRetry.current || document.activeElement === document.body)
    )
      (statusRef.current ?? summaryRef.current)?.focus();
    focusedRetry.current = null;
  }, [state.status]);
  const { doc } = state;
  const statusMessage =
    state.status === "failed"
      ? state.message
      : "Carregando a documentação deste instrumento… O cálculo continua disponível.";
  return (
    <section
      id="references"
      aria-labelledby="references-title"
      data-documentation-state={requested ? state.status : "idle"}
      data-documentation-prepared={!!doc.prepared}
      className="mx-auto mt-5 max-w-6xl rounded-2xl border border-clinical-border bg-clinical-bg p-4 text-sm leading-relaxed text-clinical-text"
    >
      <h2 id="references-title" className="font-bold">
        Método, referências e limites
      </h2>
      <details
        className="mt-2"
        aria-busy={requested && state.status === "loading"}
        onToggle={(event) => {
          if (event.currentTarget.open) setRequested(true);
        }}
      >
        <summary
          ref={summaryRef}
          className="cursor-pointer py-2 font-semibold"
          onMouseEnter={() => setRequested(true)}
          onFocus={() => setRequested(true)}
        >
          Consultar documentação de {doc.name}
        </summary>
        <div id="references-content" className="mt-2 space-y-3">
          <p className="text-xs text-clinical-muted">{doc.review}</p>
          {evidenceHref ? (
            <p>
              <a
                href={evidenceHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block min-h-11 py-3 text-sage-800 underline underline-offset-2 dark:text-sage-200"
              >
                Fundamentação científica: regras, fontes e provas
                <span className="sr-only"> (abre em nova aba)</span>
              </a>
            </p>
          ) : null}
          {requested && state.status !== "ready" ? (
            <output
              id="references-status"
              ref={statusRef}
              aria-live="polite"
              aria-atomic="true"
              tabIndex={-1}
              className="flex items-center gap-2 rounded text-xs text-clinical-muted focus:outline-none focus:ring-2 focus:ring-sage-500 focus:ring-offset-2 focus:ring-offset-clinical-bg"
            >
              {state.status === "loading" ? (
                <DotSquare
                  animation="read"
                  size={16}
                  decorative
                  className="text-clinical-primary"
                />
              ) : null}
              <span>{statusMessage}</span>
            </output>
          ) : null}
          {requested &&
          (state.status === "failed" || (state.status === "loading" && attempt > 0)) ? (
            <button
              ref={retryRef}
              type="button"
              aria-disabled={state.status === "loading"}
              aria-controls="references-content"
              aria-describedby="references-status"
              className="min-h-11 rounded text-sage-800 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500 aria-disabled:cursor-wait aria-disabled:opacity-60 dark:text-sage-200"
              onClick={retry}
            >
              Tentar carregar a documentação novamente
            </button>
          ) : null}
          <DocumentationContent doc={doc} />
        </div>
      </details>
    </section>
  );
}

export function CalculatorDocumentation({ meta, tool }: DocumentationProps) {
  return (
    <LoadedDocumentation
      key={`${meta.id}/${tool?.id ?? ""}/${tool?.version ?? meta.version}`}
      meta={meta}
      tool={tool}
    />
  );
}
type DocumentationState =
  | { status: "loading" | "ready"; doc: ResolvedInstrumentDocumentation }
  | { status: "failed"; doc: ResolvedInstrumentDocumentation; message: string };

type DocumentationOutcome = {
  meta: CalculatorMetadata;
  tool: CalculatorTool | undefined;
  attempt: number;
  state: DocumentationState;
};
