import { ActivityIcon, Badge, Panel, SectionHeader } from "../../components/ui/primitives";
import type { getSettingsStatus } from "../../lib/api";
import type { useWebSocketStatus } from "../websocket";

const connectionLabels = {
  disabled: "Desconectado",
  idle: "Desconectado",
  resolving: "Localizando servidor",
  connecting: "Conectando",
  connected: "Conectado",
  reconnecting: "Reconectando",
  offline: "Sem conexão",
  "auth-error": "Falha de autenticação",
  "server-error": "Falha no servidor",
} satisfies Record<ReturnType<typeof useWebSocketStatus>["status"], string>;

function StatusRow({
  label,
  value,
  healthy = false,
  connecting = false,
}: {
  label: string;
  value: string;
  healthy?: boolean;
  connecting?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-clinical-muted">{label}</span>
      <Badge tone={healthy ? "green" : connecting ? "amber" : "slate"}>
        <span className="inline-flex items-center gap-1.5">
          {connecting ? <ActivityIcon kind="ping" size={14} className="text-current" /> : null}
          <span>{value}</span>
        </span>
      </Badge>
    </div>
  );
}

export function LocalStatus({
  settings,
  desktopShell,
  connection,
}: {
  settings: Awaited<ReturnType<typeof getSettingsStatus>> | undefined;
  desktopShell: boolean | undefined;
  connection: ReturnType<typeof useWebSocketStatus>["status"];
}) {
  const encrypted = settings?.database.encrypted === true;

  return (
    <Panel>
      <SectionHeader title="Estado local" />
      <div className="grid gap-3 text-sm">
        <StatusRow
          label="Conexão"
          value={connectionLabels[connection]}
          healthy={connection === "connected"}
          connecting={
            connection === "connecting" ||
            connection === "reconnecting" ||
            connection === "resolving"
          }
        />
        <StatusRow
          label="Prontuário"
          value={encrypted ? "Criptografado" : "Desconhecido"}
          healthy={encrypted}
        />
      </div>
      <details className="mt-3 border-t border-clinical-border pt-2 text-sm text-clinical-muted">
        <summary className="w-fit cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary">
          Detalhes técnicos
        </summary>
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          <dt>Acesso</dt>
          <dd className="break-words text-right">{settings?.network.mode ?? "Desconhecido"}</dd>
          <dt>Host</dt>
          <dd className="break-words text-right">
            {settings ? `${settings.network.host}:${settings.network.port}` : "Desconhecido"}
          </dd>
          {desktopShell ? (
            <>
              <dt>Servidor</dt>
              <dd className="text-right">Pluma Health Desktop</dd>
            </>
          ) : null}
        </dl>
      </details>
    </Panel>
  );
}
