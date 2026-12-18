import { version as appVersion } from "../package.json";
import { nemotronInstallationFor } from "@pluma/server-runtime/nemotron-transcription";
import { runDeviceExecutionWorker } from "./device-execution-worker";
import { provisionHostedVault, readManagedUnlockSecret } from "./hosted-vault";
import {
  makeManagedUsage,
  managedRequestLimit,
  managedTokenLimit,
  managedUsagePath,
  readManagedUsage,
} from "./managed-ai-usage";
import { stagingAccessConfig } from "./hosted-staging-access";
import { deploymentModeSchema, type DeploymentMode } from "@pluma/contracts/environment";
import { makeSessionMarker } from "./telemetry/session";
import { createHash } from "node:crypto";
import { makeTelemetryHistory } from "./telemetry/history";
import { makeProcessMonitor, type ProcessMonitor } from "./telemetry/processes";
import { GpuScheduler } from "@pluma/server-runtime/gpu-scheduler";
import { makeOtlpSink } from "./telemetry/otlp";
import { loadTelemetryPreferences } from "./telemetry/preferences";
import { analyticsConfig, makeAnalytics } from "./telemetry/analytics";
import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { join, resolve, basename, dirname } from "node:path";
import { existsSync } from "node:fs";
import { defaultStoragePath, localDataHome } from "@pluma/shared/local-storage";
import type { Hono } from "hono";
import { Effect, Schema } from "effect";
import type { ExternalPrescriptionProviderPort } from "@pluma/contracts/rx/provider";
import type { Context as EffectContext } from "effect";
import { readExternalPrescriptionProvidersConfig } from "@pluma/server-runtime/external-prescription-http";
import { makeNativeRuntime } from "@pluma/server-runtime/native-runtime";
import type { GoogleCalendarOptions } from "@pluma/server-runtime/google-calendar";
import type { ExternalPrescriptionTrustResolver } from "./native-external-rx-routes";
import type { GoogleLoginConfig, GoogleLoginDependencies } from "./native-google-auth";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { NativeBackupService } from "@pluma/server-runtime/native-backup";
import { WebSocketConnectionsService } from "@pluma/server-runtime/websocket-connections";
import { ManagedResources } from "@pluma/server-runtime/local-resources";
import { createNativeApp } from "./native-app";
import { cleanupAbandonedA1Imports } from "./native-local-certificate";
import { startBunListener } from "./bun-listener";
import { registerStaticSite } from "./static-site";
import { resolveTailscaleServeOrigin, TailscaleServeError } from "./tailscale-serve";
import {
  protectedInput,
  recoverNativeAdministrator,
  restoreNativeCopy,
} from "./native-maintenance";

export interface NativeServerOptions {
  vaultPath: string;
  deploymentMode?: DeploymentMode;
  managedUnlock?: boolean;
  hostname?: string;
  port?: number;
  publicUrl?: string;
  tailscaleServePort?: number;
  webOrigin?: string;
  checkpointPath?: string;
  snapshotDirectory?: string;
  nemotronDirectory?: string;
  localAiDirectory?: string;
  desktopShell?: boolean;
  googleCalendar?: GoogleCalendarOptions;
  googleLogin?: {
    readonly config: GoogleLoginConfig;
    readonly dependencies?: GoogleLoginDependencies;
  };
  externalPrescriptionProviders?: readonly EffectContext.Service.Shape<
    typeof ExternalPrescriptionProviderPort
  >[];
  externalPrescriptionTrust?: ExternalPrescriptionTrustResolver;
}

