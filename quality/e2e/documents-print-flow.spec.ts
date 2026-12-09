import { Schema } from "effect";
import { examRequestOutputSchema } from "@medsuite/contracts/exam-request";
import { medicalCertificateOutputSchema } from "@medsuite/contracts/certificate";
import { expect, test } from "@playwright/test";
import { patientDocumentFileFormats } from "@medsuite/contracts/patient-document";
import {
  apiBaseUrl,
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  signInAsAdmin,
} from "./helpers";
import type { Page } from "@playwright/test";

test("documents, exam requests, certificates, and print previews remain usable", async ({
  page,
}) => {
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente Documentos E2E",
    cpf: "987.654.321-00",
  });

  await page.getByRole("tab", { name: "Exames" }).click();
  await expect(page.getByRole("heading", { name: "Exames", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Check-up" }).click();
  await page.getByLabel("Indicação clínica").fill("Rastreamento metabólico anual");
  await page
    .getByLabel("Motivo da emissão fora de atendimento")
    .fill("Solicitação administrativa registrada fora de consulta.");
  await page.getByRole("button", { name: "Revisar solicitação" }).click();
  await page
    .getByRole("dialog", { name: "Revisar e emitir solicitação" })
    .getByRole("button", { name: "Confirmar emissão" })
    .click();
  await expect(page.getByRole("heading", { name: "Solicitações anteriores" })).toBeVisible();
  await expect(page.getByText("Hemograma")).toBeVisible();

  await page.getByRole("tab", { name: "Resumo", exact: true }).click();
  const examPrintPromise = page.context().waitForEvent("page");
  await page.getByRole("link", { name: /Prévia de impressão.*Hemograma/u }).click();
  const examPrint = await examPrintPromise;
  await expectPrintPreview(examPrint, "Solicitação de exames", "exam");
  const examPath = apiBaseUrl + new URL(examPrint.url()).pathname.replace("/print/", "/api/");
  await examPrint.close();
  await page.getByRole("tab", { name: "Exames", exact: true }).click();
  const { examRequest } = Schema.decodeUnknownSync(examRequestOutputSchema)(
    await (await page.request.get(examPath)).json(),
  );
  await checkConcurrentEdit(
    page,
    examPath,
    { expectedUpdatedAt: examRequest.updatedAt, requestedExams: ["Outro exame sintético"] },
    "Indicação clínica",
    "Revisar solicitação",
  );

  const picker = page.getByLabel("Arquivo");
  const formats = (await picker.getAttribute("accept"))?.split(",").map((type) => type.trim());
  expect(new Set(formats?.filter((type) => type.includes("/")))).toEqual(
    new Set(Object.keys(patientDocumentFileFormats)),
  );
  await picker.setInputFiles({
    name: "resultado-e2e.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("resultado normal"),
  });
  await page.getByLabel("Resultado/laudo").fill("Resultado sem alterações relevantes.");
  await page.getByRole("button", { name: "Arquivar documento" }).click();
  await expect(page.getByRole("heading", { name: "Documentos arquivados" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "resultado-e2e" })).toBeVisible();
  await page.getByRole("tab", { name: "Resumo", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: /Baixar arquivo.*resultado-e2e/u }).click();
  expect((await download).suggestedFilename()).toBe("resultado-e2e.txt");
  await expectNoSeriousAccessibilityViolations(page);

  await page.getByRole("tab", { name: "Atestados" }).click();
  await expect(page.getByRole("heading", { name: "Atestados", exact: true })).toBeVisible();
  await page.getByLabel("Texto").fill("Declaro comparecimento em consulta nesta data.");
  await page
    .getByLabel("Motivo da emissão fora de atendimento")
    .fill("Segunda via solicitada pelo paciente fora do atendimento.");
  await page.getByRole("button", { name: "Revisar atestado" }).click();
  await page
    .getByRole("dialog", { name: "Revisar e emitir atestado" })
    .getByRole("button", { name: "Confirmar emissão" })
    .click();
  await expect(page.getByRole("heading", { name: "Atestados anteriores" })).toBeVisible();
  await expect(
    page.locator("p").filter({ hasText: "Declaro comparecimento" }).last(),
  ).toBeVisible();

  // Synthetic provider status: no external authorization or real certificate is used.
  await page.context().route("**/api/vidaas/status", async (route) => {
    await route.fulfill({
      json: {
        available: true,
        vidaasRequiresCpf: true,
        windows: false,
        serpro: false,
        bound: false,
      },
      headers: {
        "Access-Control-Allow-Origin": new URL(page.url()).origin,
        "Access-Control-Allow-Credentials": "true",
      },
    });
  });
  const certificatePrintPromise = page.context().waitForEvent("page");
  await page.getByRole("link", { name: "Abrir prévia de impressão" }).first().click();
  const certificatePrint = await certificatePrintPromise;
  await expectPrintPreview(certificatePrint, "Atestado", "certificate");
  const certificatePath =
    apiBaseUrl + new URL(certificatePrint.url()).pathname.replace("/print/", "/api/");
  const signing = certificatePrint.locator("section.no-print").filter({
    has: certificatePrint.getByRole("heading", { name: "Assinatura digital · ICP-Brasil" }),
  });
  const cpf = signing.getByLabel("Seu CPF (primeira assinatura)");
  const prepare = signing.getByRole("button", { name: "Preparar assinatura" });
  await expect(cpf).toBeVisible();
  await expect(prepare).toBeDisabled();
  await cpf.fill("123.456.789-09");
  await expect(prepare).toBeEnabled();
  await certificatePrint.setViewportSize({ width: 390, height: 844 });
  await cpf.focus();
  await expect(cpf).toBeFocused();
  expect(await signing.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  );
  const syntheticAttempt = "3e21e6c0-498f-43d8-86f8-4241f370e1b0";
  let approvedQr = false;
  let deniedQr = false;
  let cancelGate: Promise<void> | undefined;
  const mockSigning = async (route: import("@playwright/test").Route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "DELETE" && cancelGate) {
      await cancelGate;
      await route.fulfill({ status: 404, json: { error: "Operação expirada." } });
      return;
    }
    const json = path.endsWith("/finish")
      ? { documentId: syntheticAttempt, sha256: "a".repeat(64) }
      : path.endsWith("/prepare")
        ? { attemptId: syntheticAttempt, expiresAt: new Date(Date.now() + 300000).toISOString() }
        : path.endsWith("/begin")
          ? { kind: "qr", payload: "synthetic:authorization:do-not-scan" }
          : path.endsWith("/poll")
            ? { status: deniedQr ? "denied" : approvedQr ? "authorized" : "pending" }
            : { cancelled: true };
    await route.fulfill({ json });
  };
  await page.context().route("**/api/vidaas/prepare", mockSigning);
  await page.context().route("**/api/vidaas/attempts/" + syntheticAttempt + "**", mockSigning);
  await prepare.click();
  await signing.getByRole("checkbox", { name: /Conferi todas as páginas/ }).check();
  await signing.getByRole("button", { name: "Solicitar autorização VIDaaS" }).click();
  await expect(
    signing.getByRole("img", { name: "QR Code de autorização do certificado" }),
  ).toBeVisible();
  await expect(signing.getByRole("button", { name: "Assinar e arquivar PDF" })).toHaveCount(0);
  await expect(signing.getByLabel("Identificador de credencial")).toHaveCount(0);
  expect(await signing.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  );
  approvedQr = true;
  await expect(signing.getByRole("button", { name: "Assinar e arquivar PDF" })).toBeEnabled();
  await signing.getByRole("button", { name: "Cancelar" }).click();
  await expect(prepare).toBeVisible();
  // Recovery must wait for cancellation, including an already removed attempt.
  deniedQr = true;
  await prepare.click();
  await signing.getByRole("checkbox", { name: /Conferi todas as páginas/ }).check();
  await signing.getByRole("button", { name: "Solicitar autorização VIDaaS" }).click();
  const restart = signing.getByRole("button", { name: "Reiniciar" });
  await expect(restart).toBeEnabled();
  const cancellation = Promise.withResolvers<void>();
  cancelGate = cancellation.promise;
  try {
    await restart.click();
    await expect(restart).toBeDisabled();
    await expect(prepare).toHaveCount(0);
  } finally {
    cancellation.resolve();
  }
  await expect(prepare).toBeVisible();
  deniedQr = false;
  cancelGate = undefined;
  // UI completion is mocked here; the separate HTTP integration tests verify real cryptographic archival.
  await prepare.click();
  await signing.getByRole("checkbox", { name: /Conferi todas as páginas/ }).check();
  await signing.getByRole("button", { name: "Solicitar autorização VIDaaS" }).click();
  await signing.getByRole("button", { name: "Assinar e arquivar PDF" }).click();
  await expect(
    signing.getByText("PDF assinado, verificado e arquivado com a evidência de validação."),
  ).toBeVisible();
  await expect(signing.getByRole("link", { name: "Baixar PDF" })).toHaveAttribute(
    "href",
    new RegExp("/api/patient-documents/" + syntheticAttempt + "/file$"),
  );
  await page.context().unroute("**/api/vidaas/prepare", mockSigning);
  await page.context().unroute("**/api/vidaas/attempts/" + syntheticAttempt + "**", mockSigning);
  await page.context().unroute("**/api/vidaas/status");
  await certificatePrint.close();
  await expectNoSeriousAccessibilityViolations(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.reload();
  const { medicalCertificate } = Schema.decodeUnknownSync(medicalCertificateOutputSchema)(
    await (await page.request.get(certificatePath)).json(),
  );
  await checkConcurrentEdit(
    page,
    certificatePath,
    { expectedUpdatedAt: medicalCertificate.updatedAt, body: "Atestado de outro profissional" },
    "Texto",
    "Revisar atestado",
  );
});
async function checkConcurrentEdit(
  page: Page,
  path: string,
  peerUpdate: object,
  field: string,
  reviewLabel: string,
) {
  await page.getByRole("button", { name: "Editar com revisão" }).click();
  const input = page.getByRole("textbox", { name: field, exact: true });
  await input.fill("Minha alteração em andamento");
  const peer = await page.request.patch(path, {
    headers: { Origin: new URL(page.url()).origin },
    data: peerUpdate,
  });
  expect(peer.status()).toBe(200);
  const review = page.getByRole("button", { name: reviewLabel });
  await review.focus();
  await review.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { level: 2 })).toBeFocused();
  await dialog.getByRole("button", { name: "Confirmar alteração" }).click();
  await expect(dialog.getByRole("alert")).toContainText("alterado em outra sessão");
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "Voltar e corrigir" }).click();
  await expect(input).toHaveValue("Minha alteração em andamento");
  await page.getByRole("button", { name: "Cancelar edição" }).click();
}

async function expectPrintPreview(page: Page, title: string, name: string) {
  try {
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  } catch (error) {
    await test.info().attach(name + "-print-state", {
      body: await page.locator("body").innerText(),
      contentType: "text/plain",
    });
    await test
      .info()
      .attach(name + "-print-image", { body: await page.screenshot(), contentType: "image/png" });
    throw error;
  }
}
