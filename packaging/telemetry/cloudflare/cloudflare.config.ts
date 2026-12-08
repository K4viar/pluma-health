import { bindings, defineConfig, exports } from "cf/config";
export default defineConfig(({ mode }) => {
  const staging = mode === "staging";
  const origin = process.env.PLUMA_POSTHOG_ORIGIN || "https://us.i.posthog.com";
  if (!["https://us.i.posthog.com", "https://eu.i.posthog.com"].includes(origin))
    throw Error("Invalid PostHog origin");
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
