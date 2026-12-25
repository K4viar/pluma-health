import type { TelemetryPreferences, TelemetryFeature } from "@pluma/contracts/settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Panel, SectionHeader } from "../../components/ui/primitives";
import { getTelemetryStatus, updateTelemetryPreferences } from "../../lib/api/settings";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";

const key = ["settings", "telemetry"] as const;
const labels: Record<keyof TelemetryPreferences, readonly [string, string]> = {
  localDiagnostics: [
    "Diagnósticos locais",
    "Mantém diagnósticos e agregados diários locais por até 30 dias.",
  ],
  usage: [
    "Estatísticas de utilização",
    "Compartilha eventos técnicos de inicialização e uso de funcionalidades.",
  ],
  performance: [
    "Desempenho e IA",
    "Compartilha durações, uso de recursos e contagens de tokens, sem o conteúdo das solicitações.",
  ],
  errors: [
    "Erros técnicos",
    "Compartilha categorias de falhas, sem mensagens, caminhos de arquivos ou prontuários.",
  ],
};
const preferenceKeys = [
  "localDiagnostics",
  "usage",
  "performance",
  "errors",
] as const satisfies readonly (keyof TelemetryPreferences)[];
const featureLabels: Record<TelemetryFeature, string> = {
  startup: "Inicialização",
  vault_setup: "Criação do cofre",
  assistant: "Assistente",
  scribe: "Scribe",
  scores: "Escores",
  prescriptions: "Prescrições",
  ocr: "OCR",
  backup: "Solicitação de backup",
  restore: "Solicitação de restauração",
  pairing: "Pareamento",
  model_setup: "Recursos locais",
  inference: "Inferência de modelos",
  sidecar_exit: "Encerramento não zero de motor local",
  unclean_shutdown: "Encerramento anterior não confirmado",
};
const mib = (bytes: number) => (bytes / 1048576).toFixed(0) + " MiB";

