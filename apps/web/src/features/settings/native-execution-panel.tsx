import { useState } from "react";
import { deviceRoutingPolicy, setDeviceRoutingPolicy } from "../../lib/native-delegation";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { DeviceResourceCommand } from "@pluma/contracts/ai/device-execution";
import { Button, Panel, SectionHeader } from "../../components/ui/primitives";
import { executeNative, useNativeExecution } from "../../lib/native-execution";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { phases } from "./local-resource-progress";

export function NativeExecutionPanel() {
  const { bridge, status } = useNativeExecution();
  const [routing, setRouting] = useState(deviceRoutingPolicy);
  const toggle = useMutation({
    mutationFn: async () => {
      if (status.data?.enabled) await bridge?.disable();
      else await bridge?.enable();
    },
    onSettled: () => status.refetch(),
  });
  const canManageResources = status.data?.enabled === true && status.data.capabilities.resources;
  const resources = useQuery({
    queryKey: ["device-execution", "resources"],
    queryFn: async ({ signal }) => {
      const result = await executeNative({ kind: "resources" }, signal);
      if (result.kind !== "resources") throw new Error("Resposta inválida.");
      return result.resources;
    },
    enabled: canManageResources,
    refetchInterval: 3000,
    retry: false,
  });
  const change = useMutation({
    mutationFn: (command: typeof DeviceResourceCommand.Type) =>
      executeNative(command, AbortSignal.timeout(60_000)),
    onSettled: () => resources.refetch(),
  });
  if (!bridge) return null;
  return (
    <Panel>
      <SectionHeader title="IA neste computador" />
      <p className="mt-2 text-sm text-clinical-muted">
        Autorize o Pluma Desktop a utilizar os modelos já instalados neste computador. A autorização
        é temporária; não permite acessar arquivos, credenciais ou o cofre local. Recarregar a
        janela ou bloquear a sessão revoga o acesso.
      </p>
      {status.isPending ? (
        <div className="mt-2">
          <RowsSkeleton label="Verificando a autorização de execução local" rows={1} />
        </div>
      ) : status.isError ? (
        <ErrorNotice
          error={status.error}
          message="Não foi possível verificar a autorização de execução local."
          onRetry={() => void status.refetch()}
          className="mt-2"
        />
      ) : (
        <output className="block mt-2 text-sm">
          {status.data?.enabled ? "Autorizado nesta janela" : "Não autorizado"}
        </output>
      )}
      {status.data?.enabled && (
        <div className="mt-2 grid gap-1 text-sm">
          <p>
            OCR nativo:{" "}
            {status.data.capabilities.ocr ? "Instalação encontrada" : "Não instalado ou inativo"}
          </p>
          <p>
            Nemotron:{" "}
            {status.data.capabilities.transcription
              ? "Instalação encontrada"
              : "Não instalado ou inativo"}{" "}
          </p>
          <p>
            Modelo de decisão d1-2B:{" "}
            {status.data.capabilities.decision
              ? "Instalação encontrada"
              : "Não instalado ou inativo"}
          </p>
          <p>
            OpenMed PII:{" "}
            {status.data.capabilities.deidentification
              ? "Instalação encontrada"
              : "Não instalado ou inativo"}{" "}
            (a desidentificação de solicitações hospedadas é realizada no servidor)
          </p>
        </div>
      )}
      {status.data?.enabled && (
        <div className="mt-3 grid gap-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={routing}
              disabled={!status.data.capabilities.decision}
              onChange={(event) => {
                const next = event.target.checked;
                setRouting(next);
                setDeviceRoutingPolicy(next);
              }}
            />
            Preferir d1-2B local nas propostas solicitadas nesta janela
          </label>
          <p className="text-clinical-muted">
            Uma execução local que falhar não será reenviada automaticamente a outro provedor.
          </p>
        </div>
      )}
      {canManageResources && resources.isLoading ? (
        <div className="mt-3">
          <RowsSkeleton label="Carregando recursos locais" rows={2} />
        </div>
      ) : null}
      {canManageResources && resources.isError ? (
        <ErrorNotice
          error={resources.error}
          message="Não foi possível carregar os recursos locais."
          onRetry={() => void resources.refetch()}
          className="mt-3"
        />
      ) : null}
      {canManageResources &&
        resources.data?.map((resource) => {
          const busy = Boolean(resource.job && resource.job.phase !== "failed");
          return (
            <div
              key={resource.id}
              className="mt-3 rounded-md border border-clinical-border p-3 text-sm"
            >
              <p className="font-medium">
                {
                  {
                    ocr: "OCR",
                    scores: "d1-2B",
                    transcription: "Nemotron",
                    deidentification: "OpenMed PII",
                  }[resource.id]
                }
              </p>
              <p>
                {resource.enabled
                  ? "Ativo"
                  : resource.installed
                    ? "Instalado, inativo"
                    : "Não instalado"}{" "}
                · {(resource.downloadBytes / 1024 ** 3).toFixed(2)} GB de download
              </p>
              {resource.job && (
                <div className="mt-2 grid gap-1">
                  <output>
                    {resource.job.phase === "failed"
                      ? "Operação falhou"
                      : phases[resource.job.phase]}{" "}
                    {resource.job.totalBytes > 0
                      ? Math.floor((resource.job.completedBytes / resource.job.totalBytes) * 100) +
                        "%"
                      : ""}
                  </output>
                  {resource.job.phase !== "failed" ? (
                    <progress
                      aria-label={phases[resource.job.phase]}
                      className="w-full accent-clinical-primary"
                      {...(resource.job.totalBytes > 0
                        ? { max: resource.job.totalBytes, value: resource.job.completedBytes }
                        : {})}
                    />
                  ) : null}
                </div>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                {!resource.installed && (
                  <Button
                    variant="secondary"
                    disabled={busy || change.isPending}
                    onClick={() =>
                      change.mutate({
                        kind: "resource_operation",
                        id: resource.id,
                        action: "install",
                      })
                    }
                  >
                    Instalar
                  </Button>
                )}
                {resource.installed && (
                  <>
                    {resource.updateAvailable && (
                      <Button
                        variant="secondary"
                        disabled={busy || change.isPending || resource.enabled}
                        onClick={() =>
                          change.mutate({
                            kind: "resource_operation",
                            id: resource.id,
                            action: "update",
                          })
                        }
                      >
                        Atualizar
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      disabled={busy || change.isPending}
                      onClick={() =>
                        change.mutate({
                          kind: "resource_operation",
                          id: resource.id,
                          action: "test",
                        })
                      }
                    >
                      Testar
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={busy || change.isPending || !resource.verified}
                      onClick={() =>
                        change.mutate({
                          kind: "resource_enable",
                          id: resource.id,
                          enabled: !resource.enabled,
                        })
                      }
                    >
                      {resource.enabled ? "Desativar" : "Ativar"}
                    </Button>
                  </>
                )}
                {resource.job?.phase === "downloading" && (
                  <Button
                    variant="secondary"
                    onClick={() =>
                      change.mutate({
                        kind: "resource_operation",
                        id: resource.id,
                        action: "cancel",
                      })
                    }
                  >
                    Cancelar download
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      <ErrorNotice
        error={change.error}
        message="Não foi possível alterar o recurso local."
        className="mt-3"
      />
      <Button
        className="mt-3"
        variant="secondary"
        disabled={toggle.isPending}
        onClick={() => toggle.mutate()}
      >
        {status.data?.enabled ? "Revogar execução local" : "Autorizar execução local"}
      </Button>
      <ErrorNotice
        error={toggle.error}
        message="Não foi possível alterar a autorização."
        className="mt-3"
      />
    </Panel>
  );
}
