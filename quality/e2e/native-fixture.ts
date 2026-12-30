import { test as base, expect } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Result, Schema, Deferred, Effect } from "effect";
import { NativeServerReadySchema } from "../../packages/contracts/src/native-auth";
import {
  FixtureBindConflict,
  freePort,
  nativeStartupError,
  portClosed,
  retryFixtureBind,
  runCommand,
} from "./local-process";

interface NativeBrowserTarget {
  webUrl: string;
  apiUrl: string;
  directory: string;
  logs: () => string;
}
export const test = base.extend<{
  native: NativeBrowserTarget;
  fixtureServer: "clinical" | "calendar" | "acoustic";
}>({
  fixtureServer: ["clinical", { option: true }],
  native: async ({ browser, fixtureServer }, use) => {
    await retryFixtureBind(async () => {
      const useStatic = process.env.PLUMA_E2E_STATIC === "1";
      const port = await freePort();
      const directory = mkdtempSync(join(tmpdir(), "pluma-native-browser-"));
      const webUrl = `http://127.0.0.1:${port}`;
      const controller = new AbortController();
      const work: ReturnType<typeof runCommand>[] = [];
      const ready = await Effect.runPromise(Deferred.make<string>());
      let apiUrl: string | undefined;
      let bindConflict = false;
      let logs = "Browser: " + browser.version() + "\n";
      let buffer = "";
      const capture = (chunk: string) => {
        logs = (logs + chunk).slice(-65536);
      };
      try {
        const apiPort = useStatic ? port : fixtureServer === "calendar" ? await freePort() : 0;
        const server = runCommand(
          "bun",
          [
            resolve(
              {
                clinical: "apps/server/src/server.ts",
                calendar: "quality/e2e/google-calendar-server.ts",
                acoustic: "quality/e2e/acoustic-review-server.ts",
              }[fixtureServer],
            ),
            "--port",
            String(apiPort),
            "--no-open",
            "--vault",
            join(directory, "clinic.plumavault"),
            "--web-origin",
            webUrl,
          ],
          {
            timeout: 120000,
            signal: controller.signal,
            env: {
              ...process.env,
              PLUMA_DISABLE_OS_KEYRING: "1",
              PLUMA_TELEMETRY_ENABLED: "false",
              PLUMA_POSTHOG_TOKEN: "",
              PLUMA_TELEMETRY_RELAY_URL: "",
              PLUMA_OTLP_ENDPOINT: "",
            },
            onOutput: (chunk) => {
              capture(chunk);
              buffer += chunk;
              const lines = buffer.split("\n");
              buffer = lines.pop() ?? "";
              for (const line of lines) {
                try {
                  const parsed = Schema.decodeUnknownResult(NativeServerReadySchema)(
                    JSON.parse(line),
                  );
                  if (Result.isSuccess(parsed))
                    Effect.runSync(Deferred.succeed(ready, parsed.success.origin));
                } catch {
                  continue;
                }
              }
            },
          },
        );
        work.push(server);
        apiUrl = await Promise.race([
          Effect.runPromise(Deferred.await(ready)),
          server.then((result) => {
            const error = nativeStartupError(result.output, apiPort);
            bindConflict = apiUrl === undefined && error instanceof FixtureBindConflict;
            throw error;
          }),
        ]);
        if (!useStatic) {
          work.push(
            runCommand(
              "bun",
              [
                "run",
                "--filter",
                "@pluma/web",
                "dev",
                "--port",
                String(port),
                "--strictPort",
                "--bypass-lock",
              ],
              {
                timeout: 120000,
                signal: controller.signal,
                env: { ...process.env, VITE_API_BASE_URL: apiUrl },
                onOutput: capture,
              },
            ),
          );
        }
        await expect
          .poll(
            async () => {
              try {
                return (await fetch(webUrl, { signal: AbortSignal.timeout(1000) })).status;
              } catch {
                return 0;
              }
            },
            { timeout: 15000 },
          )
          .toBe(200);
        await use({ webUrl, apiUrl, directory, logs: () => logs });
      } finally {
        controller.abort();
        await Promise.allSettled(work);
        rmSync(directory, { recursive: true, force: true });
        if (!bindConflict) {
          expect(await portClosed(port)).toBe(true);
          if (apiUrl && Number(new URL(apiUrl).port) !== port) {
            expect(await portClosed(Number(new URL(apiUrl).port))).toBe(true);
          }
        }
      }
    });
  },
});
export { expect };
