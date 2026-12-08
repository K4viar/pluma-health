import {
  ConfigProvider,
  Context,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Metric,
  Option,
  Tracer,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Otlp from "effect/observability/Otlp";
import type { TelemetryFeature } from "@medsuite/contracts/settings";
import manifest from "../../package.json" with { type: "json" };

export function makeOtlpSink(
  env: NodeJS.ProcessEnv,
  fetchImpl: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => Promise<Response> = fetch,
) {
  let url: URL;
  try {
    url = new URL(env.PLUMA_OTLP_ENDPOINT ?? "");
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
      return undefined;
  } catch {
    return undefined;
  }
  const baseUrl = url.href.replace(/\/$/, "");
  const headers = env.PLUMA_OTLP_TOKEN
    ? { Authorization: "Bearer " + env.PLUMA_OTLP_TOKEN }
    : undefined;
  const duration = Metric.histogram("pluma.operation.duration_ms", {
    boundaries: [10, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000],
  });
  const calls = Metric.counter("pluma.operation.count");
  const failures = Metric.counter("pluma.operation.failure_count");
  function create() {
    const abort = new AbortController();
    const transport: typeof fetch = Object.assign(
      (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        if (abort.signal.aborted) return Promise.resolve(new Response(null, { status: 204 }));
        return fetchImpl(input, {
          ...init,
          redirect: "error",
          signal: AbortSignal.any([
            abort.signal,
            AbortSignal.timeout(5000),
            ...(init?.signal ? [init.signal] : []),
          ]),
        });
      },
      { preconnect() {} },
    );
    const dependencies = Layer.mergeAll(
      FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, transport))),
      Layer.succeed(Metric.MetricRegistry, new Map()),
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
    );
    const runtime = ManagedRuntime.make(
      Otlp.layerJson({
        baseUrl,
        ...(headers && { headers }),
        resource: { serviceName: "pluma-health", serviceVersion: manifest.version },
        maxQueueSize: 256,
        maxBatchSize: 32,
        concurrency: 1,
        loggerExportInterval: "30 seconds",
        tracerExportInterval: "30 seconds",
        metricsExportInterval: "60 seconds",
        shutdownTimeout: "1 second",
        loggerMergeWithExisting: false,
      }).pipe(Layer.provideMerge(dependencies)),
    );
    return { runtime, abort };
  }
  let current: ReturnType<typeof create> | undefined;
  let retiring: Promise<void> | undefined;
  let samples = 0,
    active = 0;
  function revoke() {
    const old = current;
    current = undefined;
    if (!old) return;
    old.abort.abort();
    retiring = Promise.all([retiring, old.runtime.dispose().catch(() => {})]).then(() => undefined);
  }
  return {
    record(
      feature: TelemetryFeature,
      durationMs: number,
      success: boolean,
      includeErrors: boolean,
    ) {
      if (active >= 32) return;
      const instance = (current ??= create());
      const sampled = ++samples % 10 === 0 || (!success && includeErrors);
      const end = BigInt(Date.now()) * 1_000_000n;
      const start = end - BigInt(durationMs) * 1_000_000n;
      active++;
      void instance.runtime
        .runPromise(
          Effect.gen(function* () {
            const attrs = { feature };
            yield* Metric.update(Metric.withAttributes(duration, attrs), durationMs);
            yield* Metric.update(Metric.withAttributes(calls, attrs), 1);
            if (!success && includeErrors)
              yield* Metric.update(Metric.withAttributes(failures, attrs), 1);
            if (sampled) {
              const tracer = yield* Tracer.Tracer;
              const span = tracer.span({
                name: "pluma." + feature,
                parent: Option.none(),
                annotations: Context.empty(),
                links: [],
                startTime: start,
                kind: "internal",
                root: true,
                sampled: true,
              });
              span.attribute("pluma.feature", feature);
              span.end(
                end,
                success || !includeErrors ? Exit.succeed(undefined) : Exit.fail("operation_failed"),
              );
            }
            if (!success && includeErrors)
              yield* Effect.logWarning("operation_failed").pipe(Effect.annotateLogs({ feature }));
          }),
        )
        .catch(() => {})
        .finally(() => {
          active--;
        });
    },
    revoke,
    async close() {
      const old = current;
      current = undefined;
      if (old) {
        await old.runtime.dispose().catch(() => {});
        old.abort.abort();
      }
      await retiring;
    },
  };
}
