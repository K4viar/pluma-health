import { NativeModules } from "react-native";
import { Schema } from "effect";
import type { PlumaServerEvent } from "@medsuite/contracts/server-event";
import { makeClientRuntime, type VoiceCapture } from "@medsuite/client-runtime";
import {
  sendAssistantMessageWithXhr,
  type AssistantXmlHttpRequest,
} from "@medsuite/client-runtime/assistant";
import { sendAssistantMessageInputSchema } from "@medsuite/contracts/ai/assistant";
import { cancelPatientFiles } from "./patient-files";
import {
  createClinicalHttpClient,
  createRpcClient,
  readJson,
  runHttpRequest,
} from "@medsuite/client-runtime/rpc";
import type { Fetch } from "@medsuite/client-runtime/rpc";
import { createNativeVaultClient } from "@medsuite/client-runtime/rpc/native-vault";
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
} from "@medsuite/client-runtime/operations";

export const platform: {
  getOrigin(): string;
  setOrigin(origin: string): void;
  getThemePreference?(): string;
  setThemePreference?(theme: "system" | "light" | "dark"): void;
  getSavedRoutes?(): string;
  setSavedRoutes?(routesJson: string): void;
  getRoutePreference?(): string;
  setRoutePreference?(preference: "auto" | "tailscale-first" | "lan-first"): void;
  clearCookies(): boolean;
  cookieEpoch(): number;
  takeCaptureLink(): string | null;
  newRequestId(): string;
} = NativeModules.PlumaHubPlatform;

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
};

const newRequestId = () => platform.newRequestId();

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
  const records = new Set<(event: Extract<PlumaServerEvent, { type: "record.changed" }>) => void>();
  const encounterFocus = new Set<
    (event: Extract<PlumaServerEvent, { type: "encounter.focus.changed" }>) => void
  >();
  const denied = new Set<() => void>();
  const privateState = new Set<() => void>();
  const accessEpoch = () => (disposed ? null : epoch);
  const fetchHub: Fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      origin,
    );
    if (url.origin !== origin || disposed) throw new Error("O contexto de acesso mudou.");
    const start = epoch;
    const headers = new Headers(init?.headers);
    headers.set("Origin", origin);
    headers.set("X-PEP-Android-Cookie-Epoch", String(platform.cookieEpoch()));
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
      return response;
    } finally {
      pending.delete(controller);
      upstream?.removeEventListener("abort", cancel);
    }
  };
  function invalidate() {
    epoch++;
    for (const requestLocal of pending) requestLocal.abort();
    if (!captureOnly) {
      snapshotPlatform.cancelTransfers();
      cancelPatientFiles();
    }
    for (const clear of privateState) clear();
  }
  const runtime = makeClientRuntime(fetchHub);
  let capture: { voice: VoiceCapture; leaving: boolean } | undefined;
  function makeVoiceCapture(...args: Parameters<typeof runtime.makeVoiceCapture>): VoiceCapture {
    const voice = runtime.makeVoiceCapture(...args);
    capture = { voice, leaving: false };
    return {
      ...voice,
      dispose() {
        if (capture?.voice === voice) capture = undefined;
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

  const http = { ...runtime.http, accessEpoch };
  const rpc = createRpcClient(origin, http);
  const clinical = createClinicalHttpClient(origin, http);

  async function request<A>(path: string, schema: Schema.Decoder<A>, options: HttpOptions = {}) {
    const start = epoch;
    return runHttpRequest(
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
      { signal: options.signal },
      runtime.http.run,
    );
  }

  async function streamAssistantMessage(
    threadId: string,
    input: typeof sendAssistantMessageInputSchema.Encoded,
    options: { onDelta: (delta: string) => void; signal: AbortSignal },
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
            new URL("/api/assistant/threads/" + encodeURIComponent(threadId) + "/messages", origin)
              .href,
            body,
            {
              threadId,
              onDelta: options.onDelta,
              assertCurrent,
              signal,
              headers: { Origin: origin, "X-PEP-Android-Cookie-Epoch": String(cookies) },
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
    agenda: createAgendaOperations(rpc),
    consultations: createConsultationOperations(rpc),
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
            "Atualize o aplicativo Android para exportar arquivos de sincronização (.pepdelta).",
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
            "Atualize o aplicativo Android para importar arquivos de sincronização (.pepdelta).",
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
        records.clear();
        encounterFocus.clear();
        denied.clear();
        privateState.clear();
        void runtime.dispose();
      }
    },
    notifyRecord(event: Extract<PlumaServerEvent, { type: "record.changed" }>) {
      for (const observer of records) observer(event);
    },
    observeRecords(
      observer: (event: Extract<PlumaServerEvent, { type: "record.changed" }>) => void,
    ) {
      records.add(observer);
      return () => {
        records.delete(observer);
      };
    },
    notifyEncounterFocus(event: Extract<PlumaServerEvent, { type: "encounter.focus.changed" }>) {
      for (const observer of encounterFocus) observer(event);
    },
    observeEncounterFocus(
      observer: (event: Extract<PlumaServerEvent, { type: "encounter.focus.changed" }>) => void,
    ) {
      encounterFocus.add(observer);
      return () => {
        encounterFocus.delete(observer);
      };
    },
    observeDenied(observer: () => void) {
      denied.add(observer);
      return () => {
        denied.delete(observer);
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
