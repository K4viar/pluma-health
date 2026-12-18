import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Schema } from "effect";

export interface DesktopServerConfig {
  readonly remoteUrl?: string | undefined;
  readonly vaultPath?: string | undefined;
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly publicUrl?: string | undefined;
  readonly tailscaleServePort?: number | undefined;
  readonly webOrigin?: string | undefined;
  readonly checkpointPath?: string | undefined;
  readonly snapshotDirectory?: string | undefined;
  readonly nemotronDirectory?: string | undefined;
  readonly localAiDirectory?: string | undefined;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function validateHttpOrigin(value: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} inválida.`);
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.origin !== value ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error(`${label} inválida.`);
  }
  if (parsed.protocol !== "https:" && !LOOPBACK_HOSTS.has(parsed.hostname))
    throw new Error(`${label} precisa usar HTTPS para acesso remoto.`);
  return parsed.origin;
}

function validateHost(value: string): string {
  const trimmed = value.trim();
  if (!LOOPBACK_HOSTS.has(trimmed)) {
    throw new Error(
      "Endereço de escuta inválido. Use um endereço local e um proxy HTTPS para acesso remoto.",
    );
  }
  return trimmed;
}

function validatePort(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    throw new Error("Porta do servidor inválida.");
  }
  return value;
}

function validateNonEmptyPath(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${label} inválido.`);
  }
  return trimmed;
}

const NonEmptyConfigString = Schema.String.check(
  Schema.makeFilter((value) => value.trim().length > 0),
);

const DesktopConfigFileSchema = Schema.Struct({
  remoteUrl: Schema.optional(NonEmptyConfigString),
  vaultPath: Schema.optional(NonEmptyConfigString),
  host: Schema.optional(NonEmptyConfigString),
  port: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(65535)),
  ),
  publicUrl: Schema.optional(NonEmptyConfigString),
  tailscaleServePort: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(65535)),
  ),
  webOrigin: Schema.optional(NonEmptyConfigString),
  checkpointPath: Schema.optional(NonEmptyConfigString),
  snapshotDirectory: Schema.optional(NonEmptyConfigString),
  nemotronDirectory: Schema.optional(NonEmptyConfigString),
  localAiDirectory: Schema.optional(NonEmptyConfigString),
});

function validateDesktopConfig(config: DesktopServerConfig): DesktopServerConfig {
  const host = config.host !== undefined ? validateHost(config.host) : undefined;
  const port = config.port !== undefined ? validatePort(config.port) : undefined;
  const publicUrl =
    config.publicUrl !== undefined
      ? validateHttpOrigin(config.publicUrl, "Origem pública")
      : undefined;
  const tailscaleServePort = config.tailscaleServePort;
  if (
    tailscaleServePort !== undefined &&
    (validatePort(tailscaleServePort) === 0 || publicUrl || config.remoteUrl)
  ) {
    throw new Error("Configure o Tailscale Serve com uma porta HTTPS válida no servidor local.");
  }
  const webOrigin =
    config.webOrigin !== undefined ? validateHttpOrigin(config.webOrigin, "Origem web") : undefined;
  const vaultPath =
    config.vaultPath !== undefined
      ? validateNonEmptyPath(config.vaultPath, "Caminho do cofre")
      : undefined;
  const checkpointPath =
    config.checkpointPath !== undefined
      ? validateNonEmptyPath(config.checkpointPath, "Caminho do checkpoint")
      : undefined;
  const snapshotDirectory =
    config.snapshotDirectory !== undefined
      ? validateNonEmptyPath(config.snapshotDirectory, "Pasta de snapshots")
      : undefined;
  const nemotronDirectory =
    config.nemotronDirectory !== undefined
      ? validateNonEmptyPath(config.nemotronDirectory, "Pasta do Nemotron")
      : undefined;
  const localAiDirectory =
    config.localAiDirectory !== undefined
      ? validateNonEmptyPath(config.localAiDirectory, "Pasta de IA local")
      : undefined;

  const remoteUrl =
    config.remoteUrl === undefined
      ? undefined
      : validateHttpOrigin(config.remoteUrl, "Servidor remoto");
  if (remoteUrl && !remoteUrl.startsWith("https://"))
    throw new Error("Servidor remoto precisa usar HTTPS.");
  return {
    ...(remoteUrl ? { remoteUrl } : {}),
    ...(vaultPath !== undefined ? { vaultPath } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(publicUrl !== undefined ? { publicUrl } : {}),
    ...(tailscaleServePort !== undefined ? { tailscaleServePort } : {}),
    ...(webOrigin !== undefined ? { webOrigin } : {}),
    ...(checkpointPath !== undefined ? { checkpointPath } : {}),
    ...(snapshotDirectory !== undefined ? { snapshotDirectory } : {}),
    ...(nemotronDirectory !== undefined ? { nemotronDirectory } : {}),
    ...(localAiDirectory !== undefined ? { localAiDirectory } : {}),
  };
}

export function parseDesktopCliArgs(args: readonly string[]): DesktopServerConfig {
  const { values, tokens } = parseArgs({
    args: [...args],
    options: {
      vault: { type: "string" },
      "remote-url": { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      "public-url": { type: "string" },
      "tailscale-serve-port": { type: "string" },
      "web-origin": { type: "string" },
      checkpoint: { type: "string" },
      "snapshot-directory": { type: "string" },
      "nemotron-directory": { type: "string" },
      "local-ai-directory": { type: "string" },
    },
    strict: true,
    tokens: true,
  });

  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind === "option") {
      if (seen.has(token.name)) {
        throw new Error(`Opção repetida: --${token.name}`);
      }
      seen.add(token.name);
    }
  }

  let parsedPort: number | undefined;
  if (values.port !== undefined) {
    if (!/^\d+$/u.test(values.port)) {
      throw new Error("Porta do servidor inválida.");
    }
    parsedPort = Number(values.port);
  }

  return validateDesktopConfig({
    ...(values["remote-url"] !== undefined ? { remoteUrl: values["remote-url"] } : {}),
    ...(values.vault !== undefined ? { vaultPath: values.vault } : {}),
    ...(values.host !== undefined ? { host: values.host } : {}),
    ...(parsedPort !== undefined ? { port: parsedPort } : {}),
    ...(values["public-url"] !== undefined ? { publicUrl: values["public-url"] } : {}),
    ...(values["tailscale-serve-port"] !== undefined
      ? { tailscaleServePort: Number(values["tailscale-serve-port"]) }
      : {}),
    ...(values["web-origin"] !== undefined ? { webOrigin: values["web-origin"] } : {}),
    ...(values.checkpoint !== undefined ? { checkpointPath: values.checkpoint } : {}),
    ...(values["snapshot-directory"] !== undefined
      ? { snapshotDirectory: values["snapshot-directory"] }
      : {}),
    ...(values["nemotron-directory"] !== undefined
      ? { nemotronDirectory: values["nemotron-directory"] }
      : {}),
    ...(values["local-ai-directory"] !== undefined
      ? { localAiDirectory: values["local-ai-directory"] }
      : {}),
  });
}

