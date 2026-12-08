import { Link } from "@tanstack/react-router";
import type { AiSetupStatus } from "@medsuite/contracts/ai/provider-config";
import { DotCircle } from "@medsuite/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Field, Select } from "../../components/ui/primitives";
import { clinicalApi } from "../../lib/api";

const resources = [
  ["nemotron", "Nemotron", "Transcrição e separação de vozes"],
  ["d1_2b", "Liquid d1-2B", "Seleção de escores e prescrições"],
  ["openmed_pii", "OpenMed PII", "Desidentificação local para Cloud ZDR"],
  ["ocr", "OCR local", "Leitura de laudos"],
] as const;

export function AiSetupGuide({
  hasEmptyTextRoles,
  onFill,
}: {
  hasEmptyTextRoles: boolean;
  onFill: (baseUrl: string, model: string) => void;
}) {
  const inspection = useMutation({ mutationFn: clinicalApi.inspectAiSetup });
  const [chosen, setChosen] = useState("");
  const status = inspection.data;
  const ready = status?.localText.kind === "ready" ? status.localText : undefined;
  const model = ready?.models.includes(chosen)
    ? chosen
    : (ready?.models.find((id) => id.toLowerCase() === "inkling-2-mini-sq-10") ?? "");

  return (
    <section
      aria-labelledby="prepare-ai-title"
      className="grid gap-4 rounded-lg border border-clinical-border p-4"
    >
      <div>
        <h3 id="prepare-ai-title" className="font-semibold">
          Preparar um modelo de texto local
        </h3>
        <p className="mt-1 text-sm text-clinical-muted">
          O Inkling 2 Mini SQ-10 é o modelo de texto usado no desenvolvimento do Pluma Health. Ele
          pode atender o Assistente, o rascunho clínico e as sugestões de escores e prescrições.
        </p>
      </div>
      <ol className="list-decimal grid gap-2 pl-5 text-sm">
        <li>
          <a
            className="underline"
            href="https://www.stratat.com/en/download"
            target="_blank"
            rel="noreferrer"
          >
            Baixar o Strata
          </a>{" "}
          no computador que está rodando o Pluma Health.
        </li>
        <li>Abra o Strata. Se ele solicitar, clique em Download the engine.</li>
        <li>
          Em Your model ou Models, escolha Inkling-2-Mini e a versão Compact SQ-10 (cerca de 12 GB).
          Baixe e carregue o modelo.
        </li>
        <li>Volte aqui, verifique a conexão e preencha as funções de texto.</li>
      </ol>
      <div>
        <Button
          type="button"
          variant="secondary"
          disabled={inspection.isPending}
          onClick={() => inspection.mutate()}
        >
          {inspection.isPending ? (
            <>
              <DotCircle animation="ping" size={16} decorative className="text-clinical-primary" />
              <span>Verificando...</span>
            </>
          ) : (
            "Verificar IA neste computador"
          )}
        </Button>
      </div>
      {inspection.error && (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          A verificação falhou. Tente novamente.
        </p>
      )}
      {status?.localText.kind === "offline" && (
        <output className="block text-sm">
          Nenhum servidor de modelos foi encontrado. Inicie o Strata neste computador e verifique de
          novo.
        </output>
      )}
      {status?.localText.kind === "no_model" && (
        <output className="block text-sm">
          O servidor local respondeu, mas ainda não anunciou um modelo. Carregue o modelo no Strata.
        </output>
      )}
      {ready && (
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
      <LocalResources status={status} />
    </section>
  );
}

function LocalResources({ status }: { status: AiSetupStatus | undefined }) {
  return (
    <details className="rounded-md border border-clinical-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Outros recursos locais</summary>
      <ul className="mt-3 grid gap-2">
        {resources.map(([id, name, purpose]) => (
          <li key={id}>
            <strong>{name}</strong>. {purpose}.{" "}
            {status
              ? status.files[id]
                ? "Arquivos encontrados."
                : "Instalação incompleta."
              : null}
          </li>
        ))}
      </ul>
      <p className="mt-3">
        Nemotron usa GPU NVIDIA compatível quando disponível ou CPU; OpenMed PII usa CPU, com
        desempenho reduzido.
      </p>
      <Link
        className="mt-3 inline-block underline"
        to="/settings"
        search={{ section: "resources", resource: "deidentification" }}
      >
        Instalar e testar recursos locais
      </Link>
    </details>
  );
}
