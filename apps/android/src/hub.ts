import { privateFormStore } from "./private-form-store";
import { useSyncExternalStore } from "react";
import { NativeModules } from "react-native";
import { Cause, Schema } from "effect";
import { TransportError } from "@pluma/contracts/errors";
import type { PlumaServerEvent } from "@pluma/contracts/server-event";
import { makeClientRuntime, type VoiceCapture } from "@pluma/client-runtime";
import {
  assistantMessagesPath,
  sendAssistantMessageWithXhr,
  type AssistantXmlHttpRequest,
} from "@pluma/client-runtime/assistant";
import {
  sendAssistantMessageInputSchema,
  type AssistantSnapshot,
} from "@pluma/contracts/ai/assistant";
import { cancelPatientFiles } from "./patient-files";
import {
  createClinicalHttpClient,
  createRpcClient,
  readJson,
  runHttpRequest,
} from "@pluma/client-runtime/rpc";
import type { Fetch } from "@pluma/client-runtime/rpc";
import { createNativeVaultClient } from "@pluma/client-runtime/rpc/native-vault";
import {
  createAgendaOperations,
  createClinicalRecordOperations,
  createConsultationOperations,
  createDocumentOperations,
  createExportOperations,
  createPairingOperations,
  createPatientOperations,
  createPrescriptionOperations,
  createSessionOperations,
  createSettingsOperations,
  createUserOperations,
  createVaultBackupOperations,
  createVaultDeltaOperations,
} from "@pluma/client-runtime/operations";

export const platform: {
  getOrigin(): string;
  getEnvironmentId?(): string;
  setConnection(origin: string, routesJson: string, environmentId: string): boolean | void;
  getThemePreference?(): string;
  setThemePreference?(theme: "system" | "light" | "dark"): void;
  setSystemBars?(dark: boolean, backgroundColor: string): void;
  getSavedRoutes?(): string;
  getRoutePreference?(): string;
  setRoutePreference?(preference: "auto" | "tailscale-first" | "lan-first"): void;
  clearCookies(): boolean;
  cookieEpoch(): number;
  takeCaptureLink(): string | null;
  newRequestId(): string;
  sha256Base64Url?(input: string): string;
} = NativeModules.PlumaHubPlatform;

const connectionListeners = new Set<() => void>();

export function savePlatformConnection(origin: string, routesJson: string, environmentId: string) {
  platform.setConnection(origin, routesJson, environmentId);
  for (const listener of connectionListeners) listener();
}

function subscribeConnection(listener: () => void) {
  connectionListeners.add(listener);
  return () => {
    connectionListeners.delete(listener);
  };
}

function readSavedRoutesRaw(): string {
  return platform.getSavedRoutes?.() ?? "";
}

export function useSavedRoutesRaw(): string {
  return useSyncExternalStore(subscribeConnection, readSavedRoutesRaw, readSavedRoutesRaw);
}

const snapshotPlatform: {
  choose(origin: string, artifact: string | null, deadline: number): Promise<string | null>;
  chooseDelta?(
    origin: string,
    exportBodyJson: string | null,
    deadline: number,
  ): Promise<string | null>;
  cancelTransfers(): boolean;
} = NativeModules.PlumaSnapshotFiles;

const uploadReceipt = Schema.Struct({
  uploadId: Schema.String.check(Schema.isUUID()),
  sizeBytes: Schema.Number,
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/i)),
});

function hubOrigin(address: string) {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    throw new Error("Informe um endereço HTTPS válido.");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Informe a origem HTTPS da clínica, sem caminho ou credenciais.");
  return url.origin;
}

type HttpOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  disconnectOnTimeout?: boolean;
};

const newRequestId = () => platform.newRequestId();

type WorkspaceChange = Extract<
  PlumaServerEvent,
  { type: "record.changed" | "encounter.focus.changed" | "ai.settings.changed" | "audit.appended" }
>;