async function createManagedResources(
  options: Pick<NativeServerOptions, "desktopShell">,
  sidecarPath: string,
  processMonitor?: ProcessMonitor,
) {
  const configDirectory = process.env.PLUMA_DESKTOP_USER_DATA;
  if (
    !options.desktopShell ||
    !(
      ((process.platform === "win32" || process.platform === "linux") && process.arch === "x64") ||
      process.platform === "darwin"
    ) ||
    !configDirectory
  )
    return undefined;
  const packaged = Bun.embeddedFiles.length > 0;
  const serverDirectory = dirname(process.execPath);
  const uv = packaged
    ? join(serverDirectory, process.platform === "win32" ? "uv.exe" : "uv")
    : (process.env.PLUMA_DEV_UV ?? Bun.which("uv"));
  if (!uv || !existsSync(uv)) return undefined;
  const localAi = packaged
    ? join(serverDirectory, "local-ai")
    : resolve(import.meta.dir, "../../local-ai");
  const project = join(localAi, "portable");
  return ManagedResources.create({
    ...(processMonitor && { observeProcess: processMonitor.track }),
    configDirectory,
    defaultDirectory:
      process.env.PLUMA_DEV_DATA_DIR ??
      (process.platform === "win32"
        ? join(
            localDataHome(process.platform, process.env, homedir(), join),
            "Pluma Health",
            "data",
          )
        : join(configDirectory, "resources")),
    uv,
    project,
    ocrSidecar: join(localAi, "ocr_sidecar.py"),
    piiSidecar: join(localAi, "pii_sidecar.py"),
    vcRuntime: packaged
      ? join(serverDirectory, "vc-runtime")
      : (process.env.PLUMA_DEV_VC_RUNTIME ??
        join(process.env.SYSTEMROOT ?? "C:\\Windows", "System32")),
    nemotronSidecar: sidecarPath,
    systemTar:
      process.platform === "win32"
        ? join(process.env.SYSTEMROOT ?? "C:\\Windows", "System32", "tar.exe")
        : "/usr/bin/tar",
    ocrSample: join(project, "ocr-test.png"),
    speechSample: join(project, "speech-test.pcm"),
  });
}
function loopback(host: string): boolean {
  return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(host);
}
function origin(value: string): string {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.origin !== value ||
    url.username ||
    url.password
  )
    throw new Error("Origem inválida");
  if (!loopback(url.hostname) && url.protocol !== "https:")
    throw new Error("Use HTTPS para acesso remoto.");
  return url.origin;
}
const ZdrAllowlist = Schema.Array(
  Schema.Struct({
    id: Schema.NonEmptyString,
    providerId: Schema.NonEmptyString,
    baseUrl: Schema.NonEmptyString,
    models: Schema.NonEmptyArray(Schema.NonEmptyString),
    directTextCredentialRef: Schema.optionalKey(Schema.NonEmptyString),
    openRouter: Schema.optionalKey(
      Schema.Struct({
        strictZdrVerified: Schema.Literal(true),
        approvedCredentialRef: Schema.NonEmptyString,
        providers: Schema.NonEmptyArray(Schema.NonEmptyString),
      }),
    ),
  }),
);

