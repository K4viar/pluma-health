import { createHash } from "node:crypto";
import { sessionStatusSchema } from "@pluma/contracts/auth";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { encounterDocumentSchema } from "@pluma/contracts/clinical/encounter-documents";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { Schema } from "effect";
import { examRequestOutputSchema } from "@pluma/contracts/exam-request";
import { medicalCertificateOutputSchema } from "@pluma/contracts/certificate";
import { expect, test } from "@playwright/test";
import { patientDocumentFileFormats } from "@pluma/contracts/patient-document";
import {
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
  type PrepareDocumentReview,
} from "@pluma/contracts/clinical/document-review";
import {
  prepareSyntheticDocument,
  confirmSyntheticDocument,
  requireReviewableDocument,
  configureSyntheticProfessional,
  attestSyntheticPatient,
  syntheticReviewWarnings,
  readActiveSyntheticEditorScope,
  syntheticPrescriptionContent,
} from "../fixtures/document-review";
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
  test.setTimeout(120_000);
  await signInAsAdmin(page);
  await configureSyntheticProfessional(async (path, method, body) => {
    const response = await page.request.fetch(apiBaseUrl + path, {
      method,
      headers: { Origin: new URL(page.url()).origin },
      ...(body !== undefined && { data: body }),
    });
    return new Response(await response.text(), { status: response.status() });
  });
  await createPatientAndOpen(page, {
    name: "Paciente Documentos E2E",
    cpf: "987.654.321-00",
  });

  await page.getByRole("tab", { name: "Exames" }).click();
  await expect(page.getByRole("heading", { name: "Exames", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Check-up" }).click();
  await page
    .getByRole("textbox", { name: "Indicação clínica", exact: true })
    .fill("Rastreamento metabólico anual");
  await page
    .getByRole("textbox", { name: "Motivo da emissão fora de atendimento", exact: true })
    .fill("Solicitação administrativa registrada fora de consulta.");
  await chooseFormalMode(page, "paper");
  await page
    .getByRole("checkbox", { name: /Revisei o texto e incluí apenas os dados necessários/u })
    .check();
  await page.getByRole("button", { name: "Revisar solicitação" }).click();
  await page
    .getByRole("dialog", { name: "Revisar e emitir solicitação" })
    .getByRole("button", { name: "Confirmar emissão" })
    .click();
  await expect(page.getByRole("dialog", { name: "Revisar e emitir solicitação" })).toBeHidden();
  await expect(page.getByRole("heading", { name: "Solicitações anteriores" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Hemograma, Glicemia/u })).toBeVisible();

  await page.getByRole("tab", { name: "Resumo", exact: true }).click();
  await page.getByRole("link", { name: "Ver exames", exact: true }).click();
  const examPrintPromise = page.context().waitForEvent("page");
  await page
    .getByRole("link", { name: "Abrir documento e opções de entrega", exact: true })
    .click();
  const examPrint = await examPrintPromise;
  await expectPrintPreview(examPrint, "Solicitação de exames", "exam");
  const examPath = apiBaseUrl + new URL(examPrint.url()).pathname.replace("/print/", "/api/");
  await examPrint.close();
  await page.getByRole("tab", { name: "Exames", exact: true }).click();
  await checkConcurrentEdit(
    page,
    examPath,
    "examRequest",
    "Indicação clínica",
    "Revisar solicitação",
    "paper",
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
  await page
    .getByRole("textbox", { name: "Resultado/laudo", exact: true })
    .fill("Resultado sem alterações relevantes.");
  await page.getByRole("button", { name: "Arquivar documento" }).click();
  await expect(page.getByRole("heading", { name: "Documentos arquivados" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^resultado-e2e/u })).toBeVisible();
  await page.getByRole("tab", { name: "Resumo", exact: true }).click();
  await page.getByRole("link", { name: "Ver arquivos", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Baixar arquivo", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("resultado-e2e.txt");
  await expectNoSeriousAccessibilityViolations(page);

  await page.getByRole("tab", { name: "Atestados" }).click();
  await expect(page.getByRole("heading", { name: "Atestados", exact: true })).toBeVisible();
  await page.getByLabel("Data de comparecimento", { exact: true }).fill("2025-01-10");
  await chooseFormalMode(page, "electronic_candidate");
  await page
    .getByRole("textbox", { name: "Motivo da emissão fora de atendimento", exact: true })
    .fill("Segunda via solicitada pelo paciente fora do atendimento.");
  await page.getByRole("button", { name: "Revisar atestado" }).click();
  await page
    .getByRole("dialog", { name: "Revisar e emitir atestado" })
    .getByRole("button", { name: "Confirmar emissão" })
    .click();
  await expect(page.getByRole("dialog", { name: "Revisar e emitir atestado" })).toBeHidden();
  await expect(page.getByRole("heading", { name: "Atestados anteriores" })).toBeVisible();
  await expect(
    page.locator("p").filter({ hasText: "Declaro o comparecimento" }).last(),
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
  await expectPrintPreview(certificatePrint, "Declaração de comparecimento", "certificate");
  await expect(
    certificatePrint.getByRole("button", {
      name: "Imprimir cópia em papel (sem validade digital)",
    }),
  ).toHaveCount(0);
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
  await signing.getByRole("checkbox", { name: /Conferi titular, CPF e CRM/ }).check();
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
  const previewSha256 = "c".repeat(64);
  let approvedSourceHead: string | undefined;
  let importedSignature:
    { reviewed: boolean; pdfBase64: string; previewSha256: string } | undefined;
  let cancelGate: Promise<void> | undefined;
  const windowsApproval = Promise.withResolvers<void>();
  const windowsRequested = Promise.withResolvers<void>();
  let windowsSubmission: unknown;
  const mockSigning = async (route: import("@playwright/test").Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/prepare")) {
      const data = route.request().postDataJSON();
      expect(data.confirmIdentityBinding).toBe(true);
      expect(data.expectedSourceHead).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      approvedSourceHead = data.expectedSourceHead;
    }
    if (path.endsWith("/finish")) completedSignatures += 1;
    if (path.endsWith("/finish-local")) {
      windowsSubmission = route.request().postDataJSON();
      windowsRequested.resolve();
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
        ? { documentId: syntheticAttempt, sha256: "a".repeat(64), sourceHead: approvedSourceHead }
        : path.endsWith("/prepare")
          ? {
              attemptId: syntheticAttempt,
              expiresAt: new Date(Date.now() + 300000).toISOString(),
              sourceHead: approvedSourceHead,
              previewSha256,
            }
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
  await signing.getByRole("checkbox", { name: /Conferi titular, CPF e CRM/ }).check();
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
    previewSha256,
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
  await signing.getByRole("checkbox", { name: /Conferi titular, CPF e CRM/ }).check();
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
  await certificatePrint.clock.install();
  await windowsSign.click();
  try {
    await expect(signing.getByText(/Aguardando o certificado do Windows/)).toBeVisible();
    // Native approval can outlast the ordinary HTTP deadline.
    await windowsRequested.promise;
    await certificatePrint.clock.fastForward(16_000);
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
    previewSha256,
    reviewed: true,
  });
  await page.context().unroute("**/api/vidaas/certificates");
  await page.context().unroute("**/api/vidaas/prepare", mockSigning);
  await page.context().unroute("**/api/vidaas/attempts/" + syntheticAttempt + "**", mockSigning);
  await page.context().unroute("**/api/vidaas/status");
  await certificatePrint.close();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.reload();
  await checkConcurrentEdit(
    page,
    certificatePath,
    "medicalCertificate",
    "Data de comparecimento",
    "Revisar atestado",
    "electronic_candidate",
  );
});
async function chooseFormalMode(page: Page, mode: "paper" | "electronic_candidate") {
  await page
    .getByRole("combobox", { name: "Destino do documento", exact: true })
    .selectOption(mode);
  await page
    .getByRole("checkbox", { name: /Conferi o documento oficial com foto e o CPF deste paciente/u })
    .check();
}
async function checkConcurrentEdit(
  page: Page,
  path: string,
  kind: "examRequest" | "medicalCertificate",
  field: string,
  reviewLabel: string,
  mode: "paper" | "electronic_candidate",
) {
  const edit = page.getByRole("button", { name: "Editar com revisão" });
  const cancel = page.getByRole("button", { name: "Cancelar edição" });
  const input =
    kind === "examRequest"
      ? page.getByRole("textbox", { name: field, exact: true })
      : page.getByLabel(field, { exact: true });
  const review = page.getByRole("button", { name: reviewLabel });
  const dialog = page.getByRole("dialog");
  const headers = { Origin: new URL(page.url()).origin };
  const send = async (endpoint: string, method: "GET" | "PATCH" | "POST", body?: unknown) => {
    const response = await page.request.fetch(apiBaseUrl + endpoint, {
      method,
      headers,
      ...(body !== undefined && { data: body }),
    });
    return new Response(await response.text(), { status: response.status() });
  };
  const localText = kind === "examRequest" ? "Minha alteração em andamento" : "2025-02-10";
  const staleMessage = "O documento ou a revisão não pertence ao histórico atual deste paciente.";
  const commitPath = "/api/document-reviews/confirm";
  const browserWrites: string[] = [];
  const observe = (request: import("@playwright/test").Request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === commitPath)
      browserWrites.push(request.url());
  };
  async function peerUpdate(pass: number) {
    const current = await page.request.get(path);
    expect(current.ok()).toBe(true);
    const body = await current.json();
    const item =
      kind === "examRequest"
        ? Schema.decodeUnknownSync(examRequestOutputSchema)(body).examRequest
        : Schema.decodeUnknownSync(medicalCertificateOutputSchema)(body).medicalCertificate;
    if (!item.sourceHead) throw new Error("O documento sintético não expõe sua revisão de origem.");
    const content: PrepareDocumentReview["content"] =
      kind === "examRequest"
        ? {
            kind,
            purpose: {
              kind: "exam_request",
              diagnosisDisclosure: { kind: "absent" },
              minimumNecessaryConfirmed: true,
            },
            requestedExams: [
              pass === 1 ? "Outro exame sintético" : "Revisão concorrente sintética",
            ],
            clinicalIndication: "Indicação clínica conferida pelo segundo editor",
            notes: "",
            outsideEncounterReason: item.outsideEncounterReason,
          }
        : {
            kind,
            purpose: {
              kind: "attendance",
              attendanceDate: pass === 1 ? "2025-01-11" : "2025-01-12",
              startTime: null,
              endTime: null,
            },
            certificateType: "attendance",
            body: "",
            startDate: null,
            durationDays: null,
            outsideEncounterReason: item.outsideEncounterReason,
          };
    const identityCheck = await attestSyntheticPatient(
      (endpoint, method, data) => send(endpoint, method, data),
      item.patientId,
    );
    const prepared = requireReviewableDocument(
      await prepareSyntheticDocument((endpoint, method, data) => send(endpoint, method, data), {
        target: {
          operation: "amend",
          id: item.id,
          expectedUpdatedAt: item.updatedAt,
          expectedSourceHead: item.sourceHead,
        },
        editorScope: { kind: "outside", patientId: item.patientId, consultationId: null },
        mode,
        content,
        identityCheck,
      }),
    );
    const warnings = syntheticReviewWarnings(prepared);
    await confirmSyntheticDocument(
      (endpoint, method, data) => send(endpoint, method, data),
      prepared,
      {
        requestId: crypto.randomUUID(),
        amendmentReason: "Revisão concorrente sintética confirmada",
        ...(warnings.length
          ? {
              warningOverride: {
                acknowledged: true,
                reviewedWarnings: warnings,
                reason: "Revisão sintética",
              },
            }
          : {}),
      },
    );
    return (await page.request.get(path)).json();
  }
  async function editLocal() {
    await edit.click();
    await input.fill(localText);
    await chooseFormalMode(page, mode);
    if (kind === "examRequest")
      await page
        .getByRole("checkbox", { name: /Revisei o texto e incluí apenas os dados necessários/u })
        .check();
    await page
      .getByRole("textbox", { name: "Motivo da alteração", exact: true })
      .fill("Alteração local sintética para verificação de concorrência");
  }
  page.on("request", observe);
  try {
    await editLocal();
    const peerRecord = await peerUpdate(1);
    await expect(page.getByRole("alert").filter({ hasText: staleMessage })).toBeVisible();
    await expect(review).toBeDisabled();
    await review.focus();
    await expect(review).not.toBeFocused();
    await expect(dialog).toHaveCount(0);
    expect(browserWrites).toEqual([]);
    await expect(input).toHaveValue(localText);
    expect(await (await page.request.get(path)).json()).toEqual(peerRecord);
    await cancel.click();
    await editLocal();
    await expect(review).toBeEnabled();
    await review.focus();
    await expect(review).toBeFocused();
    await review.press("Enter");
    await expect(dialog.getByRole("heading", { level: 2 })).toBeFocused();
    // Real peer commit after our canonical review was prepared but before its confirmation reaches the hub.
    let racedPeer: unknown;
    const intercept = async (route: import("@playwright/test").Route) => {
      if (route.request().method() === "POST") racedPeer = await peerUpdate(2);
      await route.continue();
    };
    const commitUrl = apiBaseUrl + commitPath;
    await page.route(commitUrl, intercept);
    try {
      const rejected = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" && new URL(response.url()).pathname === commitPath,
      );
      await dialog.getByRole("button", { name: "Confirmar alteração" }).click();
      const result = await rejected;
      expect(racedPeer).toBeDefined();
      expect(result.status()).toBe(409);
      await expect(dialog.getByRole("alert").first()).toBeVisible();
      expect(browserWrites).toEqual([commitUrl]);
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      expect(await (await page.request.get(path)).json()).toEqual(racedPeer);
    } finally {
      await page.unroute(commitUrl, intercept);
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

test("purpose changes clear old diagnosis, companion identity stays distinct, and typed referral is reviewed from the server", async ({
  page,
}) => {
  test.setTimeout(75_000);
  await signInAsAdmin(page);
  await configureSyntheticProfessional(async (path, method, body) => {
    const response = await page.request.fetch(apiBaseUrl + path, {
      method,
      headers: { Origin: new URL(page.url()).origin },
      ...(body !== undefined && { data: body }),
    });
    return new Response(await response.text(), { status: response.status() });
  });
  const cpf = syntheticCpf();
  let companionCpf = syntheticCpf();
  if (companionCpf === cpf) companionCpf = "52998224725";
  const patientName = "Paciente sintético finalidade";
  const companionName = "Acompanhante exclusivamente sintético";
  await createPatientAndOpen(page, { name: patientName, cpf });
  await page.getByRole("tab", { name: "Atestados", exact: true }).click();
  const purpose = page.getByRole("combobox", { name: "Tipo", exact: true });
  await purpose.selectOption("medical_leave");
  await page.getByLabel("Data inicial", { exact: true }).fill("2025-01-10");
  await page.getByLabel("Dias", { exact: true }).fill("2");
  await page
    .getByRole("combobox", { name: "Base de divulgação", exact: true })
    .selectOption("requested");
  await page
    .getByRole("textbox", { name: "Diagnóstico autorizado", exact: true })
    .fill("DIAGNÓSTICO SINTÉTICO A NÃO REUTILIZAR");
  await page
    .getByRole("checkbox", { name: /solicitação expressa e a concordância escrita/u })
    .check();
  await purpose.selectOption("attendance");
  await expect(page.getByRole("combobox", { name: "Base de divulgação", exact: true })).toHaveCount(
    0,
  );
  await purpose.selectOption("medical_leave");
  await expect(page.getByLabel("Data inicial", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Dias", { exact: true })).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "Base de divulgação", exact: true })).toHaveValue(
    "absent",
  );
  await expect(
    page.getByRole("textbox", { name: "Diagnóstico autorizado", exact: true }),
  ).toHaveCount(0);

  await purpose.selectOption("accompaniment");
  await page.getByLabel("Data de acompanhamento", { exact: true }).fill("2025-01-10");
  await page.getByLabel("Dias de acompanhamento", { exact: true }).fill("1");
  await page
    .getByRole("textbox", { name: "Motivo da emissão fora de atendimento", exact: true })
    .fill("Solicitação sintética de acompanhante");
  await page
    .getByRole("combobox", { name: "Destino do documento", exact: true })
    .selectOption("paper");
  const reviewCertificate = page.getByRole("button", { name: "Revisar atestado" });
  await expect(reviewCertificate).toBeDisabled();
  await page
    .getByRole("checkbox", { name: /Conferi o documento oficial com foto e o CPF deste paciente/u })
    .check();
  await page
    .getByRole("textbox", { name: "Nome do acompanhante", exact: true })
    .fill(companionName);
  await page.getByRole("textbox", { name: "CPF do acompanhante", exact: true }).fill(companionCpf);
  await page
    .getByRole("checkbox", { name: /Conferi documento oficial com foto e CPF do acompanhante/u })
    .check();
  const prepared = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/api/document-reviews/prepare",
  );
  await reviewCertificate.click();
  const response = await prepared;
  expect(response.ok(), await response.text()).toBe(true);
  const review = Schema.decodeUnknownSync(documentReviewResultSchema)(await response.json());
  expect(review.status).toBe("reviewable");
  expect(review.snapshot.model.identity.subject).toMatchObject({
    kind: "companion",
    person: { name: companionName, cpf: companionCpf },
  });
  expect(JSON.stringify(review.snapshot.model)).not.toContain(cpf);
  expect(JSON.stringify(review.snapshot.model)).not.toContain(patientName);
  expect(JSON.stringify(review.snapshot.model)).not.toContain(
    "DIAGNÓSTICO SINTÉTICO A NÃO REUTILIZAR",
  );
  const certDialog = page.getByRole("dialog", { name: "Revisar e emitir atestado" });
  await expect(certDialog.getByText("Nome: " + companionName, { exact: true })).toBeVisible();
  const committed = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/api/document-reviews/confirm",
  );
  await certDialog.getByRole("button", { name: "Confirmar emissão" }).click();
  const certificate = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
    await (await committed).json(),
  );
  expect(certificate.kind).toBe("medicalCertificate");
  if (certificate.kind !== "medicalCertificate") throw new Error("Wrong document kind");
  expect(certificate.entity.body).toContain("acompanhou atendimento médico");
  expect(certificate.entity.body).not.toContain("DIAGNÓSTICO SINTÉTICO");
  await expect(certDialog).toHaveCount(0);

  await page.getByRole("tab", { name: "Consulta", exact: true }).click();
  await page.getByRole("button", { name: "Iniciar atendimento" }).click();
  await page.getByRole("button", { name: "Adicionar documento" }).click();
  await page.getByRole("menuitem", { name: "A partir de modelo" }).click();
  const adding = page.getByRole("dialog", { name: "Adicionar documento" });
  await adding
    .getByRole("combobox", { name: "Modelo", exact: true })
    .selectOption("6c1a1000-0000-4000-8000-000000000106");
  await adding.getByRole("button", { name: "Criar documento" }).click();
  await expect(
    page.getByRole("textbox", { name: "Serviço de destino", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "Serviço de destino", exact: true })
    .fill("AMBULATÓRIO SINTÉTICO");
  await page
    .getByRole("textbox", { name: "Motivo e pergunta clínica", exact: true })
    .fill("PERGUNTA CLÍNICA SINTÉTICA");
  await page
    .getByRole("textbox", { name: "Resumo pertinente", exact: true })
    .fill("RESUMO DE ENCAMINHAMENTO SINTÉTICO");
  await page
    .getByRole("checkbox", { name: /Revisei o texto e incluí apenas os dados necessários/u })
    .check();
  const saved = page.waitForResponse(
    (draftResponse) =>
      draftResponse.request().method() === "PATCH" &&
      /^\/api\/encounters\/[^/]+\/documents\/[^/]+$/u.test(new URL(draftResponse.url()).pathname),
  );
  await page.getByRole("button", { name: "Salvar rascunho" }).click();
  const savedResponse = await saved;
  expect(savedResponse.ok(), await savedResponse.text()).toBe(true);
  await expect(page.getByRole("button", { name: "Salvar rascunho" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Revisar versão final" })).toBeEnabled();
  const tabs = page.getByRole("tablist", { name: "Documentos do atendimento" });
  const evolution = tabs.getByRole("tab", { name: "Evolução principal", exact: true });
  await evolution.click();
  await expect(evolution).toHaveAttribute("aria-selected", "true");
  const tab = tabs.getByRole("tab", { name: "Encaminhamento médico estruturado", exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("textbox", { name: "Serviço de destino", exact: true })).toHaveValue(
    "AMBULATÓRIO SINTÉTICO",
  );
  await page
    .getByRole("combobox", { name: "Destino do documento", exact: true })
    .selectOption("paper");
  await page
    .getByRole("checkbox", { name: /Conferi o documento oficial com foto e o CPF deste paciente/u })
    .check();
  await page
    .getByRole("textbox", { name: "Motivo da alteração", exact: true })
    .fill("Revisão final sintética do encaminhamento");
  await page.getByRole("button", { name: "Revisar versão final" }).click();
  const richDialog = page.getByRole("dialog", { name: "Revisar conteúdo e finalidade" });
  await expect(richDialog.getByText("PERGUNTA CLÍNICA SINTÉTICA", { exact: true })).toBeVisible();
  await expect(richDialog.getByText("AMBULATÓRIO SINTÉTICO", { exact: true })).toBeVisible();
  const richCommitted = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/api/document-reviews/confirm",
  );
  await richDialog.getByRole("button", { name: "Confirmar versão final" }).click();
  const referral = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
    await (await richCommitted).json(),
  );
  expect(referral.kind).toBe("encounterDocument");
  if (referral.kind !== "encounterDocument") throw new Error("Wrong document kind");
  expect(referral.entity.title).toBe("Encaminhamento médico");
  expect(referral.entity.issue?.purpose.kind).toBe("referral");
  expect(referral.entity.renderedHtml).toContain("AMBULATÓRIO SINTÉTICO");
});

const documentResponse = Schema.Struct({ document: encounterDocumentSchema });

test("rich document history is lazy, scoped to one selected record, and survives encounter completion", async ({
  page,
}) => {
  test.setTimeout(75_000);
  await signInAsAdmin(page);
  const origin = new URL(page.url()).origin;
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(apiBaseUrl + path, {
      headers: { Origin: origin },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const patch = async (path: string, data: unknown) => {
    const response = await page.request.patch(apiBaseUrl + path, {
      headers: { Origin: origin },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const patient = Schema.decodeUnknownSync(NativePatientOutputSchema)(
    await post("/api/patients", {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente histórico sintético",
        documentId: syntheticCpf(),
        dateOfBirth: "1980-05-12",
        sexGender: "not_disclosed",
      },
    }),
  ).patient;
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await post("/api/consultations/start", { patientId: patient.id, aiPreference: "manual" }),
  );
  const path = "/api/encounters/" + consultation.id + "/documents";
  const generic = Schema.decodeUnknownSync(documentResponse)(
    await post(path, {
      title: "Histórico interno de teste",
      kind: "custom",
      templateId: null,
      purpose: { kind: "internal_record" },
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "ANTES SINTÉTICO" }] }],
      },
    }),
  ).document;
  const updated = Schema.decodeUnknownSync(documentResponse)(
    await patch(path + "/" + generic.id, {
      expectedUpdatedAt: generic.updatedAt,
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "DEPOIS SINTÉTICO" }] }],
      },
    }),
  ).document;
  const typed = Schema.decodeUnknownSync(documentResponse)(
    await post(path, {
      title: "Orientações de teste",
      kind: "guidance",
      templateId: null,
      purpose: {
        kind: "guidance",
        instructions: "Orientação exclusivamente sintética",
        returnAdvice: "Retorno sintético",
        minimumNecessaryConfirmed: true,
      },
    }),
  ).document;
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.pathname === "/api/revisions" &&
      url.searchParams.get("entityType") === "encounterDocument"
    )
      requests.push(url.searchParams.get("entityId") ?? "");
  });
  const url = "/patients/" + patient.id + "?tab=consulta&encounterId=" + consultation.id;
  await page.goto(url);
  const tabs = page.getByRole("tablist", { name: "Documentos do atendimento" });
  await tabs.getByRole("tab", { name: generic.title }).click();
  const open = page.getByRole("button", { name: "Ver histórico de revisões", exact: true });
  await expect(open).toBeVisible();
  expect(requests).toEqual([]);
  await open.click();
  await expect(page.getByRole("heading", { name: "Histórico do documento" })).toBeVisible();
  await expect(page.getByText(/Documento do atendimento atualizado/u)).toBeVisible();
  expect(requests.length).toBeGreaterThan(0);
  expect(new Set(requests)).toEqual(new Set([generic.id]));
  await page.getByText(/Documento do atendimento atualizado/u).click();
  await expect(page.getByText(updated.sourceHead!, { exact: true })).toBeVisible();
  const clinicalDiff = page.getByRole("listitem").filter({
    has: page.getByRole("heading", { name: "Conteúdo clínico", exact: true }),
  });
  await expect(clinicalDiff.getByText("ANTES SINTÉTICO", { exact: true })).toBeVisible();
  await expect(clinicalDiff.getByText("DEPOIS SINTÉTICO", { exact: true })).toBeVisible();
  await tabs.getByRole("tab", { name: typed.title }).click();
  await expect(open).toBeVisible();
  expect(requests.every((id) => id === generic.id)).toBe(true);
  await open.click();
  await expect(page.getByText(/Documento do atendimento criado/u)).toBeVisible();
  expect(new Set(requests)).toEqual(new Set([generic.id, typed.id]));
  const { consultation: filled } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await patch("/api/consultations/" + consultation.id, {
      expectedUpdatedAt: consultation.updatedAt,
      reasonForEncounter: "Motivo sintético",
      assessment: "Avaliação sintética",
      plan: "Plano sintético",
    }),
  );
  await post("/api/consultations/" + consultation.id + "/complete", {
    expectedUpdatedAt: filled.updatedAt,
  });
  requests.length = 0;
  await page.goto(url);
  const choose = page.getByRole("combobox", { name: "Documento para histórico", exact: true });
  await expect(choose).toBeVisible();
  expect(requests).toEqual([]);
  await choose.selectOption({ value: typed.id });
  await expect(choose).toHaveValue(typed.id);
  await expect(page.getByRole("heading", { name: "Histórico do documento" })).toBeVisible();
  await expect(page.getByText(/Documento do atendimento criado/u)).toBeVisible();
  expect(new Set(requests)).toEqual(new Set([typed.id]));
});

