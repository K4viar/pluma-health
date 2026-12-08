import { defineConfig, devices } from "@playwright/test";
import { resolve } from "node:path";
const useStatic = process.env.PEP_LOCAL_E2E_STATIC === "1";
const apiPort = Number(process.env.PEP_LOCAL_TEST_API_PORT ?? 18877);
const webPort = useStatic ? apiPort : Number(process.env.PEP_LOCAL_TEST_WEB_PORT ?? 15173);
const apiBaseUrl = "http://127.0.0.1:" + apiPort;
const webBaseUrl = useStatic ? apiBaseUrl : "http://127.0.0.1:" + webPort;
const databasePath =
  process.env.PEP_LOCAL_TEST_VAULT_PATH ?? resolve("output/e2e", "clinic.pepvault");
export default defineConfig({
  testDir: "quality/e2e",
  testMatch: "**/*.spec.ts",
  timeout: 30000,
  expect: { timeout: 10000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: webBaseUrl,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "setup", testMatch: "**/auth-setup.spec.ts" },
    { name: "chromium", testIgnore: "**/auth-setup.spec.ts", dependencies: ["setup"] },
  ],
  webServer: [
    {
      command: "bun apps/server/src/server.ts --no-open",
      url: apiBaseUrl + "/healthz",
      timeout: 30000,
      reuseExistingServer: false,
      env: {
        PEP_LOCAL_VAULT_PATH: databasePath,
        PEP_LOCAL_PORT: String(apiPort),
        PEP_LOCAL_WEB_ORIGIN: webBaseUrl,
        PEP_LOCAL_DISABLE_OS_KEYRING: "1",
        PLUMA_TELEMETRY_ENABLED: "false",
        PLUMA_POSTHOG_TOKEN: "",
        PLUMA_TELEMETRY_RELAY_URL: "",
        PLUMA_OTLP_ENDPOINT: "",
      },
    },
    ...(useStatic
      ? []
      : [
          {
            command:
              "bun run --filter @medsuite/web dev --port " +
              webPort +
              " --strictPort --bypass-lock",
            url: webBaseUrl,
            timeout: 30000,
            reuseExistingServer: false,
            env: { VITE_API_BASE_URL: apiBaseUrl },
          },
        ]),
  ],
});
