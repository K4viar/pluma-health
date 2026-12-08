import type {
  LocalResourceAction,
  LocalResourceId,
  LocalResourceStatus,
  LocalResourcesStatus,
} from "@medsuite/contracts/ai/local-resources";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSearch, Mic, Sparkles, Calculator, Trash2, Shield } from "lucide-react";
import { useState } from "react";
import { useSearch } from "@tanstack/react-router";
import {
  Badge,
  Button,
  Field,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
} from "../../components/ui/primitives";
import { clinicalApi, queryKeys } from "../../lib/api";

const functions = {
  assistant: {
    label: "Assistente e rascunho clínico",
    model: "Strata · Inkling Compact SQ-10",
    icon: Sparkles,
  },
  transcription: { label: "Transcrição", model: "Python portátil · NVIDIA Nemotron", icon: Mic },
  ocr: {
    label: "Leitura de laudos",
    model: "Python portátil · Tesseract e PDFium",
    icon: FileSearch,
  },
  deidentification: {
    label: "Desidentificação local",
    model: "OpenMed PII Português · CPU",
    icon: Shield,
  },
  scores: {
    label: "Sugestão de escores",
    model: "llama.cpp · Liquid d1-2B Q8_0",
    icon: Calculator,
  },
} as const;
const queryKey = ["settings", "local-resources"] as const;
const format = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const relative = new Intl.RelativeTimeFormat("pt-BR", { numeric: "always" });
const phases = {
  preparing: "Preparando",
  downloading: "Baixando",
  installing: "Instalando dependências",
  testing: "Testando",
  removing: "Removendo",
  failed: "Operação interrompida",
} as const;

function dataSize(bytes: number) {
  return bytes >= 1_000_000_000
    ? format.format(bytes / 1_000_000_000) + " GB"
    : format.format(bytes / 1_000_000) + " MB";
}

function lastCheck(at: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60_000));
  if (minutes === 0) return "Verificado agora";
  if (minutes < 60) return "Verificado " + relative.format(-minutes, "minute");
  if (minutes < 1440) return "Verificado " + relative.format(-Math.floor(minutes / 60), "hour");
  return "Verificado " + relative.format(-Math.floor(minutes / 1440), "day");
}

function workingResource(status: LocalResourcesStatus | undefined) {
  return status?.resources.find((item) => item.job && item.job.phase !== "failed");
}

function label(item: LocalResourceStatus) {
  if (item.job) return phases[item.job.phase];
  if (item.verification?.ready) return item.enabled ? "Ativo" : "Pronto para uso";
  if (item.verification) return "Falha no teste";
  return item.installed ? "Instalado · teste pendente" : "Disponível para instalar";
}

