import type {
  LocalResourceAction,
  LocalResourceId,
  LocalResourceStatus,
} from "@pluma/contracts/ai/local-resources";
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
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { clinicalApi, queryKeys } from "../../lib/api";
import { dataSize, LocalResourceProgress, phases } from "./local-resource-progress";
import { localResourceQuery, workingResource } from "./local-resource-query";
import { StrataCatalog } from "./strata-catalog";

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
const relative = new Intl.RelativeTimeFormat("pt-BR", { numeric: "always" });

function lastCheck(at: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60_000));
  if (minutes === 0) return "Verificado agora";
  if (minutes < 60) return "Verificado " + relative.format(-minutes, "minute");
  if (minutes < 1440) return "Verificado " + relative.format(-Math.floor(minutes / 60), "hour");
  return "Verificado " + relative.format(-Math.floor(minutes / 1440), "day");
}

function label(item: LocalResourceStatus) {
  if (item.job) return phases[item.job.phase];
  if (item.verification?.ready) return item.enabled ? "Ativo" : "Testado · falta ativar";
  if (item.verification) return "Falha no teste";
  return item.installed ? "Instalado · teste pendente" : "Disponível para instalar";
}

export function LocalResourcesSection() {
  const cache = useQueryClient();
  const { resource } = useSearch({ from: "/settings" });
  const [selected, select] = useState<LocalResourceId>(resource ?? "assistant");
  const [folder, editFolder] = useState<string | null>(null);
  const [inklingFile, setInklingFile] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [batchOverrides, setBatchOverrides] = useState<Partial<Record<LocalResourceId, boolean>>>(
    {},
  );
  const status = useQuery({
    ...localResourceQuery,
    refetchInterval: ({ state }) => {
      const active = workingResource(state.data);
      if (active?.job?.phase === "downloading") return 250;
      return active || state.data?.installingAll ? 1000 : 5000;
    },
  });
  const command = useMutation({
    mutationFn: clinicalApi.controlLocalResource,
    onSuccess: (data) => {
      cache.setQueryData(localResourceQuery.queryKey, data);
      void cache.invalidateQueries({ queryKey: queryKeys.aiSettings });
      void cache.invalidateQueries({ queryKey: queryKeys.aiServicesStatus });
    },
    onError: () => void cache.invalidateQueries({ queryKey: localResourceQuery.queryKey }),
  });
  const working = workingResource(status.data);
  const installingAll = status.data?.installingAll ?? false;
  const wait = Boolean(working) || installingAll || command.isPending;
  const resources = status.data?.resources ?? [];
  const readyCount = resources.filter((item) => item.installed && item.verification?.ready).length;
  const enabledCount = resources.filter((item) => item.enabled).length;
  const pending = resources.filter((item) => !item.installed || !item.verification?.ready);
  const selectedBatch = pending.filter((item) => batchOverrides[item.id] ?? !item.hardwareWarning);
  const failedBatch = pending.filter(
    (item) =>
      status.data?.batchIds?.includes(item.id) &&
      (item.job?.phase === "failed" || item.verification?.ready === false),
  );
  const missingDownloadBytes = selectedBatch.reduce(
    (bytes, item) =>
      bytes + (item.remainingDownloadBytes ?? (item.installed ? 0 : item.downloadBytes)),
    0,
  );
  const active = resources.find((item) => item.id === selected) ?? resources[0];
  const run = (action: LocalResourceAction) => {
    setConfirmRemove(false);
    command.mutate({ kind: "operation", id: active?.id ?? selected, action });
  };

  return (
    <Panel>
      <SectionHeader title="Recursos locais" />
      {status.isPending && (
        <RowsSkeleton label="Verificando os recursos deste computador" rows={3} />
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
          {/* Reserved slot: the sticky operation bar stays a direct child of
              the section grid so it sticks across scroll, while matching the
              idle slot height so starting or finishing a job never shifts layout. */}
          {working?.job ? (
            <section
              aria-label="Operação de recurso local em andamento"
              className="sticky top-11 z-[5] grid min-h-52 content-start gap-1 rounded-lg border border-clinical-border bg-clinical-surface p-2 shadow-sm"
            >
              <p className="text-sm font-medium">{functions[working.id].label}</p>
              <LocalResourceProgress
                job={working.job}
                cancel={() => command.mutate({ kind: "cancel", id: working.id })}
                cancelling={command.isPending || Boolean(status.data.cancelling)}
                batch={installingAll}
              />
            </section>
          ) : (
            <p className="flex min-h-52 items-center rounded-lg border border-dashed border-clinical-border p-3 text-sm text-clinical-muted">
              Nenhuma operação de recurso local em andamento.
            </p>
          )}
          {readyCount > enabledCount && !wait && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3 text-sm">
              <p>
                O teste terminou. Marque <strong>Ativar</strong> nas funções que deseja usar.
              </p>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  const next = resources.find((item) => item.verification?.ready && !item.enabled);
                  if (next) document.getElementById("activate-" + next.id)?.focus();
                }}
              >
                Ir para ativação
              </Button>
            </div>
          )}
          <details className="min-w-0">
            <summary className="cursor-pointer text-sm font-medium text-clinical-primary">
              Local de instalação
            </summary>
            <form
              className="mt-2 flex flex-wrap items-end gap-2"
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
          </details>
          <section
            aria-label="Instalação de todos os recursos"
            className="grid gap-3 rounded-lg border border-clinical-border bg-clinical-surface p-3 md:p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">Instalação e testes</h3>
                <output className="block text-sm text-clinical-muted">
                  {enabledCount} de {resources.length} ativos · {readyCount} testados com sucesso.
                  {!installingAll && missingDownloadBytes > 0
                    ? " Até " +
                      dataSize(missingDownloadBytes) +
                      " em arquivos do catálogo, além das dependências."
                    : ""}
                </output>
              </div>
              <Button
                disabled={wait || !selectedBatch.length}
                onClick={() => {
                  setConfirmRemove(false);
                  command.mutate({ kind: "installAll", ids: selectedBatch.map((item) => item.id) });
                }}
              >
                Baixar e instalar selecionados
              </Button>
              {!installingAll && failedBatch.length > 0 && (
                <Button
                  variant="secondary"
                  disabled={wait}
                  onClick={() =>
                    command.mutate({ kind: "installAll", ids: failedBatch.map((item) => item.id) })
                  }
                >
                  Tentar novamente as instalações que falharam
                </Button>
              )}
            </div>
            {pending.length > 0 && !installingAll && (
              <fieldset className="grid gap-2">
                <legend className="text-xs text-clinical-muted">
                  Selecione os recursos. Os recomendados vêm marcados; outros são opcionais.
                </legend>
                {pending.map((item) => (
                  <label key={item.id} className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 accent-clinical-primary"
                      checked={batchOverrides[item.id] ?? !item.hardwareWarning}
                      disabled={wait}
                      onChange={(event) =>
                        setBatchOverrides((previous) => ({
                          ...previous,
                          [item.id]: event.target.checked,
                        }))
                      }
                    />
                    <span>
                      {functions[item.id].label}
                      {item.hardwareWarning && (
                        <span className="block text-xs text-clinical-muted">
                          {item.hardwareWarning}
                        </span>
                      )}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {!!status.data.batchIds?.length && (
              <ul aria-label="Fila de instalação" className="grid gap-1 text-sm">
                {resources
                  .filter((item) => status.data?.batchIds?.includes(item.id))
                  .map((item) => (
                    <li key={item.id} className="flex flex-wrap justify-between gap-x-2">
                      <span>{functions[item.id].label}</span>
                      <span className="text-clinical-muted">
                        {item.job
                          ? phases[item.job.phase]
                          : item.verification?.ready
                            ? "Pronto"
                            : item.verification
                              ? "Falha no teste"
                              : installingAll
                                ? "Aguardando"
                                : "Pendente"}
                      </span>
                    </li>
                  ))}
              </ul>
            )}
            {installingAll ? (
              !working?.job && <LoadingNotice>Preparando a instalação...</LoadingNotice>
            ) : (
              <p className="text-xs text-clinical-muted">
                Instala e testa os recursos selecionados em sequência. Se houver falhas, selecione
                novamente apenas os pendentes. Ative os que deseja usar na lista abaixo.
              </p>
            )}
          </section>
          <ErrorNotice
            error={command.error}
            message="Não foi possível concluir a operação no recurso local."
          />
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
                        id={"activate-" + item.id}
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
                showJob={active.id !== working?.id}
                availableDiskBytes={status.data.availableDiskBytes}
                waitingFor={
                  working && working.id !== active.id ? functions[working.id].label : undefined
                }
                cancelDownload={() => command.mutate({ kind: "cancel", id: active.id })}
                cancelling={command.isPending || Boolean(status.data.cancelling)}
                confirmRemove={confirmRemove}
                setConfirmRemove={setConfirmRemove}
              />
            )}
          </div>
          <details className="rounded-lg border border-clinical-border p-3">
            <summary className="min-h-9 cursor-pointer list-none rounded-sm py-1 text-sm font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary [&::-webkit-details-marker]:hidden">
              Catálogo Strata
            </summary>
            <div className="mt-3">
              <StrataCatalog
                managedAssistantActive={resources.some(
                  (item) => item.id === "assistant" && item.enabled,
                )}
              />
            </div>
          </details>
          {resources.some((item) => item.id === "assistant" && !item.enabled) && (
            <details className="rounded-lg border border-clinical-border p-3">
              <summary className="cursor-pointer text-sm font-medium">
                Já tenho o modelo Inkling SQ-10
              </summary>
              <p className="my-2 text-sm text-clinical-muted">
                Informe o caminho completo do arquivo original. O Pluma verificará e copiará o
                modelo sem alterar os arquivos do Strata. Depois, instale o Assistente para preparar
                o restante.
              </p>
              <Field label="Caminho do arquivo Inkling">
                <Input
                  value={inklingFile}
                  onChange={(event) => setInklingFile(event.target.value)}
                  placeholder="Caminho de Inkling-2-Mini-SQ-10.strata"
                />
              </Field>
              <Button
                variant="secondary"
                className="mt-2"
                disabled={wait || !inklingFile.trim()}
                onClick={() => command.mutate({ kind: "importInkling", file: inklingFile.trim() })}
              >
                Importar modelo existente
              </Button>
            </details>
          )}
        </div>
      )}
    </Panel>
  );
}

