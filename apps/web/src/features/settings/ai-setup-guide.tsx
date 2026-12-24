import { Link } from "@tanstack/react-router";
import type { AiSetupStatus, PublicClinicianAiSettings } from "@pluma/contracts/ai/provider-config";
import { DotCircle } from "@pluma/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Badge, Button, Field, Select } from "../../components/ui/primitives";
import { clinicalApi, queryKeys } from "../../lib/api";
import { localResourceQuery } from "./local-resource-query";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";

const resources = [
  ["nemotron", "Nemotron", "Transcrição e separação de vozes"],
  ["d1_2b", "Liquid d1-2B", "Seleção de escores e prescrições"],
  ["openmed_pii", "OpenMed PII", "Pseudonimização local quando exigida"],
  ["ocr", "OCR local", "Leitura de laudos"],
] as const;

export function AiSetupGuide({
  saved,
  manage,
  onUseInstalled,
  hasEmptyTextRoles,
  onFill,
}: {
  saved: typeof PublicClinicianAiSettings.Type;
  manage: boolean;
  onUseInstalled: (files: AiSetupStatus["files"]) => void;
  hasEmptyTextRoles: boolean;
  onFill: (baseUrl: string, model: string) => void;
}) {
  const inspection = useMutation({ mutationFn: clinicalApi.inspectAiSetup });
  const services = useQuery({
    queryKey: queryKeys.aiServicesStatus,
    queryFn: clinicalApi.getAiServicesStatus,
    retry: false,
  });
  const local = useQuery({ ...localResourceQuery, enabled: manage, retry: false });
  const [chosen, setChosen] = useState("");
  const status = inspection.data;
  const canUseInstalled =
    status &&
    ((!saved.stt && status.files.nemotron) ||
      (!saved.deidentifier && status.files.openmed_pii) ||
      ((!saved.score_router || !saved.rx_selector) && status.files.d1_2b));
  const ready = status?.localText.kind === "ready" ? status.localText : undefined;
  const model = ready?.models.includes(chosen)
    ? chosen
    : ready?.models.length === 1
      ? (ready.models[0] ?? "")
      : "";

  return (
    <section
      aria-labelledby="prepare-ai-title"
      className="grid min-w-0 gap-3 rounded-lg border border-clinical-border p-3"
    >
      <div>
        <h3 id="prepare-ai-title" className="font-semibold">
          IA no servidor da clínica
        </h3>
        <p className="mt-1 text-sm text-clinical-muted">
          {manage && local.data?.supported
            ? "Instale, teste e ative cada recurso no computador da clínica. As funções ativas ficam disponíveis para os dispositivos conectados."
            : "O computador da clínica executa os modelos locais. Peça ao administrador para instalar e ativar os recursos que faltam."}
        </p>
      </div>
      {services.isPending ? <RowsSkeleton label="Consultando os recursos de IA" rows={3} /> : null}
      {services.isError ? (
        <ErrorNotice
          error={services.error}
          message="Não foi possível verificar os serviços de IA."
          onRetry={() => void services.refetch()}
        />
      ) : null}
      {services.data && (
        <ul className="grid gap-x-5 sm:grid-cols-2" aria-label="Estado dos serviços de IA">
          {services.data.services.map((item) => (
            <li
              key={item.id}
              className="flex min-w-0 flex-wrap items-center justify-between gap-1 border-t border-clinical-border py-2 text-sm"
            >
              <div className="min-w-0">
                <span className="font-medium">{item.label}</span>
                {item.state !== "unconfigured" && (
                  <p className="break-words text-xs text-clinical-muted [overflow-wrap:anywhere]">
                    {item.state === "disconnected" ? item.detail : item.providerLabel}
                  </p>
                )}
              </div>
              <Badge
                tone={
                  item.state === "connected"
                    ? "green"
                    : item.state === "disconnected"
                      ? "amber"
                      : "slate"
                }
              >
                {
                  {
                    connected: "Disponível",
                    configured: "Configurado",
                    disconnected: "Indisponível",
                    unconfigured: "Sem configuração",
                  }[item.state]
                }
              </Badge>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {manage && local.data?.supported && (
          <Link
            to="/settings"
            search={{ section: "resources" }}
            className="btn-primary inline-flex min-h-9 items-center rounded-md px-3 text-sm font-medium"
          >
            Instalar ou ativar recursos
          </Link>
        )}
        <Button
          type="button"
          variant="secondary"
          disabled={inspection.isPending}
          onClick={() => {
            void services.refetch();
            inspection.mutate();
          }}
        >
          {inspection.isPending ? (
            <>
              <DotCircle animation="ping" size={16} decorative className="text-clinical-primary" />
              <span>Verificando...</span>
            </>
          ) : (
            "Verificar IA no servidor"
          )}
        </Button>
      </div>
      {inspection.error && (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          A verificação falhou. Tente novamente.
        </p>
      )}
      {canUseInstalled && (
        <div className="grid justify-items-start gap-1 text-sm">
          <Button type="button" variant="secondary" onClick={() => onUseInstalled(status.files)}>
            Usar recursos detectados nas funções vazias
          </Button>
          <p className="text-clinical-muted">Revise as funções abaixo e salve para aplicar.</p>
        </div>
      )}
      {status?.localText.kind === "offline" && !saved.scribe && (
        <output className="block text-sm">
          Nenhum modelo de texto foi detectado. Ative o Assistente nos recursos locais ou inicie o
          Strata no servidor da clínica.
        </output>
      )}
      {status?.localText.kind === "no_model" && !saved.scribe && (
        <output className="block text-sm">
          O servidor local respondeu, mas ainda não anunciou um modelo. Carregue o modelo no Strata.
        </output>
      )}
      {ready && hasEmptyTextRoles && (
        <div className="grid gap-2">
          <output className="block text-sm">Servidor local encontrado em {ready.baseUrl}.</output>
          <Field label="Modelo encontrado">
            <Select value={model} onChange={(event) => setChosen(event.target.value)}>
              <option value="">Selecione um modelo de texto</option>
              {ready.models.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </Select>
          </Field>
          <div>
            <Button
              type="button"
              variant="secondary"
              disabled={!hasEmptyTextRoles || !model}
              onClick={() => onFill(ready.baseUrl, model)}
            >
              Preencher funções de texto sem provedor
            </Button>
          </div>
          <p className="text-sm text-clinical-muted">
            Confira os campos preenchidos abaixo e clique em Salvar provedores de IA. Se o Strata
            usa outra porta ou uma chave, preencha o endereço e o modelo em Provedor Local.
          </p>
        </div>
      )}
      {status && <LocalResources status={status} />}
    </section>
  );
}

function LocalResources({ status }: { status: AiSetupStatus }) {
  return (
    <details className="rounded-md border border-clinical-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Arquivos detectados no servidor</summary>
      <ul className="mt-3 grid gap-2">
        {resources.map(([id, name, purpose]) => (
          <li key={id}>
            <strong>{name}</strong>. {purpose}.{" "}
            {status.files[id] ? "Arquivos encontrados." : "Instalação incompleta."}
          </li>
        ))}
      </ul>
      <p className="mt-3">
        Nemotron usa GPU NVIDIA compatível quando disponível ou CPU; OpenMed PII usa CPU, com
        desempenho reduzido.
      </p>
    </details>
  );
}