export function LocalResourcesSection() {
  const cache = useQueryClient();
  const { resource } = useSearch({ from: "/settings" });
  const [selected, select] = useState<LocalResourceId>(resource ?? "assistant");
  const [folder, editFolder] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const status = useQuery({
    queryKey,
    queryFn: clinicalApi.localResources,
    refetchInterval: (query) => (workingResource(query.state.data) ? 1000 : false),
  });
  const command = useMutation({
    mutationFn: clinicalApi.controlLocalResource,
    onSuccess: (data) => {
      cache.setQueryData(queryKey, data);
      void cache.invalidateQueries({ queryKey: queryKeys.aiSettings });
      void cache.invalidateQueries({ queryKey: queryKeys.aiServicesStatus });
    },
  });
  const working = workingResource(status.data);
  const wait = Boolean(working) || command.isPending;
  const active =
    status.data?.resources.find((item) => item.id === selected) ?? status.data?.resources[0];
  const run = (action: LocalResourceAction) => {
    setConfirmRemove(false);
    command.mutate({ kind: "operation", id: active?.id ?? selected, action });
  };

  return (
    <Panel>
      <SectionHeader title="Recursos locais" />
      {status.isPending && (
        <LoadingNotice kind="search">Verificando os recursos deste computador...</LoadingNotice>
      )}
      {status.isError && (
        <div role="alert">
          Não foi possível consultar os recursos locais.{" "}
          <Button variant="secondary" onClick={() => void status.refetch()}>
            Tentar novamente
          </Button>
        </div>
      )}
      {status.data?.supported === false && (
        <p className="text-sm text-clinical-muted">
          Abra esta seção no Pluma Health Desktop, no computador da clínica. Os recursos disponíveis
          dependem do sistema e do hardware.
        </p>
      )}
      {status.data?.supported && (
        <div className="grid gap-4">
          <p className="text-sm text-clinical-muted">
            A lista exibe os motores disponíveis para este sistema. Alguns modelos requerem GPU
            compatível; outros funcionam na CPU. Recursos não listados não têm instalação gerenciada
            nesta plataforma.
          </p>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (folder !== null)
                command.mutate(
                  { kind: "directory", directory: folder },
                  {
                    onSuccess: () => editFolder(null),
                  },
                );
            }}
          >
            <div className="min-w-56 flex-1">
              <Field label="Pasta dos recursos">
                <Input
                  value={folder ?? status.data.directory ?? ""}
                  onChange={(event) => editFolder(event.target.value)}
                />
              </Field>
            </div>
            <Button type="submit" variant="secondary" disabled={folder === null || wait}>
              Salvar pasta
            </Button>
          </form>
          {command.error && (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              {command.error.message}
            </p>
          )}
          <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]">
            <nav
              aria-label="Funções clínicas locais"
              className="divide-y divide-clinical-border rounded-lg border border-clinical-border"
            >
              {status.data.resources.map((item) => {
                const { label: name, icon: Icon } = functions[item.id];
                return (
                  <div
                    key={item.id}
                    className={`flex items-center gap-2 px-2 ${item.id === active?.id ? "bg-clinical-primary/10" : ""}`}
                  >
                    <button
                      type="button"
                      aria-current={item.id === active?.id ? "true" : undefined}
                      className="flex min-h-14 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left focus-visible:outline-2 focus-visible:outline-clinical-primary"
                      onClick={() => {
                        select(item.id);
                        setConfirmRemove(false);
                        command.reset();
                      }}
                    >
                      <Icon size={16} aria-hidden="true" className="shrink-0 text-clinical-muted" />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{name}</span>
                        <span className="block text-xs text-clinical-muted">{label(item)}</span>
                      </span>
                    </button>
                    <label className="flex items-center gap-1 text-xs">
                      {item.enabled ? "Ativo" : "Ativar"}
                      <input
                        type="checkbox"
                        aria-label={`Ativar ${name}`}
                        className="size-4 shrink-0 accent-clinical-primary"
                        checked={item.enabled}
                        disabled={wait || (!item.enabled && !item.verification?.ready)}
                        onChange={(event) =>
                          command.mutate({
                            kind: "enable",
                            id: item.id,
                            enabled: event.target.checked,
                          })
                        }
                      />
                    </label>
                  </div>
                );
              })}
            </nav>
            {active && (
              <ResourceDetail
                item={active}
                run={run}
                wait={wait}
                availableDiskBytes={status.data.availableDiskBytes}
                waitingFor={
                  working && working.id !== active.id ? functions[working.id].label : undefined
                }
                cancelDownload={() => command.mutate({ kind: "cancel", id: active.id })}
                cancelling={command.isPending}
                confirmRemove={confirmRemove}
                setConfirmRemove={setConfirmRemove}
              />
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

function ResourceDetail({
  item,
  run,
  wait,
  availableDiskBytes,
  waitingFor,
  cancelDownload,
  cancelling,
  confirmRemove,
  setConfirmRemove,
}: {
  item: LocalResourceStatus;
  run: (action: LocalResourceAction) => void;
  wait: boolean;
  availableDiskBytes: number | null;
  waitingFor: string | undefined;
  cancelDownload: () => void;
  cancelling: boolean;
  confirmRemove: boolean;
  setConfirmRemove: (confirm: boolean) => void;
}) {
  const { label: name, model } = functions[item.id];
  const canChange = !wait && !item.enabled;
  return (
    <section
      aria-label={name}
      className="grid min-w-0 content-start gap-4 rounded-lg border border-clinical-border p-4"
    >
      <header>
        <h3 className="text-base font-semibold">{name}</h3>
        <p className="text-sm text-clinical-muted">{model}</p>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <Badge>{item.installed ? "Instalado" : "Não instalado"}</Badge>
        {item.installed && <Badge>{label(item)}</Badge>}
        {item.update && <Badge>Atualização disponível</Badge>}
      </div>
      <dl className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="text-clinical-muted">Versão ativa</dt>
        <dd>{item.version ?? "Nenhuma"}</dd>
        <dt className="text-clinical-muted">Espaço instalado (sem cache compartilhado)</dt>
        <dd>{dataSize(item.occupiedBytes)}</dd>
        <dt className="text-clinical-muted">Download dos arquivos do catálogo</dt>
        <dd>{dataSize(item.downloadBytes)} + dependências, quando aplicável</dd>
        <dt className="text-clinical-muted">
          Espaço livre necessário (estimativa com dependências e temporários)
        </dt>
        <dd>{dataSize(item.requiredFreeBytes)}</dd>
        <dt className="text-clinical-muted">Espaço livre nesta unidade</dt>
        <dd>
          {availableDiskBytes === null ? "Não foi possível medir" : dataSize(availableDiskBytes)}
        </dd>
        <dt className="text-clinical-muted">Última checagem</dt>
        <dd>
          {item.verification ? (
            <time
              dateTime={item.verification.at}
              title={new Date(item.verification.at).toLocaleString("pt-BR")}
            >
              {lastCheck(item.verification.at)}
            </time>
          ) : (
            "Ainda não verificado"
          )}
        </dd>
      </dl>
      {!wait &&
        !item.installed &&
        availableDiskBytes !== null &&
        availableDiskBytes < item.requiredFreeBytes && (
          <p className="rounded-md bg-clinical-surface-subtle p-2 text-sm">
            Libere espaço nesta unidade ou escolha outra pasta antes de instalar.
          </p>
        )}
      {item.hardwareWarning && (
        <p className="rounded-md bg-clinical-surface-subtle p-2 text-sm">{item.hardwareWarning}</p>
      )}
      {item.verification && (
        <p className="whitespace-pre-wrap break-words text-sm text-clinical-muted">
          {item.verification.message}
        </p>
      )}
      {item.job && (
        <div className="grid gap-1.5 rounded-lg border border-clinical-border bg-clinical-surface-subtle/75 p-3 text-sm">
          {item.job.phase === "failed" ? (
            <output className="font-medium text-clinical-danger-ink">
              {phases[item.job.phase]}
            </output>
          ) : (
            <LoadingNotice
              kind={
                item.job.phase === "downloading"
                  ? "download"
                  : item.job.phase === "installing" || item.job.phase === "removing"
                    ? "process"
                    : item.job.phase === "testing"
                      ? "ping"
                      : "load"
              }
              size={22}
              className="font-medium text-clinical-text"
            >
              {phases[item.job.phase]}
            </LoadingNotice>
          )}
          {item.job.phase === "downloading" && item.job.totalBytes > 0 && (
            <>
              <progress
                aria-label="Progresso do download"
                className="w-full accent-clinical-primary"
                max={item.job.totalBytes}
                value={item.job.completedBytes}
              />
              <Button variant="secondary" disabled={cancelling} onClick={cancelDownload}>
                Cancelar download
              </Button>
            </>
          )}
          {item.job.phase === "installing" && (
            <>
              <progress
                aria-label="Instalando dependências"
                className="w-full accent-clinical-primary"
              />
              <p>
                O download de dependências pode variar em tamanho e duração. O cancelamento está
                disponível durante o download inicial.
              </p>
            </>
          )}
          {item.job.message && (
            <p role="alert" className="whitespace-pre-wrap break-words">
              {item.job.message}
            </p>
          )}
        </div>
      )}
      {item.enabled && (
        <p className="text-xs text-clinical-muted">
          Desative este recurso para trocar ou remover a versão.
        </p>
      )}
      {(item.id === "transcription" || item.id === "deidentification") && !item.installed && (
        <p className="text-xs text-clinical-muted">
          A instalação baixa PyTorch e outras dependências. Sem GPU compatível, o modelo usa CPU e
          pode ficar mais lento.
        </p>
      )}
      {waitingFor && (
        <p className="text-sm text-clinical-muted">
          Aguarde a operação em {waitingFor} para usar os controles deste recurso.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {item.installed ? (
          <>
            <Button variant="secondary" disabled={wait} onClick={() => run("test")}>
              Testar
            </Button>
            <Button variant="secondary" disabled={!canChange} onClick={() => run("reinstall")}>
              Reinstalar
            </Button>
            {item.update && (
              <Button disabled={!canChange} onClick={() => run("update")}>
                Atualizar
              </Button>
            )}
            {item.rollback && (
              <Button variant="secondary" disabled={!canChange} onClick={() => run("rollback")}>
                Voltar para versão estável
              </Button>
            )}
            <Button
              variant="secondary"
              aria-label="Remover recurso"
              disabled={!canChange}
              onClick={() => setConfirmRemove(true)}
            >
              <Trash2 size={16} aria-hidden="true" />
            </Button>
          </>
        ) : (
          <Button disabled={wait} onClick={() => run("install")}>
            Instalar
          </Button>
        )}
      </div>
      {confirmRemove && (
        <div className="grid justify-items-start gap-2 rounded-md border border-clinical-border p-3 text-sm">
          <p>Remover os arquivos de {name} deste computador?</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setConfirmRemove(false)}>
              Cancelar
            </Button>
            <Button disabled={!canChange} onClick={() => run("remove")}>
              Confirmar remoção
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
