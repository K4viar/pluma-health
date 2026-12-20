import type { SessionMarker } from "./session";
import type { TelemetryHistory } from "./history";
import type { ProcessMonitor } from "./processes";
import type { GpuSchedulerSnapshot } from "@pluma/server-runtime/gpu-scheduler";
import { randomUUID } from "node:crypto";
import { freemem, totalmem } from "node:os";
import { AiRole, type AiRole as Role } from "@pluma/contracts/ai/provider-config";
import { Effect, Schema } from "effect";
import {
  telemetryFeatureSchema,
  type TelemetryFeature,
  type TelemetryPreferences,
  type TelemetryStatus,
} from "@pluma/contracts/settings";
import { defaultPreferences, loadTelemetryPreferences } from "./preferences";
import manifest from "../../package.json" with { type: "json" };

type Category = "usage" | "performance" | "errors";
export type AnalyticsEvent =
  | { readonly event: "app_started"; readonly durationMs: number }
  | { readonly event: "app_start_failed" }
  | {
      readonly event: "operation";
      readonly feature: TelemetryFeature;
      readonly durationMs: number;
      readonly success: boolean;
    }
  | {
      readonly event: "inference";
      readonly role: Role;
      readonly backend: "local" | "cloud" | "injected";
      readonly durationMs: number;
      readonly success: boolean;
      readonly inputTokens?: number;
      readonly outputTokens?: number;
    };
type Properties = Record<string, string | number | boolean | null>;
type BufferedEvent = {
  uuid: string;
  timestamp: string;
  event: string;
  distinct_id: string;
  properties: Properties;
};
declare const PLUMA_RELEASE_RELAY_URL: string;
const releaseRelay = typeof PLUMA_RELEASE_RELAY_URL === "string" ? PLUMA_RELEASE_RELAY_URL : "";
export function analyticsConfig(env: NodeJS.ProcessEnv, requireEnabled = true) {
  if (requireEnabled && env.PLUMA_TELEMETRY_ENABLED !== "true") return undefined;
  const relay =
    (env.PLUMA_TELEMETRY_RELAY_URL ?? (env.PLUMA_POSTHOG_TOKEN ? "" : releaseRelay)).trim() ||
    undefined;
  const token = relay ? "pluma-relay-v1" : env.PLUMA_POSTHOG_TOKEN;
  if (!token) return undefined;
  try {
    const host = new URL(relay ?? env.PLUMA_POSTHOG_HOST ?? "");
    if (
      host.protocol !== "https:" ||
      host.username ||
      host.password ||
      host.search ||
      host.hash ||
      host.pathname !== "/"
    )
      return undefined;
    return { host: host.origin, token };
  } catch {
    return undefined;
  }
}
type Config = NonNullable<ReturnType<typeof analyticsConfig>>;
type State = ReturnType<typeof loadTelemetryPreferences>;
type SignalSink = {
  record: (
    feature: TelemetryFeature,
    durationMs: number,
    success: boolean,
    includeErrors: boolean,
  ) => void;
  revoke: () => void;
  close: () => Promise<void>;
};

function boundedNumber(n: number | undefined) {
  return typeof n === "number" && Number.isFinite(n)
    ? Math.max(0, Math.min(1_000_000_000_000, Math.round(n)))
    : 0;
}

