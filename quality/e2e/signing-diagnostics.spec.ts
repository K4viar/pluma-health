import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { openMainNavigation, signInAsAdmin } from "./helpers";

test("Settings test signature downloads the returned bytes and does not write clinical records", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAsAdmin(page);
  const fingerprint = "b".repeat(64);
  const pdf = Buffer.from(
    "%PDF-1.7\nSynthetic transport fixture; real PAdES checked in server tests.\n%%EOF",
  );
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  const writes: string[] = [];
  let submission: unknown;
  const origin = new URL(page.url()).origin;
  const headers = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
  };
  await page.route("**/api/vidaas/status", (route) =>
    route.fulfill({ headers, json: { available: false, windows: true, bound: false } }),
  );
  await page.route("**/api/vidaas/certificates", (route) =>
    route.fulfill({
      headers,
      json: {
        certificates: [
          { fingerprint, subject: "Certificado sintético", expiresAt: "2030-01-01T00:00:00.000Z" },
        ],
      },
    }),
  );
  await page.route("**/api/vidaas/smoke-local", async (route) => {
    submission = route.request().postDataJSON();
    await route.fulfill({ headers, json: { pdfBase64: pdf.toString("base64"), sha256 } });
  });
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      ["POST", "PATCH", "PUT", "DELETE"].includes(request.method()) &&
      /^\/api\/(patients|patient-documents|consultations|encounters|prescriptions|certificates|exam-requests|users)(\/|$)/u.test(
        path,
      )
    )
      writes.push(path);
  });
  await openMainNavigation(page, "Configurações");
  const group = page.getByRole("group", { name: "Testar assinatura (documento fictício)" });
  const action = group.getByRole("button", { name: "Autorizar teste e baixar PDF" });
  await expect(group).toBeVisible();
  await expect(action).toBeDisabled();
  const cpf = group.getByLabel("CPF do titular");
  await cpf.fill("12345678909");
  await cpf.focus();
  await expect(cpf).toBeFocused();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  await group.getByRole("combobox", { name: "Certificado", exact: true }).selectOption(fingerprint);
  expect(await group.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const downloadEvent = page.waitForEvent("download");
  await action.click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe("pluma-teste-assinatura.pdf");
  expect(await readFile(await download.path())).toEqual(pdf);
  await expect(group.getByText(/PDF de teste assinado e verificado localmente/u)).toBeVisible();
  await expect(group.getByText(/validar\.iti\.gov\.br/u)).toBeVisible();
  expect(submission).toEqual({
    cpf: "12345678909",
    method: { provider: "windows", reviewed: true, fingerprint },
  });
  expect(writes).toEqual([]);
});