export function readDesktopConfigFile(filePath: string): DesktopServerConfig {
  let rawText: string;
  try {
    rawText = readFileSync(filePath, "utf8");
  } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return {};
    }
    throw new Error("Não foi possível ler desktop-config.json.", { cause: error });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (error: unknown) {
    throw new Error("Arquivo desktop-config.json contém JSON inválido.", { cause: error });
  }

  const decoded = Schema.decodeUnknownSync(DesktopConfigFileSchema, { onExcessProperty: "error" })(
    parsedJson,
  );
  return validateDesktopConfig(decoded);
}

export function resolveDesktopConfig(input: {
  readonly args: readonly string[];
  readonly configPath?: string;
}): DesktopServerConfig {
  const fromFile = input.configPath ? readDesktopConfigFile(input.configPath) : {};
  const fromCli = parseDesktopCliArgs(input.args);
  return validateDesktopConfig({
    ...fromFile,
    ...fromCli,
  });
}

export function buildServerCliArgs(config: DesktopServerConfig): string[] {
  if (config.remoteUrl) throw new Error("Modo remoto não inicia servidor embutido.");
  const args: string[] = [];
  if (config.vaultPath !== undefined) args.push("--vault", config.vaultPath);
  if (config.host !== undefined) args.push("--host", config.host);
  if (config.port !== undefined) args.push("--port", String(config.port));
  if (config.publicUrl !== undefined) args.push("--public-url", config.publicUrl);
  if (config.tailscaleServePort !== undefined)
    args.push("--tailscale-serve-port", String(config.tailscaleServePort));
  if (config.webOrigin !== undefined) args.push("--web-origin", config.webOrigin);
  if (config.checkpointPath !== undefined) args.push("--checkpoint", config.checkpointPath);
  if (config.snapshotDirectory !== undefined) {
    args.push("--snapshot-directory", config.snapshotDirectory);
  }
  if (config.nemotronDirectory !== undefined) {
    args.push("--nemotron-directory", config.nemotronDirectory);
  }
  if (config.localAiDirectory !== undefined) {
    args.push("--local-ai-directory", config.localAiDirectory);
  }
  return args;
}

export function isAllowedSameOriginNavigation(targetUrl: string, trustedOrigin: string): boolean {
  try {
    const parsed = new URL(targetUrl);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.origin === trustedOrigin
    );
  } catch {
    return false;
  }
}

export function isAllowedSameOriginPopup(targetUrl: string, trustedOrigin: string): boolean {
  if (!isAllowedSameOriginNavigation(targetUrl, trustedOrigin)) return false;
  const parsed = new URL(targetUrl);
  return (
    parsed.pathname === "/docs/access-local.md" ||
    parsed.pathname === "/docs/security-compliance.md" ||
    parsed.pathname.startsWith("/print/") ||
    /^\/lean-engine\/evidence-[a-f0-9]+\.html$/u.test(parsed.pathname)
  );
}

export function isExternalHttpsUrl(targetUrl: string): boolean {
  try {
    const parsed = new URL(targetUrl);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function isAllowedGoogleHandoffUrl(targetUrl: string, trustedOrigin: string): boolean {
  try {
    const parsed = new URL(targetUrl);
    return (
      parsed.protocol === "https:" &&
      parsed.origin === trustedOrigin &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash &&
      /^\/api\/auth\/google\/handoff\/[A-Za-z0-9_-]{43}\/start$/u.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}
