import { bindings, defineConfig, exports } from "cf/config";

/**
 * Validates a PostHog origin by parsing it as a URL and requiring an exact
 * https origin on an allowlisted host. Comparing the raw string against a
 * list is not a substring check, but parsing makes the intent explicit and
 * rejects hosts like `us.i.posthog.com.evil.com`, as well as any path,
 * query, credentials or non-default port smuggled into the value.
 */
function normalizePostHogOrigin(raw: string | undefined): string {
  const parsed = new URL(raw || "https://us.i.posthog.com");
  if (
    parsed.protocol !== "https:" ||
    !["us.i.posthog.com", "eu.i.posthog.com"].includes(parsed.hostname)
  )
    throw Error("Invalid PostHog origin");
  return parsed.origin;
}

export default defineConfig(({ mode }) => {
  const staging = mode === "staging";
  const origin = normalizePostHogOrigin(process.env.PLUMA_POSTHOG_ORIGIN);
  const name = staging ? "pluma-telemetry-staging" : "pluma-telemetry";
  return {
    worker: {
      name,
      entrypoint: "./worker.ts",
      compatibilityDate: "2026-12-08",
      compatibilityFlags: ["nodejs_compat"],
      workersDev: staging,
      ...(!staging ? { domains: ["telemetry.plumahealth.com.br"] } : {}),
      env: {
        QUOTA: bindings.durableObject({ worker: name, exportName: "Quota" }),
        UPSTREAM_ORIGIN: bindings.text(origin),
        UPSTREAM_TOKEN: bindings.secret(),
      },
      exports: { Quota: exports.durableObject({ storage: "sqlite" }) },
      observability: {
        enabled: true,
        redactQueryString: true,
        logs: { enabled: true, invocationLogs: false },
        traces: { enabled: false },
      },
    },
  };
});