export function makeHub(
  address: string,
  captureOnly = false,
  transport: { fetch?: Fetch; createXhr?: () => AssistantXmlHttpRequest } = {},
) {
  const origin = hubOrigin(address);
  let epoch = 0;
  let transferDeadline = 0;
  let disposed = false;
  const pending = new Set<AbortController>();
  const changes = new Set<(event: WorkspaceChange) => void>();
  const denied = new Set<() => void>();
  const transportErrors = new Set<() => void>();
  const privateState = new Set<() => void>();
  const capturingListeners = new Set<(active: boolean) => void>();
  let capturingActive = false;
  const setCapturingActive = (next: boolean) => {
    if (capturingActive === next) return;
    capturingActive = next;
    for (const listener of capturingListeners) listener(next);
  };
  const accessEpoch = () => (disposed ? null : epoch);
  const notifyTransportError = (start: number) => {
    if (!captureOnly && !disposed && start === epoch) {
      for (const observer of transportErrors) observer();
    }
  };
  const fetchHub: Fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      origin,
    );
    if (url.origin !== origin || disposed) throw new Error("O contexto de acesso mudou.");
    const start = epoch;
    const headers = new Headers(init?.headers);
    headers.set("Origin", origin);
    headers.set("X-Pluma-Android-Cookie-Epoch", String(platform.cookieEpoch()));
    if (captureOnly) headers.set("X-Pluma-Android-Omit-Cookies", "1");
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const upstream = init?.signal;
    if (upstream?.aborted) cancel();
    else upstream?.addEventListener("abort", cancel);
    pending.add(controller);
    try {
      const response = await (transport.fetch ?? fetch)(url.href, {
        ...init,
        signal: controller.signal,
        headers,
        credentials: captureOnly ? "omit" : (init?.credentials ?? "include"),
        redirect: "error",
        cache: "no-store",
      });
      if (disposed || start !== epoch) throw new Error("O contexto de acesso mudou.");
      if (response.status === 401 || response.status === 423)
        for (const observer of denied) observer();
      const isJson = (response.headers.get("content-type") ?? "")
        .toLowerCase()
        .includes("application/json");
      if (
        !captureOnly &&
        (response.status === 502 ||
          response.status === 504 ||
          ((response.status === 404 || response.status === 503) && !isJson))
      )
        notifyTransportError(start);
      return response;
    } catch (error) {
      if (!controller.signal.aborted) notifyTransportError(start);
      throw error;
    } finally {
      pending.delete(controller);
      upstream?.removeEventListener("abort", cancel);
    }
  };
  let capture: { voice: VoiceCapture; leaving: boolean; unsubscribeState: () => void } | undefined;
  function invalidate() {
    epoch++;
    for (const requestLocal of pending) requestLocal.abort();
    const activeCapture = capture;
    if (activeCapture) {
      capture = undefined;
      activeCapture.unsubscribeState();
      setCapturingActive(false);
      void activeCapture.voice.dispose();
    }
    if (!captureOnly) {
      snapshotPlatform.cancelTransfers();
      cancelPatientFiles();
    }
    for (const clear of privateState) clear();
  }
  const runtime = makeClientRuntime(fetchHub);
  function makeVoiceCapture(...args: Parameters<typeof runtime.makeVoiceCapture>): VoiceCapture {
    const previous = capture;
    if (previous) {
      capture = undefined;
      previous.unsubscribeState();
      setCapturingActive(false);
      void previous.voice.dispose();
    }
    const voice = runtime.makeVoiceCapture(...args);
    const syncCapturing = () => {
      if (capture?.voice !== voice) return;
      setCapturingActive(runtime.atoms.get(voice.state).phase !== "idle");
    };
    const unsubscribeState = runtime.atoms.subscribe(voice.state, syncCapturing);
    const entry = { voice, leaving: false, unsubscribeState };
    capture = entry;
    syncCapturing();
    return {
      ...voice,
      dispose() {
        unsubscribeState();
        if (capture === entry) {
          capture = undefined;
          setCapturingActive(false);
        }
        return voice.dispose();
      },
    };
  }

  async function afterCapture(leave: () => void) {
    const current = capture;
    if (disposed || current?.leaving) return;
    if (!current || runtime.atoms.get(current.voice.state).phase === "idle") {
      leave();
      return;
    }
    current.leaving = true;
    const start = epoch;
    try {
      await current.voice.stop();
      if (
        capture === current &&
        accessEpoch() === start &&
        !runtime.atoms.get(current.voice.state).error
      )
        leave();
    } finally {
      current.leaving = false;
    }
  }

  const runHttp: typeof runtime.http.run = async (effect, options) => {
    const start = epoch;
    try {
      return await runtime.http.run(effect, options);
    } catch (error) {
      if (!options?.signal?.aborted && Cause.isTimeoutError(error)) {
        notifyTransportError(start);
      }
      throw error;
    }
  };

  const http = { ...runtime.http, run: runHttp, accessEpoch };
  const rpc = createRpcClient(origin, http);
  const clinical = createClinicalHttpClient(origin, http);
  const consultations = createConsultationOperations(rpc);
  const formDrafts = privateFormStore(consultations, accessEpoch);
  privateState.add(formDrafts.clear);

  async function request<A>(path: string, schema: Schema.Decoder<A>, options: HttpOptions = {}) {
    const start = epoch;
    try {
      return await runHttpRequest(
        async (signal) => {
          const response = await fetchHub(new URL(path, origin), {
            method: options.method ?? "GET",
            signal,
            ...(options.body === undefined
              ? {}
              : {
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(options.body),
                }),
          });
          const data = await readJson(response);
          if (disposed || start !== epoch) throw new Error("O contexto de acesso mudou.");
          try {
            return Schema.decodeUnknownSync(schema)(data);
          } catch {
            throw new Error("O hub retornou uma resposta incompatível.");
          }
        },
        { signal: options.signal, timeoutMs: options.timeoutMs ?? 15_000 },
        options.disconnectOnTimeout === false ? runtime.http.run : http.run,
      );
    } catch (error) {
      if (options.signal?.aborted) throw new DOMException("Operação cancelada.", "AbortError");
      if (Cause.isTimeoutError(error)) {
        throw new TransportError({
          message:
            "O servidor não respondeu a tempo. Verifique a conexão ou tente uma rota alternativa.",
          status: 0,
        });
      }
      throw error;
    }
  }

  async function streamAssistantMessage(
    threadId: string,
    input: typeof sendAssistantMessageInputSchema.Encoded,
    options: {
      onDelta: (delta: string) => void;
      signal: AbortSignal;
      baseThread?: AssistantSnapshot | undefined;
    },
  ) {
    const start = epoch;
    const cookies = platform.cookieEpoch();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const assertCurrent = () => {
      if (disposed || captureOnly || epoch !== start || platform.cookieEpoch() !== cookies)
        throw new Error("O contexto de acesso mudou.");
    };
    assertCurrent();
    const body = Schema.decodeUnknownSync(sendAssistantMessageInputSchema)(input);
    if (options.signal.aborted) cancel();
    else options.signal.addEventListener("abort", cancel);
    pending.add(controller);
    try {
      const result = await runHttpRequest(
        (signal) =>
          sendAssistantMessageWithXhr(
            new URL(assistantMessagesPath(threadId, options.baseThread), origin).href,
            body,
            {
              threadId,
              baseThread: options.baseThread,
              onDelta: options.onDelta,
              assertCurrent,
              signal,
              headers: { Origin: origin, "X-Pluma-Android-Cookie-Epoch": String(cookies) },
              onStatus(status) {
                if (status === 401 || status === 423) for (const observer of denied) observer();
              },
            },
            transport.createXhr,
          ),
        { signal: controller.signal },
        runtime.http.run,
      );
      assertCurrent();
      return result;
    } finally {
      pending.delete(controller);
      options.signal.removeEventListener("abort", cancel);
    }
  }

  return {
    origin,
    rpc,
    clinical,
    http,
    newRequestId,
    request,
    streamAssistantMessage,
    atoms: runtime.atoms,
    makeVoiceCapture,
    afterCapture,
    vault: createNativeVaultClient(origin, http),
    session: createSessionOperations(rpc),
    patients: createPatientOperations(rpc, { baseUrl: origin, accessEpoch, newRequestId }),
    agenda: createAgendaOperations(rpc, { baseUrl: origin, accessEpoch }),
    consultations,
    formDrafts,
    records: createClinicalRecordOperations(rpc),
    documents: createDocumentOperations(rpc),
    prescriptions: createPrescriptionOperations(rpc),
    settings: createSettingsOperations(rpc, clinical),
    users: createUserOperations(rpc),
    setTransferDeadline(deadline: number) {
      transferDeadline = deadline;
    },
    fileTransferDeadline() {
      if (disposed || captureOnly) throw new Error("O contexto de acesso mudou.");
      return transferDeadline;
    },
    snapshotFiles: {
      async save(artifactId: string) {
        if (disposed || captureOnly) throw new Error("O contexto de acesso mudou.");
        const start = epoch;
        await snapshotPlatform.choose(origin, artifactId, transferDeadline);
        if (start !== epoch || disposed) throw new Error("O contexto de acesso mudou.");
      },
      async upload() {
        if (disposed || captureOnly) throw new Error("O contexto de acesso mudou.");
        const start = epoch;
        const raw = await snapshotPlatform.choose(origin, null, transferDeadline);
        if (!raw || start !== epoch || disposed) throw new Error("O contexto de acesso mudou.");
        return Schema.decodeUnknownSync(Schema.fromJsonString(uploadReceipt))(raw);
      },
    },
    deltaFiles: {
      async save(range: { fromDeviceSeq?: number; throughDeviceSeq?: number } = {}) {
        if (disposed || captureOnly) throw new Error("O contexto de acesso mudou.");
        if (!snapshotPlatform.chooseDelta)
          throw new Error(
            "Atualize o aplicativo Android para exportar arquivos de sincronização (.plumadelta).",
          );
        const start = epoch;
        const sha256 = await snapshotPlatform.chooseDelta(
          origin,
          JSON.stringify(range),
          transferDeadline,
        );
        if (start !== epoch || disposed) throw new Error("O contexto de acesso mudou.");
        return sha256 ?? "";
      },
      async upload() {
        if (disposed || captureOnly) throw new Error("O contexto de acesso mudou.");
        if (!snapshotPlatform.chooseDelta)
          throw new Error(
            "Atualize o aplicativo Android para importar arquivos de sincronização (.plumadelta).",
          );
        const start = epoch;
        const raw = await snapshotPlatform.chooseDelta(origin, null, transferDeadline);
        if (!raw || start !== epoch || disposed) throw new Error("O contexto de acesso mudou.");
        return Schema.decodeUnknownSync(Schema.fromJsonString(uploadReceipt))(raw);
      },
    },
    backup: createVaultBackupOperations(origin, http),
    delta: createVaultDeltaOperations(origin, http),
    pairing: createPairingOperations(rpc),
    exports: createExportOperations(rpc),
    invalidate,
    dispose() {
      if (!disposed) {
        disposed = true;
        invalidate();
        changes.clear();
        denied.clear();
        transportErrors.clear();
        privateState.clear();
        capturingListeners.clear();
        void runtime.dispose();
      }
    },
    isCapturing() {
      return capturingActive;
    },
    observeCapturing(observer: (active: boolean) => void) {
      capturingListeners.add(observer);
      return () => {
        capturingListeners.delete(observer);
      };
    },
    notifyChange(event: WorkspaceChange) {
      for (const observer of changes) observer(event);
    },
    observeChanges(observer: (event: WorkspaceChange) => void) {
      changes.add(observer);
      return () => {
        changes.delete(observer);
      };
    },
    observeDenied(observer: () => void) {
      denied.add(observer);
      return () => {
        denied.delete(observer);
      };
    },
    observeTransportError(observer: () => void) {
      transportErrors.add(observer);
      return () => {
        transportErrors.delete(observer);
      };
    },
    registerPrivateState(clear: () => void) {
      privateState.add(clear);
      return () => {
        privateState.delete(clear);
        clear();
      };
    },
  };
}

export type Hub = ReturnType<typeof makeHub>;