export function TelemetrySettingsSection() {
  const cache = useQueryClient();
  const status = useQuery({ queryKey: key, queryFn: getTelemetryStatus, refetchInterval: 15_000 });
  const update = useMutation({
    mutationFn: updateTelemetryPreferences,
    onSuccess: (data) => cache.setQueryData(key, data),
  });
  const data = status.data;
  return (
    <>
      <Panel>
        <SectionHeader title="Privacidade e diagnósticos" />
        <p className="text-sm text-clinical-muted">
          O compartilhamento externo é opcional e não altera os recursos clínicos. Nenhum conteúdo
          clínico é incluído nesses eventos. A telemetria externa destina-se a diagnósticos privados
          do mantenedor ou ao destino configurado pelo administrador. As preferências se aplicam ao
          servidor da clínica.
        </p>
        {!data &&
          (status.isError ? (
            <ErrorNotice
              error={status.error}
              message="Não foi possível carregar os diagnósticos."
              onRetry={() => void status.refetch()}
            />
          ) : (
            <RowsSkeleton label="Carregando diagnósticos" rows={4} />
          ))}
        {data && (
          <div className="grid gap-3">
            {preferenceKeys.map((name) => (
              <label
                key={name}
                aria-label={labels[name][0]}
                className="flex items-start justify-between gap-4 border-b border-clinical-border py-2"
              >
                <span className="grid gap-1">
                  <span className="text-sm font-medium">{labels[name][0]}</span>
                  <span className="text-xs text-clinical-muted">{labels[name][1]}</span>
                </span>
                <input
                  type="checkbox"
                  className="mt-1 size-4 accent-clinical-primary"
                  checked={data.preferences[name] ?? false}
                  disabled={update.isPending}
                  onChange={(event) =>
                    update.mutate({ ...data.preferences, [name]: event.target.checked })
                  }
                />
              </label>
            ))}
            <p className="text-xs text-clinical-muted">
              Destino externo de estatísticas (PostHog):{" "}
              {data.configured ? "configurado" : "não configurado"}. Destino de métricas técnicas
              (OTLP): {data.otlpConfigured ? "configurado" : "não configurado"}.
            </p>
            <Button
              type="button"
              variant="secondary"
              disabled={
                update.isPending ||
                (!data.preferences.usage &&
                  !data.preferences.performance &&
                  !data.preferences.errors)
              }
              onClick={() =>
                update.mutate({
                  ...data.preferences,
                  usage: false,
                  performance: false,
                  errors: false,
                })
              }
            >
              Desativar compartilhamento externo
            </Button>
            {update.isError && (
              <ErrorNotice
                error={update.error}
                message="Não foi possível salvar as preferências de diagnósticos. Elas continuam como estavam."
              />
            )}
          </div>
        )}
      </Panel>
      {data?.preferences.localDiagnostics && (
        <Panel>
          <details className="grid gap-3">
            <summary className="min-h-9 cursor-pointer list-none rounded-sm py-1 font-medium text-clinical-primary focus-visible:outline-2 focus-visible:outline-clinical-primary [&::-webkit-details-marker]:hidden">
              Detalhes técnicos desta sessão
            </summary>
            <div className="grid gap-3">
              {data.resources && (
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    Memória do servidor{" "}
                    <strong className="block">{mib(data.resources.rssBytes)}</strong>
                  </div>
                  <div>
                    CPU do servidor <strong className="block">{data.resources.cpuPercent}%</strong>
                  </div>
                  <div>
                    Memória do host livre{" "}
                    <strong className="block">{mib(data.resources.hostFreeBytes)}</strong>
                  </div>
                  <div>
                    Memória do host total{" "}
                    <strong className="block">{mib(data.resources.hostMemoryBytes)}</strong>
                  </div>
                </div>
              )}
              {data.gpu && (
                <div className="grid gap-2 text-sm">
                  <h3 className="font-medium">GPU e modelos locais</h3>
                  {data.gpu.totalMib !== null && data.gpu.freeMib !== null && (
                    <p>
                      VRAM: {data.gpu.totalMib - data.gpu.freeMib} / {data.gpu.totalMib} MiB em uso
                    </p>
                  )}
                  <p>
                    Trocas: {data.gpu.swaps} · Descarregamentos: {data.gpu.evictions}
                  </p>
                  {data.gpu.slots.map((slot) => (
                    <p key={slot.component}>
                      {slot.component}: {slot.loaded ? "carregado" : "inativo"} · Reserva estimada:{" "}
                      {slot.reservedMib} MiB · Tarefas: {slot.activeLeases}
                    </p>
                  ))}
                </div>
              )}
              {data.processes.length > 0 && (
                <div className="grid gap-2 text-sm">
                  <h3 className="font-medium">Processos auxiliares monitorados</h3>
                  {data.processes.map((item) => (
                    <p key={item.component}>
                      {item.component}: {item.processCount} processo(s) · {mib(item.rssBytes)} · CPU
                      aproximada: {item.cpuPercent}%
                      {item.gpuMemoryMib !== null &&
                        " · VRAM medida: " + item.gpuMemoryMib + " MiB"}
                    </p>
                  ))}
                </div>
              )}
              <p className="text-xs text-clinical-muted">
                Fila externa: {data.queued} · Eventos descartados: {data.dropped}
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr>
                      <th scope="col">Operação</th>
                      <th scope="col">Total</th>
                      <th scope="col">Falhas</th>
                      <th scope="col">Média</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.operations.map((item) => (
                      <tr key={item.feature} className="border-t border-clinical-border">
                        <th scope="row" className="py-2 font-medium">
                          {featureLabels[item.feature]}
                        </th>
                        <td>{item.count}</td>
                        <td>{item.failures}</td>
                        <td>{item.meanMs} ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="grid gap-2 text-sm">
                <h3 className="font-medium">Histórico local (30 dias)</h3>
                {!data.historyWritable && (
                  <p role="alert">Não foi possível persistir ou apagar o histórico local.</p>
                )}
                {data.history.map((day) => (
                  <p key={day.day}>
                    {day.day}: {day.operations.reduce((sum, item) => sum + item.count, 0)} operações
                    · {day.operations.reduce((sum, item) => sum + item.failures, 0)} falhas · Pico
                    de RAM: {mib(day.peakRssBytes)}
                  </p>
                ))}
                <p className="text-xs text-clinical-muted">
                  Desativar diagnósticos locais apaga o histórico.
                </p>
              </div>
              {!data.operations.length && (
                <p className="text-xs text-clinical-muted">
                  Nenhuma operação registrada nesta sessão.
                </p>
              )}
            </div>
          </details>
        </Panel>
      )}
    </>
  );
}
