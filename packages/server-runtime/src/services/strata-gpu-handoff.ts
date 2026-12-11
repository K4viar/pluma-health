import type { ClinicianAiSettings } from "@pluma/contracts/ai/provider-config";
import { Effect, Schema } from "effect";
import { GpuVramUnavailableError } from "./gpu-scheduler";

const StrataHealth = Schema.Struct({ service: Schema.Literal("strata") });
const Unloaded = Schema.Struct({ status: Schema.Literals(["unloaded", "not loaded"]) });

export async function unloadStrata(
  origin: string,
  apiKey: string | undefined,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  const requestSignal = (timeout: number) =>
    AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]);
  try {
    const response = await fetch(`${origin}/health`, {
      proxy: false,
      redirect: "error",
      signal: requestSignal(Math.min(timeoutMs, 2000)),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return true;
    }
    if (!Schema.is(StrataHealth)(await response.json())) return true;
  } catch {
    return true;
  }
  try {
    const wait = Math.max(0, (timeoutMs - 2500) / 1000).toFixed(3);
    const response = await fetch(`${origin}/unload?wait=${wait}`, {
      method: "POST",
      proxy: false,
      headers: {
        "Content-Type": "application/json",
        ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
      },
      body: "{}",
      redirect: "error",
      signal: requestSignal(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    return Schema.is(Unloaded)(await response.json());
  } catch {
    return false;
  }
}

export function releaseConfiguredStrata(
  config: ClinicianAiSettings,
  localEndpoint: (baseUrl: string) => URL,
  reservationMib: number,
  timeoutMs: number,
) {
  return Effect.tryPromise({
    try: async (signal) => {
      const origins = new Map<string, string | undefined>();
      for (const model of [
        config.scribe,
        config.score_router,
        config.score_extractor,
        config.rx_selector,
      ]) {
        if (model?.kind !== "local") continue;
        const origin = localEndpoint(model.baseUrl).origin;
        if (model.apiKey || !origins.has(origin)) origins.set(origin, model.apiKey);
      }
      const unloaded = await Promise.all(
        [...origins].map(([origin, key]) => unloadStrata(origin, key, timeoutMs, signal)),
      );
      if (unloaded.includes(false)) throw new GpuVramUnavailableError(reservationMib);
    },
    catch: (error) => error,
  });
}
