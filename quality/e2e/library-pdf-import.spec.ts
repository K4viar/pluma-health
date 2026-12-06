import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import {
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  signInAsAdmin,
} from "./helpers";

test("library extracts PDFs locally, saves reviewed text, and preserves drafts for rejected files", async ({
  page,
  context,
}, testInfo) => {
  const renderer = await context.newPage();
  await renderer.setContent(
    "<h1>Fonte PDF sintetica</h1><p>marcadorbiblioteca: consultar os dados revisados antes de usar.</p>",
  );
  const readable = await renderer.pdf({ format: "A4" });
  await renderer.setContent("<canvas width='300' height='120'></canvas>");
  const scan = await renderer.evaluate(() => {
    const canvas = document.querySelector("canvas");
    if (!canvas) throw new Error("Missing fixture canvas");
    const drawing = canvas.getContext("2d");
    if (!drawing) throw new Error("Missing fixture drawing context");
    drawing.fillStyle = "white";
    drawing.fillRect(0, 0, 300, 120);
    drawing.fillStyle = "black";
    drawing.font = "24px sans-serif";
    drawing.fillText("Imagem sintetica", 10, 60);
    return canvas.toDataURL("image/png");
  });
  await renderer.setContent(`<img alt="" src="${scan}">`);
  const imageOnly = await renderer.pdf({ format: "A4" });
  await renderer.close();
  await Promise.all([
    writeFile(testInfo.outputPath("knowledge-readable.pdf"), readable),
    writeFile(testInfo.outputPath("knowledge-image-only.pdf"), imageOnly),
  ]);
  await signInAsAdmin(page);
  await openMainNavigation(page, "Biblioteca");
  await page
    .getByRole("navigation", { name: "Seções da biblioteca" })
    .getByRole("button", { name: "Bases de conhecimento", exact: true })
    .click();
  await page.getByRole("button", { name: "Adicionar base de conhecimento", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Adicionar base de conhecimento", exact: true });
  const upload = dialog.getByLabel("Arquivo local (PDF, TXT, MD ou CSV)");
  const source = dialog.getByLabel("Texto da fonte");
  let savedSources = 0;
  const workerRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/library/knowledge"))
      savedSources++;
    if (request.url().includes("pdf.worker.min.mjs")) workerRequests.push(request.url());
  });
  const workerGate = Promise.withResolvers<void>();
  const workerStarted = Promise.withResolvers<void>();
  await page.route("**/pdfjs/pdf.worker.min.mjs", async (route) => {
    workerStarted.resolve();
    await workerGate.promise;
    await route.continue();
  });
  await source.fill("Rascunho antes da leitura.");
  try {
    await upload.setInputFiles({
      name: "cancelado.pdf",
      mimeType: "application/pdf",
      buffer: readable,
    });
    await workerStarted.promise;
    await expect(source).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancelar leitura", exact: true }).click();
    await expect(
      dialog.getByText("Leitura cancelada. O texto anterior foi mantido."),
    ).toBeVisible();
    await expect(source).toBeEnabled();
    await expect(source).toHaveValue("Rascunho antes da leitura.");
    expect(savedSources).toBe(0);
  } finally {
    workerGate.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
  await upload.setInputFiles({
    name: "Fonte PDF sintetica.pdf",
    mimeType: "application/pdf",
    buffer: readable,
  });
  await expect(source).toHaveValue(/marcadorbiblioteca/u);
  await expect(dialog.getByLabel("Título", { exact: true })).toHaveValue("Fonte PDF sintetica");
  await expect(source).toBeEnabled();
  expect(savedSources).toBe(0);
  expect(workerRequests.length).toBeGreaterThan(0);
  expect(workerRequests.every((url) => new URL(url).origin === new URL(page.url()).origin)).toBe(
    true,
  );
  await expectNoSeriousAccessibilityViolations(page);
  await page.screenshot({ path: testInfo.outputPath("pdf-review.png"), fullPage: true });
  await dialog.getByRole("button", { name: "Salvar fonte", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(savedSources).toBe(1);
  await page.getByLabel("Termo de busca").fill("marcadorbiblioteca");
  await page.getByRole("button", { name: "Buscar na base", exact: true }).click();
  await expect(page.locator("blockquote").filter({ hasText: "marcadorbiblioteca" })).toBeVisible();

  await page.getByRole("button", { name: "Adicionar base de conhecimento", exact: true }).click();
  await source.fill("Rascunho preservado para revisar.");
  await upload.setInputFiles("quality/e2e/fixtures/knowledge-protected.pdf");
  await expect(dialog.getByText(/protegido por senha/u)).toBeVisible();
  await expect(source).toHaveValue("Rascunho preservado para revisar.");
  await upload.setInputFiles({
    name: "digitalizado.pdf",
    mimeType: "application/pdf",
    buffer: imageOnly,
  });
  await expect(dialog.getByText(/não contém texto selecionável/u)).toBeVisible();
  await expect(source).toHaveValue("Rascunho preservado para revisar.");
  await upload.setInputFiles({
    name: "invalido.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("PDF incompleto"),
  });
  await expect(dialog.getByText(/Não foi possível ler este PDF/u)).toBeVisible();
  await expect(source).toHaveValue("Rascunho preservado para revisar.");
  await upload.setInputFiles({
    name: "grande.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(2_000_001),
  });
  await expect(dialog.getByText(/até 2 MB com nome/u)).toBeVisible();
  await expect(source).toHaveValue("Rascunho preservado para revisar.");
  expect(savedSources).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("pdf-error-keeps-draft.png"), fullPage: true });
});
