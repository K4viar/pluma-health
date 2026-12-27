import { RevisionDetails } from "./revision-history";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { PatientOverviewSummary, OverviewOrigin } from "@pluma/contracts/ai/assistant";
import { Link } from "@tanstack/react-router";
import { Button } from "../../components/ui/primitives";
import { useAccessScope } from "../../lib/access-scope";
import { getAiSettings, queryKeys, listClinicalRevisions } from "../../lib/api";
import { generatePatientOverviewSummary, patientOverviewVersion } from "../../lib/api/assistant";
import { formatDateTime } from "./helpers";

function SourceVersion({ patientId, source }: { patientId: string; source: OverviewOrigin }) {
  const [open, setOpen] = useState(false);
  const kind = source.kind === "patientExtended" ? "patientCarePlan" : source.kind;
  const revisions = useQuery({
    queryKey: [...queryKeys.revisions(kind, source.sourceId), source.sourceHead],
    queryFn: () => listClinicalRevisions(kind, source.sourceId),
    enabled: open,
  });
  const match = revisions.data?.revisions.find(
    (r) =>
      r.patientId === patientId &&
      r.entityType === kind &&
      r.entityId === source.sourceId &&
      r.sourceHead === source.sourceHead,
  );
  return (
    <div>
      <Button size="sm" variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Fechar versão citada" : "Ver versão citada"}
      </Button>
      {open &&
        (revisions.error ? (
          <div role="alert" className="grid justify-items-start gap-2">
            Não foi possível carregar a versão citada.
            <Button size="sm" variant="secondary" onClick={() => void revisions.refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : revisions.isFetching ? (
          <output>Carregando versão…</output>
        ) : match ? (
          <RevisionDetails revision={match} />
        ) : (
          <p>Versão exata indisponível no histórico consultável.</p>
        ))}
    </div>
  );
}

export function OverviewAiSummary({
  patientId,
  sourceVersion,
  ready,
}: {
  patientId: string;
  sourceVersion: string;
  ready: boolean;
}) {
  const access = useAccessScope();
  if (access.blocked) return null;
  return (
    <SummaryRequest
      key={access.epoch + ":" + patientId}
      patientId={patientId}
      sourceVersion={sourceVersion}
      ready={ready}
      epoch={access.epoch}
    />
  );
}

function SummaryRequest({
  patientId,
  sourceVersion,
  ready,
  epoch,
}: {
  patientId: string;
  sourceVersion: string;
  ready: boolean;
  epoch: number;
}) {
  const client = useQueryClient();
  const providers = useQuery({ queryKey: queryKeys.aiSettings, queryFn: getAiSettings });
  const queryKey = ["private", epoch, "patientOverviewAi", patientId] as const;
  const currentVersion = JSON.stringify([sourceVersion, providers.data]);
  const [requested, setRequested] = useState(false);
  const version = useQuery({
    queryKey: [...queryKeys.workspaceRoot, "overview-version", patientId],
    queryFn: ({ signal }) => patientOverviewVersion(patientId, signal),
    enabled: requested,
    retry: false,
  });
  const force = useRef(false);
  const result = useQuery({
    queryKey,
    queryFn: async ({ signal }) => ({
      summary: await generatePatientOverviewSummary(
        patientId,
        signal,
        force.current
          ? undefined
          : client.getQueryData<{ summary: PatientOverviewSummary }>(queryKey)?.summary,
      ),
      sourceVersion: currentVersion,
    }),
    enabled: false,
    retry: false,
    gcTime: 10 * 60_000,
  });
  const changed =
    result.data?.sourceVersion !== currentVersion ||
    (version.isSuccess && result.data?.summary.snapshot !== version.data.snapshot);
  const data =
    requested &&
    !changed &&
    version.isSuccess &&
    !version.isFetching &&
    ready &&
    providers.isSuccess &&
    !providers.isFetching &&
    !!providers.data.scribe &&
    !result.isFetching &&
    !result.isError
      ? result.data?.summary
      : undefined;
  const missingProvider = providers.isSuccess && !providers.data.scribe;
  return (
    <section
      className="mt-3 border-t border-clinical-border pt-3"
      aria-label="Síntese longitudinal por IA"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Síntese longitudinal por IA</h3>
        {result.isFetching ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void client.cancelQueries({ queryKey, exact: true })}
          >
            Cancelar
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ai"
            disabled={!ready || missingProvider || !providers.isSuccess}
            onClick={() => {
              force.current = Boolean(result.data);
              setRequested(true);
              void version.refetch();
              void result.refetch();
            }}
          >
            {result.data ? "Gerar novamente" : "Gerar síntese"}
          </Button>
        )}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-clinical-muted">
        O modelo seleciona registros para conferência. A síntese não altera o prontuário nem cria
        pendências.
      </p>
      {missingProvider ? (
        <p className="mt-1 text-xs">
          Configure o modelo do Assistente Clínico nas{" "}
          <Link
            to="/settings"
            search={{ resource: "assistant" }}
            className="text-clinical-primary underline"
          >
            configurações
          </Link>
          .
        </p>
      ) : null}
      {providers.isError ? (
        <p role="alert" className="mt-1 text-xs text-clinical-danger-ink">
          Não foi possível consultar a configuração da IA.{" "}
          <Button size="sm" variant="ghost" onClick={() => void providers.refetch()}>
            Tentar novamente
          </Button>
        </p>
      ) : null}
      {!ready ? (
        <p className="mt-1 text-xs text-clinical-muted">
          Aguarde o carregamento dos registros clínicos.
        </p>
      ) : null}
      {result.isFetching ? (
        <output className="mt-2 block text-sm">Gerando síntese dos registros…</output>
      ) : null}
      {version.isError && (
        <p role="alert">Não foi possível conferir as fontes: {version.error.message}</p>
      )}
      {result.isError ? (
        <p role="alert" className="mt-2 text-sm text-clinical-danger-ink">
          {result.error.message}
        </p>
      ) : null}
      {result.data && changed ? (
        <output className="mt-2 block text-sm text-clinical-muted">
          Os registros foram alterados. Gere uma nova síntese.
        </output>
      ) : null}
      {data ? (
        <div className="mt-3 grid gap-2">
          <p className="text-xs text-clinical-muted">
            Gerada em {formatDateTime(data.generatedAt)} · {data.includedSources} trechos
            consultados
            {data.omittedSources ? ` · ${data.omittedSources} registros fora do recorte` : ""}
            {data.truncatedSources ? ` · ${data.truncatedSources} trechos abreviados` : ""}.
          </p>
          {!data.items.length ? (
            <p className="text-sm">
              Não há síntese disponível a partir dos registros selecionados.
            </p>
          ) : null}
          <ul className="grid gap-2">
            {data.items.map((item) => (
              <li
                key={JSON.stringify([item.origin, item.text])}
                className="rounded-md border border-clinical-border p-2.5 min-w-0"
              >
                <p className="text-xs font-medium">
                  {item.citations[0]?.title ?? "Registro selecionado"}
                </p>
                <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">
                  {item.origin ? (item.citations[0]?.excerpt ?? item.text) : item.text}
                </p>
                <details className="mt-1.5">
                  <summary className="cursor-pointer py-1 text-xs font-medium text-clinical-primary">
                    Conferir fontes ({item.citations.length})
                  </summary>
                  {item.origin && <SourceVersion patientId={patientId} source={item.origin} />}
                  <ul className="mt-1 grid gap-2 border-l border-clinical-border pl-2">
                    {item.citations.map((source) => (
                      <li className="min-w-0" key={source.sourceId + ":" + source.title}>
                        <p className="text-xs font-medium">{source.title}</p>
                        <p className="text-xs whitespace-pre-wrap break-words">{source.excerpt}</p>
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
          {!!data.followUps?.length && (
            <section aria-label="Acompanhamentos documentados">
              <h4 className="text-sm font-medium">Acompanhamentos documentados para conferência</h4>
              <ul>
                {data.followUps.map((f) => (
                  <li key={f.origin.rowId ?? f.origin.sourceId}>
                    <details>
                      <summary>
                        {f.status}: {f.title}
                        {f.order ? " · item " + (f.order.occurrence + 1) : ""}
                      </summary>
                      <p>{f.due ? "Prazo registrado: " + f.due : "Sem prazo registrado"}</p>

                      <SourceVersion patientId={patientId} source={f.origin} />
                    </details>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : null}
    </section>
  );
}
