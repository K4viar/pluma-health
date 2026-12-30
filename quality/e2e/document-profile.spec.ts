import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { sessionStatusSchema } from "@pluma/contracts/auth";
import {
  apiBaseUrl,
  openMainNavigation,
  signInAsAdmin,
  expectNoSeriousAccessibilityViolations,
} from "./helpers";

test("professional identity is explicitly entered and persisted through the actual profile settings", async ({
  page,
}) => {
  test.setTimeout(75_000);
  await signInAsAdmin(page);
  const readSession = async () =>
    Schema.decodeUnknownSync(sessionStatusSchema)(
      await (await page.request.get(apiBaseUrl + "/api/session")).json(),
    );
  const original = (await readSession()).user;
  if (!original) throw new Error("Synthetic profile unavailable");
  try {
    await openMainNavigation(page, "Configurações");
    await page.getByRole("button", { name: "Perfil", exact: true }).click();
    const check = page.getByRole("checkbox", {
      name: "Informar e confirmar meu perfil profissional",
    });
    await check.check();
    await expect(page.getByText(/Dados autodeclarados/u)).toBeVisible();
    await page.getByLabel("Número do CRM", { exact: true }).fill("123456");
    const uf = page.getByRole("combobox", { name: "UF do CRM", exact: true });
    await uf.selectOption({ label: "SP" });
    await expect(uf).toHaveValue("SP");
    const rqe = page.getByRole("combobox", { name: "RQE", exact: true });
    await rqe.selectOption({ label: "Não possuo RQE para informar" });
    await expect(rqe).toHaveValue("none_declared");
    await page.getByLabel("Telefone profissional", { exact: true }).fill("11999999999");
    await page
      .getByLabel("E-mail profissional", { exact: true })
      .fill("synthetic-profile@example.invalid");
    await page
      .getByLabel("Endereço profissional", { exact: true })
      .fill("Endereço sintético do consultório");
    await page.getByRole("button", { name: "Salvar perfil", exact: true }).click();
    await expect(page.getByText("Perfil atualizado.", { exact: true })).toBeVisible();
    const saved = (await readSession()).user;
    expect(saved?.professionalDocumentProfile).toEqual({
      crmNumber: "123456",
      crmUf: "SP",
      rqe: { kind: "none_declared" },
      phone: "11999999999",
      email: "synthetic-profile@example.invalid",
      address: "Endereço sintético do consultório",
    });
    expect(saved?.documentProfileRevision).not.toBe(original.documentProfileRevision);
    await page.reload();
    await expect(check).toBeChecked();
    await expect(page.getByLabel("Número do CRM", { exact: true })).toHaveValue("123456");
    await expect(uf).toHaveValue("SP");
    await expect(rqe).toHaveValue("none_declared");
    await expectNoSeriousAccessibilityViolations(page);
  } finally {
    const restored = await page.request.patch(apiBaseUrl + "/api/auth/profile", {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        crm: original.crm,
        professionalDocumentProfile: original.professionalDocumentProfile ?? null,
      },
    });
    expect(restored.ok()).toBe(true);
  }
});
