import { Schema } from "effect";

const nodeStatus = Schema.Struct({
  BackendState: Schema.String,
  Self: Schema.optional(Schema.NullOr(Schema.Struct({ DNSName: Schema.String }))),
});

const serveStatus = Schema.Struct({
  TCP: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ HTTPS: Schema.optional(Schema.Boolean) })),
  ),
  Web: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        Handlers: Schema.Record(
          Schema.String,
          Schema.Struct({ Proxy: Schema.optional(Schema.String) }),
        ),
      }),
    ),
  ),
  AllowFunnel: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
});

export class TailscaleServeError extends Error {}

async function readTailscaleJson<A>(decode: (output: string) => A, ...args: string[]) {
  const message = "Não foi possível ler a configuração do Tailscale no host.";
  try {
    const child = Bun.spawn(["tailscale", ...args, "--json"], {
      stdout: "pipe",
      stderr: "ignore",
      signal: AbortSignal.timeout(5000),
      windowsHide: true,
    });
    const [output, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (exitCode !== 0) throw new Error(`Tailscale CLI: ${exitCode}`);
    return decode(output);
  } catch (cause) {
    throw new TailscaleServeError(message, { cause });
  }
}

export async function resolveTailscaleServeOrigin(localPort: number, httpsPort: number) {
  const [node, serve] = await Promise.all([
    readTailscaleJson(Schema.decodeUnknownSync(Schema.fromJsonString(nodeStatus)), "status"),
    readTailscaleJson(
      Schema.decodeUnknownSync(Schema.fromJsonString(serveStatus)),
      "serve",
      "status",
    ),
  ]);
  const dnsName = node.Self?.DNSName.toLowerCase().replace(/\.$/u, "");
  if (node.BackendState !== "Running" || !dnsName || !/^(?:[a-z0-9-]+\.)+ts\.net$/u.test(dnsName)) {
    throw new TailscaleServeError("Conecte o Tailscale no host e habilite o MagicDNS.");
  }
  const authority = `${dnsName}:${httpsPort}`;
  const target = `http://127.0.0.1:${localPort}`;
  if (serve.AllowFunnel?.[authority]) {
    throw new TailscaleServeError(
      "Desative o Tailscale Funnel na porta escolhida para manter o acesso privado.",
    );
  }
  const handlers = serve.Web?.[authority]?.Handlers;
  if (
    serve.TCP?.[httpsPort]?.HTTPS !== true ||
    handlers?.["/"]?.Proxy !== target ||
    Object.keys(handlers).length !== 1
  ) {
    throw new TailscaleServeError(
      `Configure uma porta HTTPS exclusiva com tailscale serve --bg --https=${httpsPort} ${target}.`,
    );
  }
  return new URL(`https://${authority}`).origin;
}
