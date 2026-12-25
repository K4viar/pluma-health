import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TelemetryPreferences } from "@pluma/contracts/settings";
import type { ScreenProps } from "../../navigation";
import { Action, Message, Section, SwitchRow } from "../../ui";
import { FeedbackSlot, useSuccessNotice } from "../../feedback";
import { View } from "react-native";
import { Load } from "../controls";
const key = ["settings", "telemetry"] as const;
const choices: readonly [keyof TelemetryPreferences, string, string][] = [
  ["localDiagnostics", "Diagnósticos locais", "Registros técnicos guardados só neste servidor."],
  [
    "usage",
    "Estatísticas de utilização",
    "Contagens de uso das telas, sem conteúdo clínico, para o destino configurado.",
  ],
  [
    "performance",
    "Desempenho e IA",
    "Tempos de resposta e uso de modelos, sem texto clínico, para o destino configurado.",
  ],
  ["errors", "Erros técnicos", "Falhas do aplicativo, sem conteúdo clínico."],
];
export function TelemetrySettings({ hub }: ScreenProps) {
  const cache = useQueryClient();
  const success = useSuccessNotice();
  const status = useQuery({
    queryKey: key,
    queryFn: hub.settings.getTelemetryStatus,
    refetchInterval: 15_000,
  });
  const update = useMutation({
    mutationFn: hub.settings.updateTelemetryPreferences,
    onSuccess: (data) => {
      success.show("Preferências salvas");
      cache.setQueryData(key, data);
    },
  });
  return (
    <Load query={status} skeleton="detail">
      {(data) => (
        <>
          <Section title="Compartilhamento opcional">
            <Message>
              As preferências se aplicam ao servidor da clínica. Nenhum conteúdo clínico é enviado
              pela telemetria. Os dados externos destinam-se a diagnósticos privados do mantenedor
              ou ao destino configurado.
            </Message>
            {choices.map(([name, label, description]) => (
              <SwitchRow
                key={name}
                label={label}
                description={description}
                value={data.preferences[name] ?? false}
                disabled={update.isPending}
                onValueChange={(value) => update.mutate({ ...data.preferences, [name]: value })}
              />
            ))}
            <Message muted>
              Diagnósticos externos (PostHog): {data.configured ? "configurado" : "não configurado"}{" "}
              · Exportação de métricas (OTLP):{" "}
              {data.otlpConfigured ? "configurado" : "não configurado"}
            </Message>
            <Action
              label={
                update.isPending ? "Salvando preferências…" : "Desativar compartilhamento externo"
              }
              loading={update.isPending}
              onPress={() =>
                update.mutate({
                  ...data.preferences,
                  usage: false,
                  performance: false,
                  errors: false,
                })
              }
              disabled={update.isPending}
            />
            <FeedbackSlot
              success={success.notice}
              error={update.isError ? "Não foi possível salvar as preferências." : null}
            />
          </Section>
          {data.preferences.localDiagnostics && (
            <Section title="Diagnósticos desta sessão">
              <View style={{ minHeight: 132, gap: 8 }}>
                {data.resources && (
                  <Message>
                    CPU do servidor: {data.resources.cpuPercent}% · Memória:{" "}
                    {Math.round(data.resources.rssBytes / 1048576)} MiB
                  </Message>
                )}
                {data.gpu && (
                  <>
                    {data.gpu.totalMib !== null && data.gpu.freeMib !== null && (
                      <Message>
                        VRAM: {data.gpu.totalMib - data.gpu.freeMib} / {data.gpu.totalMib} MiB em
                        uso
                      </Message>
                    )}
                    <Message>
                      Trocas: {data.gpu.swaps} · Descarregamentos: {data.gpu.evictions}
                    </Message>
                    {data.gpu.slots.map((slot) => (
                      <Message key={slot.component}>
                        {slot.component}: {slot.loaded ? "carregado" : "inativo"} · Reserva
                        estimada: {slot.reservedMib} MiB
                      </Message>
                    ))}
                  </>
                )}
                {data.processes.map((item) => (
                  <Message key={item.component}>
                    {item.component}: {item.processCount} processo(s) ·{" "}
                    {Math.round(item.rssBytes / 1048576)} MiB · CPU aproximada: {item.cpuPercent}%
                    {item.gpuMemoryMib !== null && " · VRAM medida: " + item.gpuMemoryMib + " MiB"}
                  </Message>
                ))}
                <Message>
                  Fila externa: {data.queued} · Descartados: {data.dropped}
                </Message>
                {!data.historyWritable && (
                  <Message error>Não foi possível persistir ou apagar o histórico local.</Message>
                )}
                {data.history.map((day) => (
                  <Message key={day.day}>
                    {day.day}: {day.operations.reduce((sum, item) => sum + item.count, 0)} operações
                    · Pico de RAM: {Math.round(day.peakRssBytes / 1048576)} MiB
                  </Message>
                ))}
                {data.operations.map((item) => (
                  <Message key={item.feature}>
                    {item.feature}: {item.count} operações · {item.failures} falhas · {item.meanMs}{" "}
                    ms
                  </Message>
                ))}
              </View>
            </Section>
          )}
        </>
      )}
    </Load>
  );
}