export function makeAnalytics(
  config: Config | undefined,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
  state?: State,
  signals?: SignalSink,
  processMonitor?: ProcessMonitor,
  history?: TelemetryHistory,
  session?: SessionMarker,
) {
  const distinctId = state?.id ?? randomUUID();
  let preferences = state?.get() ?? defaultPreferences(Boolean(config));
  const queue: Array<{ category: Category; payload: BufferedEvent }> = [];
  const operations = new Map<TelemetryFeature, { count: number; failures: number; sum: number }>();
  let resources: TelemetryStatus["resources"] = null;
  let gpu: TelemetryStatus["gpu"] = null;
  let gpuReader: (() => Promise<GpuSchedulerSnapshot>) | undefined;
  let resourcePending = false;
  let resourceGeneration = 0;
  let lastCpu = process.cpuUsage(),
    lastSample = performance.now();
  let pending: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let retryAt = 0,
    failures = 0,
    dropped = 0;
  let closed = false;
  function enqueue(category: Category, event: string, properties: Properties) {
    if (!config || !preferences[category] || closed) return;
    if (queue.length >= 1000) {
      dropped++;
      return;
    }
    queue.push({
      category,
      payload: {
        uuid: randomUUID(),
        timestamp: new Date().toISOString(),
        event,
        distinct_id: distinctId,
        properties: {
          app_version: manifest.version,
          platform: process.platform === "win32" ? "win32" : "unknown",
          architecture: process.arch,
          $process_person_profile: false,
          $geoip_disable: true,
          ...properties,
        },
      },
    });
  }
  let started = false;
  const record = (event: AnalyticsEvent) =>
    Effect.sync(() => {
      if (closed) return;
      const feature =
        event.event === "operation"
          ? event.feature
          : event.event === "inference"
            ? "inference"
            : "startup";
      if (!Schema.is(telemetryFeatureSchema)(feature)) return;
      if (!["app_started", "app_start_failed", "operation", "inference"].includes(event.event))
        return;
      const duration = "durationMs" in event ? boundedNumber(event.durationMs) : 0;
      const success = event.event === "app_started" || ("success" in event && event.success);
      if (preferences.localDiagnostics) {
        history?.record(feature, duration, success);
        const previous = operations.get(feature) ?? { count: 0, failures: 0, sum: 0 };
        operations.set(feature, {
          count: previous.count + 1,
          failures: previous.failures + Number(!success),
          sum: previous.sum + duration,
        });
      }
      if (preferences.performance) signals?.record(feature, duration, success, preferences.errors);
      if (event.event === "app_started") {
        started = true;
        if ((preferences.localDiagnostics || preferences.errors) && session?.start()) {
          if (preferences.localDiagnostics) {
            history?.record("unclean_shutdown", 0, false);
            const previous = operations.get("unclean_shutdown") ?? {
              count: 0,
              failures: 0,
              sum: 0,
            };
            operations.set("unclean_shutdown", {
              count: previous.count + 1,
              failures: previous.failures + 1,
              sum: previous.sum,
            });
          }
          enqueue("errors", "unclean_shutdown", {});
        }
        enqueue(
          preferences.usage ? "usage" : "performance",
          preferences.usage ? event.event : "startup_performance",
          preferences.performance ? { duration_ms: duration } : {},
        );
      } else if (event.event === "app_start_failed") enqueue("errors", event.event, {});
      else if (event.event === "operation") {
        // One event per operation, with performance measurements only when enabled.
        if (!success)
          enqueue("errors", "operation_failed", {
            feature,
            ...(preferences.performance ? { duration_ms: duration } : {}),
          });
        else if (preferences.usage)
          enqueue("usage", "feature_used", {
            feature,
            ...(preferences.performance ? { duration_ms: duration } : {}),
          });
        else enqueue("performance", "operation_performance", { feature, duration_ms: duration });
      } else {
        if (!success && !preferences.performance)
          enqueue("errors", "operation_failed", { feature });
        enqueue("performance", "$ai_generation", {
          $ai_trace_id: randomUUID(),
          $ai_span_id: randomUUID(),
          $ai_session_id: null,
          $ai_span_name: "pluma.inference",
          $ai_latency: duration / 1000,
          ...(Schema.is(AiRole)(event.role) && { role: event.role }),
          ...(["local", "cloud", "injected"].includes(event.backend) && { backend: event.backend }),
          duration_ms: duration,
          ...(preferences.errors && { $ai_is_error: !success }),
          ...(event.inputTokens === undefined
            ? {}
            : { $ai_input_tokens: boundedNumber(event.inputTokens) }),
          ...(event.outputTokens === undefined
            ? {}
            : { $ai_output_tokens: boundedNumber(event.outputTokens) }),
        });
      }
    });
  function sample() {
    if (!preferences.localDiagnostics && !preferences.performance) return;
    const now = performance.now(),
      cpu = process.cpuUsage();
    const elapsed = Math.max(1, now - lastSample);
    const cpuPercent = Math.round(
      (cpu.user + cpu.system - lastCpu.user - lastCpu.system) / elapsed / 10,
    );
    lastSample = now;
    lastCpu = cpu;
    const memory = process.memoryUsage();
    const value = {
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      hostMemoryBytes: totalmem(),
      hostFreeBytes: freemem(),
      cpuPercent: Math.max(0, cpuPercent),
    };
    if (preferences.localDiagnostics) {
      resources = value;
      history?.sample(value.rssBytes, value.cpuPercent);
    }
    // At most one resource event every five minutes, rather than every sample.
    if (preferences.performance && now - lastExport >= 300_000) {
      lastExport = now;
      enqueue("performance", "resource_sample", {
        rss_mib: Math.round(value.rssBytes / 1048576),
        heap_mib: Math.round(value.heapUsedBytes / 1048576),
        cpu_percent: value.cpuPercent,
        host_memory_mib: Math.round(value.hostMemoryBytes / 1048576),
      });
    }
  }
  let lastExport = performance.now();
  let lastProcessSample = 0;
  async function sampleProcesses() {
    if (resourcePending || closed || (!preferences.localDiagnostics && !preferences.performance))
      return;
    resourcePending = true;
    const generation = resourceGeneration;
    try {
      const [processes, snapshot] = await Promise.all([
        processMonitor?.refresh(),
        gpuReader?.().catch(() => undefined),
      ]);
      if (closed || generation !== resourceGeneration) return;
      const safeGpu = snapshot
        ? {
            totalMib: snapshot.vram?.totalMib ?? null,
            freeMib: snapshot.vram?.freeMib ?? null,
            swaps: snapshot.swaps,
            evictions: snapshot.evictions,
            slots: snapshot.slots.map((slot) => ({
              component: slot.id,
              loaded: slot.loaded,
              reservedMib: slot.vramMib,
              activeLeases: slot.activeLeases,
            })),
          }
        : null;
      if (preferences.localDiagnostics) gpu = safeGpu;
      if (preferences.performance && performance.now() - lastProcessExport >= 300_000) {
        lastProcessExport = performance.now();
        for (const entry of processes ?? [])
          enqueue("performance", "sidecar_resource_sample", {
            component: entry.component,
            rss_mib: Math.round(entry.rssBytes / 1048576),
            cpu_percent: entry.cpuPercent,
            process_count: entry.processCount,
            ...(entry.gpuMemoryMib !== null && { gpu_memory_mib: entry.gpuMemoryMib }),
          });
        if (safeGpu?.totalMib != null && safeGpu.freeMib != null)
          enqueue("performance", "gpu_resource_sample", {
            total_mib: safeGpu.totalMib,
            free_mib: safeGpu.freeMib,
            swaps: safeGpu.swaps,
            evictions: safeGpu.evictions,
          });
      }
    } catch {
      // Resource inspection is optional and must never affect the server.
    } finally {
      resourcePending = false;
    }
  }
  let lastProcessExport = performance.now();
  let retryRequest: { id: string; attempt: number; signature: string } | undefined;
  const flush = () => {
    if (!config || !queue.length || Date.now() < retryAt) return Promise.resolve();
    if (pending) return pending;
    const ai = queue[0]?.payload.event.startsWith("$ai_") === true;
    const batch = queue.filter((x) => x.payload.event.startsWith("$ai_") === ai).slice(0, 20);
    const signature = batch.map((x) => x.payload.uuid).join(",");
    const request =
      retryRequest?.signature === signature
        ? { ...retryRequest, attempt: retryRequest.attempt + 1 }
        : { id: randomUUID(), attempt: 1, signature };
    retryRequest = request;
    const abort = new AbortController();
    controller = abort;
    pending = (async () => {
      try {
        const createdAt = new Date().toISOString();
        const response = await send(config.host + (ai ? "/i/v1/ai/events" : "/batch/"), {
          method: "POST",
          headers: ai
            ? {
                "content-type": "application/json",
                authorization: "Bearer " + config.token,
                "user-agent": "pluma-health/" + manifest.version,
                "PostHog-Sdk-Info": "pluma-health/" + manifest.version,
                "PostHog-Request-Id": request.id,
                "PostHog-Attempt": String(request.attempt),
                "PostHog-Request-Timestamp": createdAt,
              }
            : { "content-type": "application/json" },
          body: JSON.stringify(
            ai
              ? {
                  created_at: createdAt,
                  batch: batch.map((x) => ({
                    ...x.payload,
                    options: { process_person_profile: false },
                  })),
                }
              : { api_key: config.token, batch: batch.map((x) => x.payload) },
          ),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(closed ? 1000 : 5000)]),
          redirect: "error",
        });
        if (abort.signal.aborted) {
          await response.body?.cancel();
          return;
        }
        if (response.ok || [400, 401, 402, 403, 404, 413, 415].includes(response.status)) {
          const resultSchema = Schema.Struct({
            results: Schema.Record(
              Schema.String,
              Schema.Struct({ result: Schema.Literals(["ok", "warning", "drop", "retry"]) }),
            ),
          });
          const results: (typeof resultSchema.Type)["results"] | undefined =
            ai && response.ok
              ? await response
                  .json()
                  .then((value) => {
                    try {
                      return Schema.decodeUnknownSync(resultSchema)(value).results;
                    } catch {
                      return {};
                    }
                  })
                  .catch(() => ({}))
              : undefined;
          if (!results) await response.body?.cancel();
          if (abort.signal.aborted) return;
          let retry = false;
          for (const item of batch) {
            const result = results?.[item.payload.uuid]?.result;
            if (result === "retry" || (ai && response.ok && result === undefined)) {
              retry = true;
              continue;
            }
            const index = queue.indexOf(item);
            if (index >= 0) {
              queue.splice(index, 1);
              if (!response.ok || (ai && result !== "ok" && result !== "warning")) dropped++;
            }
          }
          if (retry) throw new Error("Retryable telemetry result");
          failures = 0;
          retryAt = 0;
          retryRequest = undefined;
          return;
        }
        if (response.status === 429) {
          const seconds = Number(response.headers.get("Retry-After"));
          retryAt =
            Date.now() +
            Math.max(
              60_000,
              Math.min(
                3_600_000,
                Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 300_000,
              ),
            );
          await response.body?.cancel();
          return;
        }
        await response.body?.cancel();
        throw new Error("Telemetry delivery failed");
      } catch {
        if (!abort.signal.aborted) {
          failures++;
          retryAt = Date.now() + Math.min(300_000, 2000 * 2 ** Math.min(failures, 8));
        }
      }
    })().finally(() => {
      pending = undefined;
      controller = undefined;
    });
    return pending;
  };
  const timer = setInterval(() => {
    sample();
    if (performance.now() - lastProcessSample >= 30_000) {
      lastProcessSample = performance.now();
      void sampleProcesses();
    }
    history?.flush();
    void flush();
  }, 10_000);
  timer.unref();
  sample();
  return {
    record,
    flush,
    setGpuReader(reader: () => Promise<GpuSchedulerSnapshot>) {
      gpuReader = reader;
    },
    status: (): TelemetryStatus => ({
      preferences,
      configured: Boolean(config),
      otlpConfigured: Boolean(signals),
      queued: queue.length,
      dropped,
      operations: Array.from(operations, ([feature, x]) => ({
        feature,
        count: x.count,
        failures: x.failures,
        meanMs: Math.round(x.sum / x.count),
      })),
      resources,
      history: preferences.localDiagnostics ? (history?.status() ?? []) : [],
      historyWritable: history?.writable() ?? true,
      gpu: preferences.localDiagnostics ? gpu : null,
      processes: preferences.localDiagnostics ? (processMonitor?.status() ?? []) : [],
    }),
    update(next: TelemetryPreferences) {
      state?.save(next);
      const changed =
        preferences.usage !== next.usage ||
        preferences.errors !== next.errors ||
        preferences.performance !== next.performance;
      preferences = next;
      if (!next.localDiagnostics && !next.errors) session?.stop();
      else if (started) session?.start();
      if (changed) {
        signals?.revoke();
        controller?.abort();
        queue.length = 0;
        retryAt = 0;
        failures = 0;
        retryRequest = undefined;
      }
      resourceGeneration++;
      if (!next.localDiagnostics) {
        gpu = null;
        processMonitor?.clear();
        operations.clear();
        history?.clear();
        resources = null;
      }
    },
    close: async () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      history?.flush();
      session?.stop();
      const final = pending ?? flush();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        final,
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 1000);
        }),
      ]);
      clearTimeout(timeout);
      controller?.abort();
      queue.length = 0;
      await signals?.close();
    },
  };
}
export type Analytics = ReturnType<typeof makeAnalytics>;