test("only reviewed paper can print; internal records cannot enter patient handover on consultation closing", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signInAsAdmin(page);

  const origin = new URL(page.url()).origin;
  async function send(path: string, method: "GET" | "PATCH" | "POST", body?: unknown) {
    const response = await page.request.fetch(apiBaseUrl + path, {
      method,
      headers: { Origin: origin },
      ...(body === undefined ? {} : { data: body }),
    });
    return new Response(await response.text(), { status: response.status() });
  }
  const original = Schema.decodeUnknownSync(sessionStatusSchema)(
    await (await send("/api/session", "GET")).json(),
  ).user;
  if (!original) throw new Error("Synthetic profile unavailable");
  try {
    await configureSyntheticProfessional(send);
    const patientName = `Paciente Entrega ${Date.now()}`;
    await createPatientAndOpen(page, { name: patientName, cpf: syntheticCpf(), sex: "female" });
    const patientId = new URL(page.url()).pathname.split("/").at(-1)!;
    const patientPath = "/api/patients/" + patientId;
    async function correctAddress(address: string) {
      const {
        patient: {
          id: _id,
          createdAt: _createdAt,
          updatedAt: _updatedAt,
          revision,
          ...demographics
        },
      } = Schema.decodeUnknownSync(NativePatientOutputSchema)(
        await (await send(patientPath, "GET")).json(),
      );
      const corrected = await send(patientPath, "PATCH", {
        requestId: crypto.randomUUID(),
        expectedRevision: revision,
        reason: "Conferência sintética de endereço",
        demographics: { ...demographics, address },
      });
      expect(corrected.ok, await corrected.text()).toBe(true);
    }
    await correctAddress("Endereço residencial sintético da revisão");
    await page.reload();
    await page.getByRole("tab", { name: "Consulta", exact: true }).click();
    const [started] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/consultations/start" &&
          response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Iniciar atendimento" }).click(),
    ]);
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await started.json(),
    );
    const connectQr = page.getByTestId("open-server-connect-qr");
    await expect(connectQr).toHaveCount(0);
    await page.getByText("Uso de IA · Escolha não registrada", { exact: true }).click();
    const aiChoice = page.getByLabel("Escolha sobre IA neste atendimento");
    await aiChoice.selectOption("informed");
    await expect(connectQr).toBeVisible();
    await aiChoice.selectOption("declined");
    await expect(connectQr).toHaveCount(0);

    await page.getByLabel("Motivo do atendimento").fill("Cefaleia tensional");
    await page
      .getByLabel("Avaliação", { exact: true })
      .fill("Cefaleia primária sem sinais de alarme");
    await page.getByLabel("Conduta", { exact: true }).fill("Analgesia sintomática e hidratação");

    const tools = page.getByRole("complementary", { name: "Ferramentas do atendimento" });
    await tools.getByRole("button", { name: "Condutas", exact: true }).click();
    await tools.getByRole("button", { name: "Receitas", exact: true }).click();
    await page.getByLabel("Medicamento", { exact: true }).fill("Clonazepam 2 mg");
    await page.getByLabel("Dose", { exact: true }).fill("2 mg");
    await page.getByLabel("Via", { exact: true }).fill("Oral");
    await page.getByLabel("Frequência", { exact: true }).fill("Frequência sintética");
    await page.getByLabel("Duração", { exact: true }).fill("3 dias");
    await page.getByLabel("Quantidade", { exact: true }).fill("1 caixa");
    await page.getByRole("button", { name: "Revisar receita" }).click();
    const rxDialog = page.getByRole("dialog", { name: /Revisar e emitir/u });
    await rxDialog.getByRole("button", { name: "Confirmar emissão" }).click();
    await expect(page.getByText("1 receita", { exact: true })).toBeVisible();

    const scope = await readActiveSyntheticEditorScope(
      send,
      patientId,
      consultation.id,
      "prescription",
    );
    const paperReview = requireReviewableDocument(
      await prepareSyntheticDocument(send, {
        editorScope: scope,
        target: { operation: "create" },
        mode: "paper",
        identityCheck: await attestSyntheticPatient(send, patientId),
        content: syntheticPrescriptionContent({
          medications: [
            {
              medicationName: "Paracetamol 500 mg",
              dosage: "500 mg",
              route: "Oral",
              frequency: "Conforme revisão sintética",
              duration: "1 dia",
              quantity: "1 caixa",
              instructions: "MARCADOR PAPEL REVISADO",
            },
          ],
        }),
      }),
    );
    const warnings = syntheticReviewWarnings(paperReview);
    const paper = await confirmSyntheticDocument(send, paperReview, {
      requestId: crypto.randomUUID(),
      ...(warnings.length && {
        warningOverride: {
          acknowledged: true,
          reviewedWarnings: warnings,
          reason: "Conferência sintética",
        },
      }),
    });
    expect(paper.entity.issue?.mode).toBe("paper");
    await expect(page.getByText("2 receitas", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Revisar e concluir" }).first().click();
    const closeDialog = page.getByRole("dialog", { name: "Concluir atendimento" });
    await expect(closeDialog).toContainText("1 documento disponível para revisão após concluir");
    await closeDialog.getByRole("button", { name: "Confirmar conclusão" }).click();

    const handover = page.getByTestId("signed-documents-handover").first();
    await expect(handover).toBeVisible();
    await expect(handover).toContainText("Revisado para assinatura manuscrita");
    await expect(
      handover.getByRole("link", { name: "Revisar / imprimir original em papel" }),
    ).toHaveCount(1);
    await expect(
      handover.locator('a[href="/print/prescriptions/' + paper.entity.id + '"]'),
    ).toBeVisible();

    await handover.getByTestId("handover-share-all").click();
    const shareDialog = page.getByTestId("share-signed-documents-dialog");
    await expect(shareDialog).toBeVisible();
    await expect(shareDialog.getByTestId("share-download-button")).toHaveCount(0);
    await expect(shareDialog.getByTestId("share-copy-button")).toHaveCount(0);
    await expect(
      shareDialog.getByRole("link", { name: "Revisar / imprimir original em papel" }),
    ).toHaveCount(1);
    await shareDialog.getByRole("button", { name: "Fechar" }).click();

    await handover.getByTestId("handover-print-all").click();
    const modal = page.getByRole("dialog", { name: "Prévia de impressão" });
    await expect(modal.getByTestId("print-modal-share-patient")).toBeVisible();
    await expect(modal.getByTestId("print-reviewed-paper")).toBeDisabled();
    await modal.getByRole("button", { name: "Conferir emissão em papel" }).click();
    const preview = modal.getByRole("region", { name: "Prévia A4" });
    await expect(preview).toContainText("MARCADOR PAPEL REVISADO");
    await expect(preview).toContainText("Endereço residencial sintético da revisão");
    await expect(preview).toContainText("Endereço profissional exclusivamente sintético");
    await expect(preview).not.toContainText("Clonazepam");
    await page.evaluate(() => {
      window.print = () => {
        const surface = document.querySelector('[data-authorized-print="true"]');
        if (surface) document.body.dataset.syntheticPrinted = surface.textContent ?? "";
      };
    });
    await modal.getByTestId("print-reviewed-paper").click();
    await expect(page.locator("body")).toHaveAttribute(
      "data-synthetic-printed",
      /MARCADOR PAPEL REVISADO/u,
    );
    await expect(page.locator("body")).not.toHaveAttribute("data-synthetic-printed", /Clonazepam/u);
    // A changed patient head after preview may not reuse the previously authorized bytes.
    await page.evaluate(() => {
      delete document.body.dataset.syntheticPrinted;
    });
    await correctAddress("Endereço sintético alterado após revisão");
    await modal.getByTestId("print-reviewed-paper").click();
    await expect(modal.getByRole("alert")).toContainText("não pode ser impressa");
    await expect(page.locator("body")).not.toHaveAttribute("data-synthetic-printed", /./u);
    await expect(modal.getByTestId("print-reviewed-paper")).toBeDisabled();
    await modal.getByRole("button", { name: "Fechar" }).click();
  } finally {
    const restored = await send("/api/auth/profile", "PATCH", {
      crm: original.crm,
      professionalDocumentProfile: original.professionalDocumentProfile ?? null,
    });
    expect(restored.ok, await restored.text()).toBe(true);
  }
});

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

