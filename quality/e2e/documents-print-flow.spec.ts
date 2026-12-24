import { Schema } from "effect";
import { examRequestOutputSchema } from "@pluma/contracts/exam-request";
import { medicalCertificateOutputSchema } from "@pluma/contracts/certificate";
import { expect, test } from "@playwright/test";
import { patientDocumentFileFormats } from "@pluma/contracts/patient-document";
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
  test.setTimeout(70_000);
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
  await page.getByRole("link", { name: /Abrir documento e opções de entrega.*Hemograma/u }).click();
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
        windows: true,
        serpro: false,
        externalPdf: true,
        bound: false,
      },
      headers: {
        "Access-Control-Allow-Origin": new URL(page.url()).origin,
        "Access-Control-Allow-Credentials": "true",
      },
    });
  });
  const certificatePrintPromise = page.context().waitForEvent("page");
  await page.getByRole("link", { name: "Abrir documento e opções de entrega" }).first().click();
  const certificatePrint = await certificatePrintPromise;
  await expectPrintPreview(certificatePrint, "Atestado", "certificate");
  const certificatePath =
    apiBaseUrl + new URL(certificatePrint.url()).pathname.replace("/print/", "/api/");
  const signing = certificatePrint.locator("section.no-print").filter({
    has: certificatePrint.getByRole("heading", { name: "Assinatura digital · ICP-Brasil" }),
  });
  await signing.getByRole("combobox", { name: "Método de assinatura" }).selectOption("vidaas");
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
  let completedSignatures = 0;
  let importedSignature: { reviewed: boolean; pdfBase64: string } | undefined;
  let cancelGate: Promise<void> | undefined;
  const windowsApproval = Promise.withResolvers<void>();
  let windowsSubmission: unknown;
  const mockSigning = async (route: import("@playwright/test").Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/finish")) completedSignatures += 1;
    if (path.endsWith("/finish-local")) {
      windowsSubmission = route.request().postDataJSON();
      await windowsApproval.promise;
    }
    if (route.request().method() === "DELETE" && cancelGate) {
      await cancelGate;
      await route.fulfill({ status: 404, json: { error: "Operação expirada." } });
      return;
    }
    if (path.endsWith("/import-signed")) importedSignature = route.request().postDataJSON();
    const json =
      path.endsWith("/finish") || path.endsWith("/import-signed") || path.endsWith("/finish-local")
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
  await signing.getByRole("button", { name: "Cancelar" }).click();
  await expect(prepare).toBeVisible();
  expect(completedSignatures).toBe(0);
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
  approvedQr = true;
  await expect(
    signing.getByText("PDF assinado, verificado e arquivado com a evidência de validação."),
  ).toBeVisible();
  expect(completedSignatures).toBe(1);
  await expect(
    signing.getByRole("link", { name: "Imprimir cópia em papel (sem validade digital)" }),
  ).toHaveAttribute(
    "href",
    new RegExp(
      "/api/patient-documents/" +
        syntheticAttempt +
        "/file\\?sha256=" +
        "a".repeat(64) +
        "&view=signed$",
    ),
  );
  await expect(
    signing.getByRole("link", { name: "Baixar PDF assinado", exact: true }),
  ).toHaveAttribute(
    "href",
    new RegExp(
      "/api/patient-documents/" + syntheticAttempt + "/file\\?sha256=" + "a".repeat(64) + "$",
    ),
  );
  await certificatePrint.reload();
  await signing.getByRole("combobox", { name: "Método de assinatura" }).selectOption("externalPdf");
  await cpf.fill("123.456.789-09");
  await prepare.click();
  const importButton = signing.getByRole("button", { name: "Verificar e arquivar PDF" });
  await expect(importButton).toBeDisabled();
  await expect(signing.getByRole("link", { name: "Baixar PDF exato para revisão" })).toBeVisible();
  const syntheticFile = Buffer.from(
    "mock PDF boundary; actual signatures are exercised by HTTP tests",
  );
  await signing.getByLabel("Importar PDF assinado").setInputFiles({
    name: "ficcao-assinada.pdf",
    mimeType: "application/pdf",
    buffer: syntheticFile,
  });
  await expect(importButton).toBeDisabled();
  await signing.getByRole("checkbox", { name: /Conferi todas as páginas/ }).check();
  await importButton.click();
  await expect(
    signing.getByRole("link", { name: "Baixar PDF assinado", exact: true }),
  ).toBeVisible();
  expect(importedSignature).toEqual({
    reviewed: true,
    pdfBase64: syntheticFile.toString("base64"),
  });
  let installed = false;
  const thumbprint = "b".repeat(64);
  await page.context().route("**/api/vidaas/certificates", async (route) => {
    await route.fulfill({
      json: {
        certificates: installed
          ? [
              {
                fingerprint: thumbprint,
                subject: "Certificado sintético",
                expiresAt: "2099-01-01T00:00:00.000Z",
              },
            ]
          : [],
      },
    });
  });
  await certificatePrint.reload();
  await signing.getByRole("combobox", { name: "Método de assinatura" }).selectOption("windows");
  await cpf.fill("123.456.789-09");
  await expect(
    signing.getByText("Nenhum certificado válido encontrado para este CPF."),
  ).toBeVisible();
  await expect(prepare).toBeDisabled();
  installed = true;
  await signing.getByRole("button", { name: "Atualizar certificados" }).click();
  await expect(prepare).toBeEnabled();
  await prepare.click();
  await expect(
    signing.getByRole("link", { name: "Abrir PDF exato para revisão (nova aba)" }),
  ).toHaveAttribute("href", /\/preview\?view=inline$/);
  const windowsSign = signing.getByRole("button", {
    name: "Assinar e salvar com certificado do Windows",
  });
  await expect(windowsSign).toBeDisabled();
  await signing.getByRole("checkbox", { name: /Conferi todas as páginas/ }).check();
  await windowsSign.click();
  try {
    await expect(signing.getByText(/Aguardando o certificado do Windows/)).toBeVisible();
    // A phone confirmation must outlast the ordinary 15-second HTTP request deadline.
    await new Promise<void>((resolve) => setTimeout(resolve, 16_000));
    await expect(windowsSign).toBeDisabled();
    await expect(
      signing.getByRole("link", { name: "Baixar PDF assinado", exact: true }),
    ).toHaveCount(0);
  } finally {
    windowsApproval.resolve();
  }
  await expect(
    signing.getByRole("link", { name: "Baixar PDF assinado", exact: true }),
  ).toBeVisible();
  expect(windowsSubmission).toEqual({
    provider: "windows",
    fingerprint: thumbprint,
    reviewed: true,
  });
  await page.context().unroute("**/api/vidaas/certificates");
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
  const edit = page.getByRole("button", { name: "Editar com revisão" });
  const cancel = page.getByRole("button", { name: "Cancelar edição" });
  const input = page.getByRole("textbox", { name: field, exact: true });
  const review = page.getByRole("button", { name: reviewLabel });
  const dialog = page.getByRole("dialog");
  const headers = { Origin: new URL(page.url()).origin };
  const pathname = new URL(path).pathname;
  const localText = "Minha alteração em andamento";
  const staleMessage = "O documento ou a revisão não pertence ao histórico atual deste paciente.";
  const browserWrites: string[] = [];
  const observe = (request: import("@playwright/test").Request) => {
    if (request.method() === "PATCH" && new URL(request.url()).pathname === pathname)
      browserWrites.push(request.url());
  };
  page.on("request", observe);
  try {
    await edit.click();
    await input.fill(localText);
    const peer = await page.request.patch(path, { headers, data: peerUpdate });
    expect(peer.status()).toBe(200);
    const peerRecord: unknown = await peer.json();

    // A reconciled history must block the stale form before opening a review.
    await expect(page.getByRole("alert").filter({ hasText: staleMessage })).toBeVisible();
    await expect(review).toBeDisabled();
    await review.focus();
    await expect(review).not.toBeFocused(); // disabled button is not a keyboard target
    await expect(dialog).toHaveCount(0);
    expect(browserWrites).toEqual([]);
    await expect(input).toHaveValue(localText);
    expect(await (await page.request.get(path)).json()).toEqual(peerRecord);

    // Explicitly reopen the current revision and test real keyboard focus.
    await cancel.click();
    await edit.click();
    await input.fill(localText);
    await expect(review).toBeEnabled();
    await review.focus();
    await expect(review).toBeFocused();
    await review.press("Enter");
    await expect(dialog.getByRole("heading", { level: 2 })).toBeFocused();

    // A peer may also commit after preflight/confirmation but before our PATCH
    // reaches the hub. Preserve the actual server CAS regression in that race.
    const latestUpdatedAt = pathname.startsWith("/api/exam-requests/")
      ? Schema.decodeUnknownSync(examRequestOutputSchema)(peerRecord).examRequest.updatedAt
      : Schema.decodeUnknownSync(medicalCertificateOutputSchema)(peerRecord).medicalCertificate
          .updatedAt;
    let racedPeer: Awaited<ReturnType<typeof page.request.patch>> | undefined;
    const intercept = async (route: import("@playwright/test").Route) => {
      if (route.request().method() === "PATCH")
        racedPeer = await page.request.patch(path, {
          headers,
          data: {
            ...peerUpdate,
            expectedUpdatedAt: latestUpdatedAt,
            ...(pathname.startsWith("/api/exam-requests/")
              ? { requestedExams: ["Revisão concorrente sintética"] }
              : { body: "Segunda revisão concorrente sintética" }),
          },
        });
      await route.continue();
    };
    await page.route(path, intercept);
    try {
      const rejected = page.waitForResponse(
        (response) =>
          response.request().method() === "PATCH" && new URL(response.url()).pathname === pathname,
      );
      await dialog.getByRole("button", { name: "Confirmar alteração" }).click();
      const result = await rejected;
      expect(racedPeer?.status()).toBe(200);
      expect(result.status()).toBe(409);
      expect(await result.text()).toContain("alterado em outra sessão");
      await expect(
        dialog.getByRole("alert").filter({
          hasText: /alterado em outra sessão|não pertence ao histórico atual deste paciente/u,
        }),
      ).toBeVisible();
      expect(browserWrites).toEqual([path]);
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      expect(await (await page.request.get(path)).json()).toEqual(await racedPeer?.json());
    } finally {
      await page.unroute(path, intercept);
    }
    await dialog.getByRole("button", { name: "Voltar e corrigir" }).click();
    await expect(input).toHaveValue(localText);
    await cancel.click();
  } finally {
    page.off("request", observe);
  }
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
