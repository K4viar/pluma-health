import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { createHash, X509Certificate } from "node:crypto";
import type { DeviceExecutionBridge } from "@medsuite/contracts/ai/device-execution";

declare global {
  interface Window {
    plumaExecution?: DeviceExecutionBridge;
  }
}

const root = resolve(import.meta.dir, "../..");
const desktop = join(root, "apps/desktop");

test("remote Electron grants bounded local inference only after native approval", async () => {
  const aiDirectory = process.env.PLUMA_BRIDGE_TEST_AI_DIRECTORY;
  if (!aiDirectory)
    throw new Error("Run bun run cloud:test-bridge to install the isolated OCR fixture.");
  const directory = mkdtempSync(join(tmpdir(), "pluma-bridge-browser-"));
  const cert = join(directory, "test-cert.pem"),
    key = join(directory, "test-key.pem");
  const generated = Bun.spawnSync(
    [
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  if (generated.exitCode !== 0) {
    rmSync(directory, { recursive: true, force: true });
    throw new Error("Test TLS certificate unavailable");
  }
  const fingerprint = createHash("sha256")
    .update(
      new X509Certificate(readFileSync(cert)).publicKey.export({ type: "spki", format: "der" }),
    )
    .digest("base64");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert: Bun.file(cert), key: Bun.file(key) },
    fetch: (request) => {
      const pathname = new URL(request.url).pathname;
      return new Response(
        pathname === "/"
          ? '<!doctype html><title>Test hosted renderer</title><h1>Test hosted renderer</h1><iframe title="child" src="/frame"></iframe><a href="/print/test" target="_blank">Print</a>'
          : "<!doctype html><title>Child</title><p>Child</p>",
        { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } },
      );
    },
  });
  const origin = "https://127.0.0.1:" + server.port;
  const app = await electron
    .launch({
      executablePath: String(createRequire(join(desktop, "package.json"))("electron")),
      args: [
        desktop,
        "--user-data-dir=" + join(directory, "profile"),
        "--remote-url=" + origin,
        "--local-ai-directory=" + aiDirectory,
        "--nemotron-directory=" + join(directory, "no-speech-model"),
        "--ignore-certificate-errors-spki-list=" + fingerprint,
      ],
      cwd: root,
      chromiumSandbox: true,
    })
    .catch(async (error) => {
      await server.stop(true);
      rmSync(directory, { recursive: true, force: true });
      throw error;
    });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole("heading", { name: "Test hosted renderer" })).toBeVisible();
    expect(
      await page.evaluate(() => ({
        bridge: Boolean(window.plumaExecution),
        host: Reflect.has(window, "medsuiteDesktop"),
        node: Reflect.has(window, "require"),
      })),
    ).toEqual({ bridge: true, host: false, node: false });
    expect(await page.evaluate(() => window.plumaExecution!.status())).toEqual({
      enabled: false,
      capabilities: {
        ocr: false,
        deidentification: false,
        transcription: false,
        decision: false,
        resources: false,
      },
    });
    const testInput = {
      mediaType: "image/png" as const,
      contentBase64: readFileSync(join(root, "apps/local-ai/portable/ocr-test.png")).toString(
        "base64",
      ),
    };
    expect(
      await page.evaluate(
        (input) =>
          window.plumaExecution!.execute({
            id: crypto.randomUUID(),
            request: { kind: "ocr", input },
          }),
        testInput,
      ),
    ).toEqual({ ok: false, code: "disabled" });
    const child = page.frames().find((frame) => frame.url().endsWith("/frame"));
    expect(child).toBeDefined();
    expect(await child!.evaluate(() => Boolean(window.plumaExecution))).toBe(false);

    // Replace only the native confirmation result in this isolated test process.
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    expect((await page.evaluate(() => window.plumaExecution!.enable())).enabled).toBe(false);
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    });
    await expect
      .poll(() => page.evaluate(async () => (await window.plumaExecution!.enable()).enabled), {
        timeout: 10000,
        intervals: [3500],
      })
      .toBe(true);
    expect((await page.evaluate(() => window.plumaExecution!.status())).capabilities.ocr).toBe(
      true,
    );

    expect(
      await page.evaluate(() =>
        Reflect.apply(
          window.plumaExecution!.execute.bind(window.plumaExecution),
          window.plumaExecution,
          [{ id: crypto.randomUUID(), request: { kind: "ocr", input: { path: "/private/file" } } }],
        ),
      ),
    ).toEqual({ ok: false, code: "invalid" });
    expect(
      await page.evaluate(() =>
        Reflect.apply(
          window.plumaExecution!.execute.bind(window.plumaExecution),
          window.plumaExecution,
          [
            {
              id: crypto.randomUUID(),
              request: { kind: "shell", command: "not an allowed operation" },
            },
          ],
        ),
      ),
    ).toEqual({ ok: false, code: "invalid" });
    const result = await page.evaluate(
      (input) =>
        window.plumaExecution!.execute({
          id: crypto.randomUUID(),
          request: { kind: "ocr", input },
        }),
      testInput,
    );
    expect(result).toMatchObject({
      ok: true,
      result: {
        kind: "ocr",
        report: { pages: [{ page: 1, text: expect.stringContaining("LAUDO DE TESTE") }] },
      },
    });

    // A second job must succeed on the warm worker without another consent prompt.
    expect(
      await page.evaluate(
        (input) =>
          window.plumaExecution!.execute({
            id: crypto.randomUUID(),
            request: { kind: "ocr", input },
          }),
        testInput,
      ),
    ).toMatchObject({ ok: true, result: { kind: "ocr" } });
    // Missing native speech model fails closed; no server fallback is triggered.
    expect(
      await page.evaluate(() =>
        window.plumaExecution!.execute({
          id: crypto.randomUUID(),
          request: { kind: "transcription_start", sessionId: crypto.randomUUID() },
        }),
      ),
    ).toEqual({ ok: false, code: "unavailable" });
    const concurrency = await page.evaluate(async (input) => {
      const bridge = window.plumaExecution!;
      const id = crypto.randomUUID();
      const pending = bridge.execute({ id, request: { kind: "ocr", input } });
      const competing = await bridge.execute({
        id: crypto.randomUUID(),
        request: { kind: "ocr", input },
      });
      await bridge.cancel(id);
      return [await pending, competing];
    }, testInput);
    expect(concurrency).toEqual([
      { ok: false, code: "cancelled" },
      { ok: false, code: "busy" },
    ]);
    const popupPromise = app.waitForEvent("window");
    await page.getByRole("link", { name: "Print" }).click();
    const popup = await popupPromise;
    await popup.waitForLoadState();
    expect(await popup.evaluate(() => Boolean(window.plumaExecution))).toBe(false);
    await popup.close();
    await page.reload();
    expect((await page.evaluate(() => window.plumaExecution!.status())).enabled).toBe(false);
    expect(
      await page.evaluate(
        (input) =>
          window.plumaExecution!.execute({
            id: crypto.randomUUID(),
            request: { kind: "ocr", input },
          }),
        testInput,
      ),
    ).toEqual({ ok: false, code: "disabled" });
  } finally {
    await app.close();
    await server.stop(true);
    rmSync(directory, { recursive: true, force: true });
  }
});