function serverModelOptions() {
  const input = process.env.PLUMA_ZDR_ALLOWLIST;
  const allowlist = input
    ? Schema.decodeUnknownSync(ZdrAllowlist, { onExcessProperty: "error" })(JSON.parse(input))
    : [];
  return {
    allowlist,
    resolveApiKey: (ref: string) =>
      /^[A-Z0-9_]{1,64}$/u.test(ref) ? process.env["PLUMA_ZDR_KEY_" + ref] : undefined,
  };
}
export async function startNativeApplication(options: NativeServerOptions) {
  cleanupAbandonedA1Imports();
  const deploymentMode = options.deploymentMode ?? (options.publicUrl ? "self-hosted" : "local");
  if (deploymentMode === "hosted-staging" && options.desktopShell)
    throw new Error("O ambiente hospedado não pode iniciar como servidor desktop.");
  if (deploymentMode === "hosted-staging" && process.env.PLUMA_DISABLE_OS_KEYRING !== "1")
    throw new Error("Desative o desbloqueio pelo chaveiro no ambiente hospedado.");
  if (options.managedUnlock && deploymentMode !== "hosted-staging")
    throw new Error("Managed unlock is hosted-only");
  const managedLimit =
    deploymentMode === "hosted-staging" ? managedRequestLimit(process.env) : undefined;
  const hostname = options.hostname ?? "127.0.0.1",
    port = options.port ?? 8787;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Porta inválida.");
  if (!loopback(hostname))
    throw new Error("O servidor interno só escuta no próprio computador. Use o proxy HTTPS.");
  const path = resolve(options.vaultPath);
  if (
    !path.endsWith(".plumavault") ||
    path.startsWith("\\\\") ||
    /(?:^|[\\/])(?:OneDrive[^\\/]*|Dropbox|Google Drive|My Drive)(?:[\\/]|$)/iu.test(path) ||
    /^[a-f0-9-]{36}-g[0-9]+-[a-f0-9]{64}\.plumavault$/u.test(basename(path))
  )
    throw new Error("Use um arquivo de trabalho local, fora de pastas sincronizadas.");
  const publicUrl = options.publicUrl ? origin(options.publicUrl) : undefined;
  if (deploymentMode === "hosted-staging" && publicUrl?.startsWith("https://"))
    stagingAccessConfig(process.env);
  const configuredWebOrigin = options.webOrigin ? origin(options.webOrigin) : undefined;
  const extraOrigins = (process.env["PLUMA_EXTRA_ORIGINS"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map(origin);
  const remoteAccess = [publicUrl, ...extraOrigins].some(
    (address) => address && !loopback(new URL(address).hostname),
  );
  if (remoteAccess && !publicUrl?.startsWith("https://"))
    throw new Error("Informe a origem HTTPS principal em --public-url.");
  const tailscalePort = options.tailscaleServePort;
  if (tailscalePort !== undefined) {
    if (
      !Number.isInteger(tailscalePort) ||
      tailscalePort < 1 ||
      tailscalePort > 65535 ||
      hostname !== "127.0.0.1" ||
      port === 0 ||
      deploymentMode !== "local" ||
      publicUrl
    ) {
      throw new TailscaleServeError(
        "Use --tailscale-serve-port com o servidor local em 127.0.0.1 e uma porta fixa, sem --public-url.",
      );
    }
    try {
      extraOrigins.push(await resolveTailscaleServeOrigin(port, tailscalePort));
    } catch (error) {
      if (!(error instanceof TailscaleServeError)) throw error;
      process.stderr.write(`Tailscale: ${error.message}\n`);
    }
  }
  const nemotronDirectory = resolve(
    options.nemotronDirectory ??
      defaultStoragePath(
        localDataHome(process.platform, process.env, homedir(), join),
        "nemotron",
        join,
        process.platform,
      ),
  );
  const localAiDirectory = resolve(
    options.localAiDirectory ??
      defaultStoragePath(
        localDataHome(process.platform, process.env, homedir(), join),
        "local-ai",
        join,
        process.platform,
      ),
  );
  const googleCalendar = options.googleCalendar ?? {
    clientId: process.env.PLUMA_GOOGLE_CALENDAR_CLIENT_ID ?? "",
    clientSecret: process.env.PLUMA_GOOGLE_CALENDAR_CLIENT_SECRET ?? "",
    redirectUri: process.env.PLUMA_GOOGLE_CALENDAR_REDIRECT_URI ?? "",
  };
  const sidecarPath = Bun.embeddedFiles.length
    ? join(dirname(process.execPath), "nemotron", "sidecar.py")
    : resolve(import.meta.dir, "../../nemotron/sidecar.py");
  const processMonitor = makeProcessMonitor();
  const managedResources = await createManagedResources(options, sidecarPath, processMonitor);
  const telemetryDirectory = join(
    process.env.PLUMA_DESKTOP_USER_DATA ?? dirname(path),
    ".pluma-telemetry",
    ...(process.env.PLUMA_DESKTOP_USER_DATA
      ? []
      : [createHash("sha256").update(path).digest("hex").slice(0, 32)]),
  );
  const preferences = loadTelemetryPreferences(
    telemetryDirectory,
    process.env.PLUMA_TELEMETRY_ENABLED === "true",
  );
  const analytics = makeAnalytics(
    analyticsConfig(process.env, false),
    fetch,
    preferences,
    makeOtlpSink(process.env),
    processMonitor,
    makeTelemetryHistory(telemetryDirectory, preferences.get().localDiagnostics),
    makeSessionMarker(telemetryDirectory),
  );
  processMonitor.setExitObserver(() =>
    Effect.runSync(
      analytics.record({
        event: "operation",
        feature: "sidecar_exit",
        success: false,
        durationMs: 0,
      }),
    ),
  );
  const managedUsage =
    managedLimit !== undefined
      ? makeManagedUsage(managedUsagePath(path), managedLimit, managedTokenLimit(process.env))
      : undefined;
  const externalPrescriptionProviders =
    options.externalPrescriptionProviders ?? readExternalPrescriptionProvidersConfig();
  const runtime = makeNativeRuntime(path, {
    googleCalendar,
    ...(externalPrescriptionProviders.length ? { externalPrescriptionProviders } : {}),
    models: {
      ...serverModelOptions(),
      ...(managedUsage && { authorizeCloudRequest: managedUsage.reserve }),
      observeModel: (observation) => {
        if (
          observation.backend === "cloud" &&
          (observation.inputTokens !== undefined || observation.outputTokens !== undefined)
        )
          managedUsage?.observe(
            observation.role,
            observation.inputTokens,
            observation.outputTokens,
          );
        Effect.runSync(analytics.record({ event: "inference", ...observation }));
      },
    },
    audio: {
      observeProcess: processMonitor.track,
      nemotronDirectory,
      sidecarPath,
      ...(managedResources && {
        managedAiSettings: (config) => managedResources.overlay(config),
      }),
      ...(managedResources &&
        !options.nemotronDirectory && {
          resolveNemotronInstallation: () => managedResources.resolveNemotron(),
        }),
    },
    localAi: {
      observeProcess: processMonitor.track,
      localAiDirectory,
      nemotronDirectory,
      ...(managedResources && { managedResources }),
      ...(managedResources &&
        !options.localAiDirectory && { resolveOcr: () => managedResources.resolveOcr() }),
    },
    ...(options.checkpointPath ? { checkpointPath: resolve(options.checkpointPath) } : {}),
    ...(options.snapshotDirectory ? { snapshotDirectory: resolve(options.snapshotDirectory) } : {}),
  });
  analytics.setGpuReader(() =>
    runtime.runPromise(
      Effect.flatMap(GpuScheduler, (scheduler) => scheduler.status()).pipe(
        Effect.timeout("3 seconds"),
      ),
    ),
  );
  const startedAt = performance.now();
  let listener: Awaited<ReturnType<typeof startBunListener>> | undefined;
  try {
    const status = await runtime.runPromise(
      Effect.gen(function* () {
        const lifecycle = yield* VaultLifecycleService;
        if (options.managedUnlock) {
          const passphrase = yield* Effect.try({
            try: () => readManagedUnlockSecret(),
            catch: () => new Error("Managed vault secret unavailable"),
          });
          yield* lifecycle.unlock(passphrase);
        } else if (!remoteAccess) yield* lifecycle.tryAutoUnlockOnStartup;
        return yield* lifecycle.status;
      }),
    );
    if (
      remoteAccess &&
      (status.state === "uninitialized" || (status.state === "locked" && !status.initialized))
    )
      throw new Error(
        "Inicialize o cofre e o administrador no computador local antes de habilitar a rede.",
      );
    const readyApp: { value: Hono | undefined } = { value: undefined };
    listener = await startBunListener({
      app: {
        fetch: (request, env, context) =>
          readyApp.value
            ? readyApp.value.fetch(request, env, context)
            : new Response("Servidor iniciando.", { status: 503 }),
      },
      hostname,
      port,
      closeWebSockets: () =>
        runtime.runPromise(
          Effect.gen(function* () {
            yield* (yield* WebSocketConnectionsService).closeAll(1001, "Servidor encerrando");
          }),
        ),
      dispose: async () => {
        try {
          await runtime
            .runPromise(
              Effect.gen(function* () {
                yield* (yield* NativeBackupService).beforeShutdown;
              }).pipe(Effect.timeout("40 seconds")),
            )
            .catch(() =>
              process.stderr.write(
                "Pluma Health: cópia de encerramento não concluída ou cofre bloqueado.\n",
              ),
            );
          await managedResources?.stop();
        } finally {
          try {
            await runtime.dispose();
          } finally {
            try {
              await analytics.close();
            } finally {
              managedUsage?.close();
            }
          }
        }
      },
    });
    const baseUrl = publicUrl ?? listener.url,
      webOrigin = configuredWebOrigin ?? baseUrl;
    if (loopback(new URL(baseUrl).hostname) && !loopback(new URL(webOrigin).hostname))
      throw new Error("Configure a origem pública para o acesso remoto.");
    const app = createNativeApp({
      runtime,
      analytics,
      deploymentMode,
      ...(options.managedUnlock && { managedUnlock: true }),
      baseUrl,
      webOrigin,
      ...(extraOrigins.length ? { extraOrigins } : {}),
      ...(options.desktopShell ? { desktopShell: true } : {}),
      ...(managedResources && { managedResources }),
      ...(options.googleLogin ? { googleLogin: options.googleLogin } : {}),
      ...(options.externalPrescriptionTrust
        ? { externalPrescriptionTrust: options.externalPrescriptionTrust }
        : {}),
    });
    await registerStaticSite(app, [baseUrl, ...extraOrigins]);
    readyApp.value = app;
    Effect.runSync(
      analytics.record({ event: "app_started", durationMs: performance.now() - startedAt }),
    );
    return { runtime, url: baseUrl, port: listener.port, shutdown: listener.shutdown };
  } catch (error) {
    Effect.runSync(analytics.record({ event: "app_start_failed" }));
    try {
      if (listener) await listener.shutdown();
      else await runtime.dispose();
    } finally {
      try {
        await analytics.close();
      } finally {
        managedUsage?.close();
      }
    }
    throw error;
  }
}
function defaultVaultPath(): string {
  return defaultStoragePath(
    localDataHome(process.platform, process.env, homedir(), join),
    "clinic.plumavault",
    join,
    process.platform,
  );
}
export async function runServerCli(): Promise<void> {
  const { values, tokens } = parseArgs({
    args: process.argv.slice(2),
    options: {
      "recover-admin": { type: "boolean" },
      "confirm-local-recovery": { type: "boolean" },
      "restore-source": { type: "string" },
      "restore-as-new": { type: "boolean" },
      vault: { type: "string" },
      deployment: { type: "string" },
      "managed-ai-usage": { type: "boolean" },
      "managed-unlock": { type: "boolean" },
      "device-execution-worker": { type: "boolean" },
      "provision-hosted": { type: "boolean" },
      host: { type: "string" },
      port: { type: "string" },
      "public-url": { type: "string" },
      "tailscale-serve-port": { type: "string" },
      "web-origin": { type: "string" },
      checkpoint: { type: "string" },
      "snapshot-directory": { type: "string" },
      "nemotron-directory": { type: "string" },
      "local-ai-directory": { type: "string" },
      "desktop-shell": { type: "boolean" },
      open: { type: "boolean" },
      "no-open": { type: "boolean" },
      "shutdown-on-stdin-close": { type: "boolean" },
      help: { type: "boolean" },
      version: { type: "boolean" },
    },
    strict: true,
    tokens: true,
  });
  const seen = new Set<string>();
  for (const token of tokens)
    if (token.kind === "option") {
      if (seen.has(token.name)) throw new Error("Opção repetida");
      seen.add(token.name);
    }
  if (values.help) {
    process.stdout.write(
      "pluma-health [--deployment local|self-hosted|hosted-staging] [--vault clinic.plumavault] [--host 127.0.0.1] [--port 8787] [--public-url ORIGEM | --tailscale-serve-port PORTA] [--web-origin ORIGEM] [--checkpoint MINIMO.plumacheckpoint] [--snapshot-directory PASTA] [--nemotron-directory PASTA] [--local-ai-directory PASTA] [--desktop-shell] [--no-open] [--shutdown-on-stdin-close]\nSenhas são fornecidas pela interface, nunca por argumentos ou arquivos .env.\n",
    );
    return;
  }
  if (values["device-execution-worker"]) {
    if (
      Object.keys(values).some(
        (key) =>
          !["device-execution-worker", "local-ai-directory", "nemotron-directory"].includes(key),
      )
    )
      throw new Error("Invalid worker options");
    const directory = values["local-ai-directory"];
    const sidecarPath = Bun.embeddedFiles.length
      ? join(dirname(process.execPath), "nemotron", "sidecar.py")
      : resolve(import.meta.dir, "../../nemotron/sidecar.py");
    const managed = directory
      ? undefined
      : await createManagedResources({ desktopShell: true }, sidecarPath);
    const nemotronDirectory = resolve(
      values["nemotron-directory"] ??
        defaultStoragePath(
          localDataHome(process.platform, process.env, homedir(), join),
          "nemotron",
          join,
          process.platform,
        ),
    );
    await runDeviceExecutionWorker({
      nemotronSidecar: sidecarPath,
      resolveNemotronInstallation: () =>
        values["nemotron-directory"] || !managed
          ? nemotronInstallationFor({ nemotronDirectory })
          : managed.resolveNemotron(),
      ...(directory && { localAiDirectory: resolve(directory) }),
      ...(managed && { managedResources: managed, resolveOcr: () => managed.resolveOcr() }),
    });
    return;
  }
  if (values["provision-hosted"]) {
    if (
      values.deployment !== "hosted-staging" ||
      !values.vault ||
      !values["snapshot-directory"] ||
      process.env.PLUMA_DISABLE_OS_KEYRING !== "1"
    )
      throw new Error("Specify hosted workspace, vault and snapshot directory explicitly");
    const receipt = await provisionHostedVault(
      resolve(values.vault),
      await protectedInput(),
      readManagedUnlockSecret(),
      resolve(values["snapshot-directory"]),
    );
    process.stdout.write(JSON.stringify(receipt) + "\n");
    return;
  }
  if (values["managed-ai-usage"]) {
    if (values.deployment !== "hosted-staging" || !values.vault)
      throw new Error("Specify the hosted workspace vault explicitly");
    process.stdout.write(
      JSON.stringify({
        ...readManagedUsage(managedUsagePath(resolve(values.vault))),
        limit: managedRequestLimit(process.env),
        tokenLimit: managedTokenLimit(process.env),
      }) + "\n",
    );
    return;
  }
  if (values.version) {
    process.stdout.write("Pluma Health " + appVersion + " / Bun " + Bun.version + "\n");
    return;
  }
  if (values["recover-admin"]) {
    if (!values["confirm-local-recovery"]) {
      process.stderr.write("Use --confirm-local-recovery para confirmar a recuperação local.\n");
      process.exitCode = 1;
      return;
    }
    const result = await recoverNativeAdministrator(
      resolve(values.vault ?? process.env.PLUMA_VAULT_PATH ?? defaultVaultPath()),
      await protectedInput(),
      values["snapshot-directory"],
    );
    process.stdout.write(JSON.stringify(result) + "\n");
    return;
  }
  if (values["restore-source"] || values["restore-as-new"]) {
    if (!values["restore-source"] || !values["restore-as-new"] || !values.vault)
      throw new Error("input");
    const result = await restoreNativeCopy(
      resolve(values["restore-source"]),
      resolve(values.vault),
      await protectedInput(),
    );
    process.stdout.write(JSON.stringify(result) + "\n");
    return;
  }
  const nemotronDirectory = values["nemotron-directory"] ?? process.env.PLUMA_NEMOTRON_DIR;
  const localAiDirectory = values["local-ai-directory"] ?? process.env.PLUMA_LOCAL_AI_DIR;
  const desktopShell = Boolean(values["desktop-shell"]);
  const app = await startNativeApplication({
    vaultPath: values.vault ?? process.env.PLUMA_VAULT_PATH ?? defaultVaultPath(),
    ...(values["managed-unlock"] && { managedUnlock: true }),
    ...(values.deployment
      ? { deploymentMode: Schema.decodeUnknownSync(deploymentModeSchema)(values.deployment) }
      : {}),
    hostname: values.host ?? process.env.PLUMA_HOST ?? "127.0.0.1",
    port: Number(values.port ?? process.env.PLUMA_PORT ?? 8787),
    ...(values["public-url"] ? { publicUrl: values["public-url"] } : {}),
    ...(values["tailscale-serve-port"] !== undefined
      ? { tailscaleServePort: Number(values["tailscale-serve-port"]) }
      : {}),
    ...((values["web-origin"] ?? process.env.PLUMA_WEB_ORIGIN)
      ? { webOrigin: values["web-origin"] ?? process.env.PLUMA_WEB_ORIGIN! }
      : {}),
    ...(values.checkpoint ? { checkpointPath: values.checkpoint } : {}),
    ...(values["snapshot-directory"] ? { snapshotDirectory: values["snapshot-directory"] } : {}),
    ...(nemotronDirectory ? { nemotronDirectory } : {}),
    ...(localAiDirectory ? { localAiDirectory } : {}),
    ...(desktopShell ? { desktopShell: true } : {}),
  });
  const stdinShutdown = values["shutdown-on-stdin-close"] ? new AbortController() : undefined;
  const stop = () => {
    stdinShutdown?.abort();
    void app.shutdown().catch(() => {
      process.stderr.write("Encerramento do servidor não pôde ser confirmado.\n");
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (stdinShutdown) {
    void Bun.stdin
      .stream()
      .pipeTo(new WritableStream(), { signal: stdinShutdown.signal })
      .then(stop, () => {
        if (stdinShutdown.signal.aborted) return;
        process.exitCode = 1;
        stop();
      });
  }
  process.stdout.write(
    JSON.stringify({
      type: "native-server.ready",
      origin: app.url,
      port: app.port,
      scope: "native-clinical",
      runtime: Bun.version,
    }) + "\n",
  );
  if (!desktopShell && !values["no-open"] && (values.open || process.platform === "win32")) {
    try {
      const command =
        process.platform === "win32"
          ? ["rundll32.exe", "url.dll,FileProtocolHandler", app.url]
          : process.platform === "darwin"
            ? ["open", app.url]
            : ["xdg-open", app.url];
      const child = Bun.spawn(command, { stdout: "ignore", stderr: "ignore" });
      child.unref();
    } catch {
      process.stderr.write("Abra o endereço informado no navegador.\n");
    }
  }
}
if (import.meta.main)
  void runServerCli().catch((error: unknown) => {
    process.stderr.write(
      error instanceof TailscaleServeError
        ? `${error.message}\n`
        : "Não foi possível iniciar o Pluma Health. Confira o arquivo de trabalho e se outro servidor já usa este cofre.\n",
    );
    process.exitCode = 1;
  });
