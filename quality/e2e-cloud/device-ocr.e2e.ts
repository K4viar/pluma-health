import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { LabExtractionProposal } from "../../packages/contracts/src/ai/ocr";
import { VersionedEncounterLabResult } from "../../packages/contracts/src/realtime/encounter-api";
import { createPatientAndOpen, setupFirstAdmin, signInAsAdmin } from "../e2e/helpers";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { freePort, runCommand } from "../e2e/local-process";

test("packaged browser recognizes synthetic labs on device", async ({ browser }) => {
  test.setTimeout(120_000);
  const directory = mkdtempSync(join(tmpdir(), "pluma-device-ocr-"));
  const port = await freePort();
  const origin = "http://127.0.0.1:" + port;
  const controller = new AbortController();
  const server = runCommand(
    resolve("output/cloud-release/pluma-health"),
    ["--port", String(port), "--no-open", "--vault", join(directory, "clinic.plumavault")],
    {
      signal: controller.signal,
      timeout: 120000,
      env: {
        ...process.env,
        PLUMA_DISABLE_OS_KEYRING: "1",
        PLUMA_TELEMETRY_ENABLED: "false",
        PLUMA_POSTHOG_TOKEN: "",
        PLUMA_TELEMETRY_RELAY_URL: "",
        PLUMA_OTLP_ENDPOINT: "",
      },
    },
  );
  const context = await browser.newContext({
    baseURL: origin,
    viewport: { width: 1280, height: 800 },
  });
  try {
    await expect
      .poll(
        async () => {
          try {
            return (await fetch(origin + "/healthz")).status;
          } catch {
            return 0;
          }
        },
        { timeout: 15000 },
      )
      .toBe(200);
    const page = await context.newPage();
    const external: string[] = [];
    const ocrRequests: string[] = [];
    context.on("request", (req) => {
      const url = new URL(req.url());
      if (url.protocol.startsWith("http") && url.origin !== origin) external.push(url.origin);
      if (url.pathname === "/api/ocr/extract") ocrRequests.push(url.pathname);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") console.error(msg.text());
    });
    page.on("pageerror", (err) => console.error(err));
    await setupFirstAdmin(page);
    await signInAsAdmin(page);
    await createPatientAndOpen(page, {
      name: "Paciente Laudo Sintético",
      cpf: "529.982.247-25",
      sex: "female",
      dateOfBirth: "1975-05-12",
    });
    await page.getByRole("tab", { name: "Exames", exact: true }).click();
    await page.getByRole("button", { name: "Importar laudo (PDF ou foto)", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Importar laudo (PDF ou foto)" });
    await dialog.getByLabel("Local do reconhecimento").selectOption("device");
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1200;
      canvas.height = 400;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 1200, 400);
      ctx.fillStyle = "black";
      ctx.font = "48px sans-serif";
      ctx.fillText("LAUDO SINTÉTICO", 60, 75);
      ctx.fillText("Data da coleta: 01/01/2025", 60, 160);
      ctx.fillText("Creatinina: 3,10 mg/dL", 60, 245);
      return canvas.toDataURL("image/png").split(",")[1]!;
    });
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith("/labs/extract-from-file"), {
        timeout: 90000,
      }),
      dialog.getByLabel("Arquivo do laudo").setInputFiles({
        name: "synthetic.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      }),
    ]);
    expect(response.status(), await response.text()).toBe(200);
    const proposal = Schema.decodeUnknownSync(LabExtractionProposal)(await response.json());
    expect(proposal.recognition).toBe("device");
    expect(proposal.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          analyte: "creatinine",
          value: 3.1,
          unit: "mg/dL",
          collectionDate: "2025-01-01",
        }),
      ]),
    );
    const confirm = dialog.getByRole("button", { name: "Confirmar e salvar exames no prontuário" });
    await expect(confirm).toBeDisabled();
    await dialog
      .getByRole("group", { name: "Creatinina sérica" })
      .getByRole("checkbox", { name: "Incluir resultado" })
      .check();
    await expect(confirm).toBeEnabled();
    const [approved] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().endsWith("/approve") && res.request().method() === "POST",
      ),
      confirm.click(),
    ]);
    expect(approved.status(), await approved.text()).toBe(201);
    const labs = Schema.decodeUnknownSync(Schema.Array(VersionedEncounterLabResult))(
      await approved.json(),
    );
    expect(labs[0]?.ocrSource?.recognition).toBe("device");
    expect(external).toEqual([]);
    expect(ocrRequests).toEqual([]);
  } finally {
    await context.close();
    controller.abort();
    await server.catch(() => undefined);
    rmSync(directory, { recursive: true, force: true });
  }
});