function ResourceDetail({
  item,
  run,
  wait,
  showJob,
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
  showJob: boolean;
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
        <span className="text-sm text-clinical-muted">{label(item)}</span>
        {item.update && <Badge>Atualização disponível</Badge>}
      </div>
      <dl className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="text-clinical-muted">Versão instalada</dt>
        <dd>{item.version ?? "Nenhuma"}</dd>
        <dt className="text-clinical-muted">
          Tamanho lógico instalado (sem cache ou Python compartilhado)
        </dt>
        <dd>{dataSize(item.occupiedBytes)}</dd>
        {(!item.installed || item.update || item.job) && (
          <>
            <dt className="text-clinical-muted">Download dos arquivos do catálogo</dt>
            <dd>
              {dataSize(item.remainingDownloadBytes ?? item.downloadBytes)} restantes +
              dependências, quando aplicável
            </dd>
            <dt className="text-clinical-muted">
              Espaço livre necessário (estimativa com dependências e temporários)
            </dt>
            <dd>{dataSize(item.requiredFreeBytes)}</dd>
          </>
        )}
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
      {item.job && showJob && (
        <LocalResourceProgress job={item.job} cancel={cancelDownload} cancelling={cancelling} />
      )}
      {item.enabled && (
        <p className="text-xs text-clinical-muted">
          Desative este recurso para trocar ou remover a versão.
        </p>
      )}
      {item.id === "transcription" && !item.installed && (
        <p className="text-xs text-clinical-muted">
          A instalação baixa PyTorch e outras dependências. Sem GPU compatível, o modelo usa CPU e
          pode ficar mais lento.
        </p>
      )}
      {item.id === "deidentification" && !item.installed && (
        <p className="text-xs text-clinical-muted">
          A instalação baixa o PyTorch para CPU e as demais dependências do OpenMed.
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
              Testar recurso
            </Button>
            <Button variant="secondary" disabled={!canChange} onClick={() => run("reinstall")}>
              Reparar instalação
            </Button>
            {item.update && (
              <Button disabled={!canChange} onClick={() => run("update")}>
                Atualizar recurso
              </Button>
            )}
            {item.rollback && (
              <Button variant="secondary" disabled={!canChange} onClick={() => run("rollback")}>
                Voltar para versão estável
              </Button>
            )}
            <Button
              variant="secondary"
              aria-label={`Remover ${name}`}
              disabled={!canChange}
              onClick={() => setConfirmRemove(true)}
            >
              <Trash2 size={16} aria-hidden="true" />
              Remover
            </Button>
          </>
        ) : (
          <>
            <Button disabled={wait} onClick={() => run("install")}>
              Instalar recurso
            </Button>
            {item.job?.phase === "failed" && (
              <Button variant="secondary" disabled={wait} onClick={() => setConfirmRemove(true)}>
                Descartar instalação incompleta
              </Button>
            )}
          </>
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