// Exercise actual Web Share preparation and scope changes with synthetic transport bytes.
// Full authenticated ICP-Brasil and pair archival are verified separately by native-vidaas.test.ts.
test("original sharing never reuses prepared files for a new archive digest and verifies both detached files", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signInAsAdmin(page);
  const created = await page.request.post(apiBaseUrl + "/api/patients", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente sintético para original",
        documentId: syntheticCpf(),
        dateOfBirth: "1987-01-01",
        sexGender: "female",
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
  const pdfA = "%PDF-1.7\nsynthetic original A";
  const pdfB = "%PDF-1.7\nsynthetic original B";
  const p7s = "synthetic detached file bytes";
  const documentId = crypto.randomUUID(),
    detachedId = crypto.randomUUID(),
    sourceId = crypto.randomUUID(),
    evidenceId = crypto.randomUUID();
  const now = new Date().toISOString();
  let variant: "embedded" | "detached" = "embedded";
  let corrupt = false;
  function archive() {
    const pdf = variant === "embedded" ? pdfA : pdfB;
    return {
      id: documentId,
      patientId: patient.id,
      consultationId: null,
      documentType: "pdf",
      title: variant === "embedded" ? "Original sintético A" : "Original sintético B",
      fileName: "original.pdf",
      mimeType: "application/pdf",
      sizeBytes: Buffer.byteLength(pdf),
      contentBase64: "",
      resultText: "",
      notes: "",
      createdByUserId: "synthetic-doctor",
      createdAt: now,
      updatedAt: now,
      signedPdf: {
        provider: variant === "embedded" ? "a1" : "serpro",
        policyOid: variant === "embedded" ? "2.16.76.1.7.1.11.1.3" : "2.16.76.1.7.1.1.2.3",
        sourceOrigin: "clinical_record",
        sourceKind: "encounterDocument",
        sourceId,
        sourceHead: "A".repeat(43),
        patientHead: "B".repeat(43),
        issueReviewDigest: "C".repeat(43),
        sha256: digest(pdf),
        contentSha256: digest(pdf),
        certificateSha256: "d".repeat(64),
        evidenceDocumentId: evidenceId,
        signerUserId: "synthetic-doctor",
        verifiedAt: now,
        ...(variant === "detached"
          ? {
              detachedSignatureDocumentId: detachedId,
              detachedSignature: {
                id: detachedId,
                sha256: digest(p7s),
                sizeBytes: Buffer.byteLength(p7s),
                mimeType: "application/pkcs7-signature",
              },
            }
          : {}),
      },
    };
  }
  await page.route(
    (url) =>
      url.pathname === "/api/patient-documents" && url.searchParams.get("patientId") === patient.id,
    async (route) => {
      await route.fulfill({ json: { patientDocuments: [archive()] } });
    },
  );
  await page.route(
    (url) => url.pathname === "/api/patient-documents/" + documentId + "/file",
    async (route) => {
      const url = new URL(route.request().url()),
        detached = url.searchParams.get("part") === "signature";
      const text = detached
        ? corrupt
          ? p7s + "altered"
          : p7s
        : variant === "embedded"
          ? pdfA
          : pdfB;
      expect(url.searchParams.get("sha256")).toBe(detached ? digest(p7s) : digest(text));
      await route.fulfill({
        contentType: detached ? "application/pkcs7-signature" : "application/octet-stream",
        body: text,
      });
    },
  );
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: ShareData) => {
        const files = await Promise.all(
          (data.files ?? []).map(async (file) => ({
            name: file.name,
            type: file.type,
            text: await file.text(),
          })),
        );
        document.documentElement.dataset.syntheticSharedFiles = JSON.stringify(files);
      },
    });
  });
  await page.goto("/patients/" + patient.id + "?tab=exames");
  const section = page.locator("#patient-exam-requests");
  const cardA = section.getByRole("article").filter({ hasText: "Original sintético A" });
  await cardA.getByRole("button", { name: "Preparar para compartilhar" }).click();
  await expect(cardA.getByRole("button", { name: "Compartilhar PDF assinado" })).toBeVisible();

  // Same patient and access epoch, same row id but a new archive selection. Trigger the
  // actual archive-list refetch by saving an unrelated synthetic attachment.
  variant = "detached";
  await section.getByRole("button", { name: "Arquivo", exact: true }).setInputFiles({
    name: "refetch-sintetico.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("refetch"),
  });
  await section.getByRole("button", { name: "Arquivar documento", exact: true }).click();
  const cardB = section.getByRole("article").filter({ hasText: "Original sintético B" });
  await expect(cardB).toBeVisible();
  await expect(cardB.getByRole("button", { name: "Compartilhar PDF assinado" })).toHaveCount(0);
  await expect(cardB.getByRole("button", { name: "Compartilhar PDF + P7S" })).toHaveCount(0);
  corrupt = true;
  await cardB.getByRole("button", { name: "Preparar para compartilhar" }).click();
  await expect(cardB.getByRole("alert")).toContainText("integridade");
  await expect(page.locator("html")).not.toHaveAttribute("data-synthetic-shared-files", /.+/u);
  corrupt = false;
  await cardB.getByRole("button", { name: "Preparar para compartilhar" }).click();
  await cardB.getByRole("button", { name: "Compartilhar PDF + P7S" }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-synthetic-shared-files",
    JSON.stringify([
      { name: "documento-assinado.pdf", type: "application/pdf", text: pdfB },
      { name: "documento-assinado.p7s", type: "application/pkcs7-signature", text: p7s },
    ]),
  );
});
