import { useMutation } from "@tanstack/react-query";
import { Badge, Button, Panel } from "../../components/ui/primitives";
import { clientRuntime } from "../../connection/runtime";
import type { getEnvironment, getSettingsStatus } from "../../lib/api";
import { ConnectPhoneDialogButton } from "./connect-qr-card";
import { copyText } from "./copy-text";

export function NetworkSettings({
  status,
}: {
  status: Awaited<ReturnType<typeof getSettingsStatus>> | undefined;
}) {
  return (
    <Panel>
      <h2 className="text-sm font-semibold md:text-base">Banco e rede</h2>
      <dl className="mt-2 divide-y divide-clinical-border/60 text-xs">
        <div className="flex items-baseline justify-between gap-3 py-1.5">
          <dt className="text-clinical-muted">Banco</dt>
          <dd className="truncate font-mono text-right text-clinical-text">
            {status?.database.path ?? "—"}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3 py-1.5">
          <dt className="text-clinical-muted">Driver</dt>
          <dd className="font-mono text-right text-clinical-text">
            {status?.database.driver ?? "—"}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3 py-1.5">
          <dt className="text-clinical-muted">Host</dt>
          <dd className="font-mono text-right text-clinical-text">{status?.network.host ?? "—"}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-3 py-1.5">
          <dt className="text-clinical-muted">Modo</dt>
          <dd className="text-right font-medium text-clinical-text">
            {status?.network.mode ?? "—"}
          </dd>
        </div>
      </dl>
      <p className="mt-2 text-[11px] leading-relaxed text-clinical-muted">
        Dados clínicos e perfis criptografados com AES-256-GCM antes da gravação. O cabeçalho SQLite
        não contém prontuários nem credenciais.
      </p>
    </Panel>
  );
}

export function EndpointSettings({
  environment,
  canMintToken = false,
}: {
  environment: Awaited<ReturnType<typeof getEnvironment>> | undefined;
  canMintToken?: boolean;
}) {
  return (
    <Panel>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Acesso local e failover de rede</h2>
          <p className="mt-1 text-sm text-clinical-muted">
            Ambiente: {environment?.environment.label ?? "—"} · Versão:{" "}
            {environment?.environment.serverVersion ?? "—"} · Status:{" "}
            {environment?.status ?? "verificando"}
          </p>
        </div>
        <ConnectPhoneDialogButton canMintToken={canMintToken} />
      </div>
      <div className="mt-4 grid gap-3">
        {environment?.endpoints.map((endpoint) => (
          <EndpointRow
            key={endpoint.id}
            label={endpoint.label}
            provider={endpoint.provider}
            url={endpoint.httpBaseUrl}
          />
        ))}
      </div>
    </Panel>
  );
}

function EndpointRow({ label, provider, url }: { label: string; provider: string; url: string }) {
  const copy = useMutation({ mutationFn: () => copyText(url) });
  const probe = useMutation({
    mutationFn: () => clientRuntime.probeEndpoint(url),
  });
  const tone = provider === "tailscale" ? "green" : provider === "lan" ? "blue" : "slate";
  return (
    <div className="rounded-lg border border-clinical-border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">{label}</p>
        <Badge tone={tone}>{provider}</Badge>
      </div>
      <p className="mt-1 break-all text-clinical-muted">{url}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => copy.mutate()}>
          Copiar link
        </Button>
        <Button variant="secondary" onClick={() => probe.mutate()} disabled={probe.isPending}>
          Testar conexão
        </Button>
      </div>
      {copy.isSuccess ? <output className="block">Link copiado.</output> : null}
      {probe.isSuccess ? (
        <output className="block mt-2 text-clinical-primary">Servidor disponível.</output>
      ) : null}
      {copy.error || probe.error ? (
        <p role="alert" className="mt-2 text-clinical-danger-ink">
          {copy.error?.message ?? probe.error?.message}
        </p>
      ) : null}
    </div>
  );
}
