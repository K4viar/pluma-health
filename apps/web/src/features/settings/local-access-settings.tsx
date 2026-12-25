import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Field, Input, Panel } from "../../components/ui/primitives";
import { clientRuntime } from "../../connection/runtime";
import type { getEnvironment, getSettingsStatus } from "../../lib/api";
import { ConnectPhoneDialogButton } from "./connect-qr-card";
import { copyText } from "./copy-text";
import { ErrorNotice } from "../ui-feedback";

export function NetworkSettings({
  status,
}: {
  status: Awaited<ReturnType<typeof getSettingsStatus>> | undefined;
}) {
  return (
    <Panel>
      <details>
        <summary className="min-h-9 cursor-pointer list-none rounded-sm py-1 text-sm font-medium text-clinical-primary focus-visible:outline-2 focus-visible:outline-clinical-primary [&::-webkit-details-marker]:hidden">
          Detalhes técnicos
        </summary>
        <dl className="mt-2 divide-y divide-clinical-border/60 text-xs">
          <div className="flex items-baseline justify-between gap-3 py-1.5">
            <dt className="text-clinical-muted">Banco</dt>
            <dd className="truncate font-mono text-right text-clinical-text">
              {status?.database.path ?? "—"}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3 py-1.5">
            <dt className="text-clinical-muted">Armazenamento</dt>
            <dd className="min-w-0 break-all font-mono text-right text-clinical-text">
              {status?.database.driver ?? "—"}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3 py-1.5">
            <dt className="text-clinical-muted">Servidor</dt>
            <dd className="min-w-0 break-all font-mono text-right text-clinical-text">
              {status?.network.host ?? "—"}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3 py-1.5">
            <dt className="text-clinical-muted">Modo</dt>
            <dd className="text-right font-medium text-clinical-text">
              {status
                ? {
                    localhost: "Neste computador",
                    lan: "Rede local",
                    tailscale: "Tailscale",
                    custom: "Personalizado",
                  }[status.network.mode]
                : "—"}
            </dd>
          </div>
        </dl>
        <p className="mt-2 text-[11px] leading-relaxed text-clinical-muted">
          Dados clínicos e perfis criptografados com AES-256-GCM antes da gravação. O cabeçalho
          SQLite não contém prontuários nem credenciais.
        </p>
      </details>
    </Panel>
  );
}

export function EndpointSettings({
  environment,
  status,
  canMintToken = false,
}: {
  environment: Awaited<ReturnType<typeof getEnvironment>> | undefined;
  status: Awaited<ReturnType<typeof getSettingsStatus>> | undefined;
  canMintToken?: boolean;
}) {
  const localOrigin = status?.network.mode === "localhost" ? status.network.origin : undefined;
  const tailscaleConfigured = environment?.environment.capabilities.tailscaleAccess === true;
  const localOnly = environment?.environment.capabilities.localOnly;
  return (
    <Panel>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Acesso local e Tailscale</h2>
          <p className="mt-1 text-sm text-clinical-muted">
            {environment
              ? `${environment.environment.label} ${environment.environment.serverVersion} · ${
                  {
                    starting: "Iniciando",
                    ready: "Em funcionamento",
                    degraded: "Acesso limitado",
                    locked: "Cofre bloqueado",
                    stopping: "Encerrando",
                    failed: "Falha no servidor",
                  }[environment.status]
                }`
              : "Verificando a conexão…"}
          </p>
        </div>
        {environment && !localOnly && <ConnectPhoneDialogButton canMintToken={canMintToken} />}
      </div>
      {localOnly && (
        <div className="mt-3 grid gap-1 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface px-3 py-2 text-sm text-clinical-warning-ink">
          <p className="font-semibold">Acesso restrito a este computador</p>
          <p>
            {canMintToken
              ? "Para conectar um celular, configure um endereço HTTPS pela rede da clínica ou pelo Tailscale. O QR Code aparecerá aqui quando o servidor anunciar o endereço."
              : "Peça ao administrador da clínica para configurar o acesso por HTTPS. Este endereço local não funciona no celular."}
          </p>
        </div>
      )}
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
      {canMintToken && localOrigin && !tailscaleConfigured ? (
        <TailscaleSetup localOrigin={localOrigin} />
      ) : null}
      <a
        className="mt-4 inline-block text-sm text-clinical-primary underline underline-offset-2"
        href="/docs/access-local.md"
        target="_blank"
        rel="noreferrer"
      >
        Guia de acesso remoto
      </a>
    </Panel>
  );
}

function TailscaleSetup({ localOrigin }: { localOrigin: string }) {
  const [portInput, setPortInput] = useState("443");
  const port = Number(portInput);
  const valid = Number.isInteger(port) && port >= 1 && port <= 65535;
  const command = `tailscale serve --bg --https=${port} ${localOrigin}`;
  const copy = useMutation({ mutationFn: copyText });
  return (
    <section
      aria-label="Configurar Tailscale HTTPS"
      className="mt-4 grid gap-3 border-t border-clinical-border pt-4 text-sm"
    >
      <h3 className="font-semibold">Configurar Tailscale HTTPS</h3>
      <ol className="grid list-decimal gap-2 pl-5 text-clinical-muted">
        <li>
          Conecte o computador e o celular à mesma Tailnet. Habilite o MagicDNS e os certificados
          HTTPS.
        </li>
        <li>
          No computador servidor, confira <code>tailscale serve status</code> e escolha uma porta
          livre no Serve.
        </li>
      </ol>
      <div className="max-w-48">
        <Field label="Porta HTTPS no Tailscale">
          <Input
            type="number"
            min={1}
            max={65535}
            value={portInput}
            onChange={(event) => {
              setPortInput(event.target.value);
              copy.reset();
            }}
          />
        </Field>
      </div>
      {valid ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 break-all rounded bg-clinical-surface-subtle p-2 text-xs">
              {command}
            </code>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => copy.mutate(command)}
            >
              {copy.isSuccess ? "Comando copiado" : "Copiar comando"}
            </Button>
          </div>
          <p className="text-clinical-muted">
            Execute o comando no servidor. Reinicie o Pluma com{" "}
            <code>--tailscale-serve-port {port}</code> ou inclua{" "}
            <code>{`"tailscaleServePort": ${port}`}</code> no <code>desktop-config.json</code>.
          </p>
        </>
      ) : (
        <p role="alert">Informe uma porta entre 1 e 65535.</p>
      )}
      <ErrorNotice error={copy.error} message="Não foi possível copiar o endereço." />
    </section>
  );
}

function EndpointRow({ label, provider, url }: { label: string; provider: string; url: string }) {
  const copy = useMutation({ mutationFn: () => copyText(url) });
  const probe = useMutation({
    mutationFn: () => clientRuntime.probeEndpoint(url),
  });
  return (
    <div className="rounded-lg border border-clinical-border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">{label}</p>
        <span className="text-xs text-clinical-muted">
          {provider === "loopback" ? "Uso local" : "HTTPS"}
        </span>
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
