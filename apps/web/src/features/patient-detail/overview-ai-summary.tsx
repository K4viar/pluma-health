import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import type { PatientOverviewSummary } from "@medsuite/contracts/ai/assistant";
import { Link } from "@tanstack/react-router";
import { Sparkles } from "lucide-react";
import { Button } from "../../components/ui/primitives";
import { useAccessScope } from "../../lib/access-scope";
import { getAiSettings, queryKeys } from "../../lib/api";
import { generatePatientOverviewSummary } from "../../lib/api/assistant";
import { formatDateTime } from "./helpers";

type RevisionSource = { id: string; type: "clinicalSummary" | "patientSafetyEntry" | "labResult" };

export function OverviewAiSummary({
  patientId,
  sourceVersion,
  ready,
  completedIds,
  revisionSources,
}: {
  patientId: string;
  sourceVersion: string;
  ready: boolean;
  completedIds: readonly string[];
  revisionSources: readonly RevisionSource[];
}) {
  const access = useAccessScope();
  if (access.blocked) return null;
  return (
    <SummaryRequest
      key={access.epoch + ":" + patientId}
      patientId={patientId}
      sourceVersion={sourceVersion}
      ready={ready}
      completedIds={completedIds}
      revisionSources={revisionSources}
      epoch={access.epoch}
    />
  );
}

function SummaryRequest({
  patientId,
  sourceVersion,
  ready,
  completedIds,
  revisionSources,
  epoch,
}: {
  patientId: string;
  sourceVersion: string;
  ready: boolean;
  completedIds: readonly string[];
  revisionSources: readonly RevisionSource[];
  epoch: number;
}) {
  const client = useQueryClient();
  const providers = useQuery({ queryKey: queryKeys.aiSettings, queryFn: getAiSettings });
  const queryKey = ["private", epoch, "patientOverviewAi", patientId] as const;
  const currentVersion = JSON.stringify([sourceVersion, providers.data]);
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
  const changed = result.data?.sourceVersion !== currentVersion;
  const data =
    !changed &&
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
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <Sparkles size={15} aria-hidden="true" />
          Síntese longitudinal por IA
        </h3>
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
              force.current = false;
              void result.refetch();
            }}
          >
            {result.data ? "Verificar atualização" : "Gerar síntese"}
          </Button>
        )}
        {data ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              force.current = true;
              void result.refetch();
            }}
          >
            Gerar novamente
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-clinical-muted">
        Prévia para conferência médica, baseada em registros selecionados. Não altera o prontuário.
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
                key={item.text}
                className="rounded-md border border-clinical-border p-2.5 min-w-0"
              >
                <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">
                  {item.text}
                </p>
                <details className="mt-1.5">
                  <summary className="cursor-pointer py-1 text-xs font-medium text-clinical-primary">
                    Conferir fontes ({item.citations.length})
                  </summary>
                  <ul className="mt-1 grid gap-2 border-l border-clinical-border pl-2">
                    {item.citations.map((source) => {
                      const revision = revisionSources.find(
                        (entry) => entry.id === source.sourceId,
                      );
                      return (
                        <li key={source.sourceId + ":" + source.title} className="min-w-0">
                          <p className="text-xs font-medium">{source.title}</p>
                          <p className="mt-0.5 whitespace-pre-wrap break-words text-xs text-clinical-muted [overflow-wrap:anywhere]">
                            {source.excerpt}
                          </p>
                          {completedIds.includes(source.sourceId) ? (
                            <Link
                              to="/patients/$patientId"
                              params={{ patientId }}
                              search={{ tab: "consulta", encounterId: source.sourceId }}
                              className="mt-1 inline-block text-xs text-clinical-primary underline"
                            >
                              Abrir atendimento original
                            </Link>
                          ) : revision ? (
                            <Link
                              to="/patients/$patientId"
                              params={{ patientId }}
                              search={{
                                tab: "revisoes",
                                record: revision.type + ":" + revision.id,
                              }}
                              className="mt-1 inline-block text-xs text-clinical-primary underline"
                            >
                              Ver registro e revisões
                            </Link>
                          ) : (
                            <Link
                              to="/patients/$patientId"
                              params={{ patientId }}
                              search={{ tab: "linha" }}
                              className="mt-1 inline-block text-xs text-clinical-primary underline"
                            >
                              Conferir na linha do tempo
                            </Link>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
          <p className="text-xs text-clinical-muted">
            Referências identificam os trechos selecionados pelo modelo, mas não garantem a exatidão
            da interpretação. Confira antes de utilizar.
          </p>
        </div>
      ) : null}
    </section>
  );
}
