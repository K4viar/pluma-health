import { expect, test } from "./native-fixture";
import { setupFirstAdmin, signInAsAdmin } from "./helpers";
import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";

const carePath = (url: URL) => url.pathname.endsWith("/care-plan");

test("clinician confirms a longitudinal goal and linked intervention in the patient chart", async ({
  native,
  page,
}, testInfo) => {
  test.setTimeout(110_000);
  await setupFirstAdmin(page, { origin: native.webUrl });
  await signInAsAdmin(page, native.webUrl);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  const res = await page.request.post(native.apiUrl + "/api/patients", {
    headers: { Origin: native.webUrl },
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente fictício plano longitudinal",
        documentId: "52998224725",
        dateOfBirth: "1985-02-02",
        sexGender: "not_disclosed",
      },
    },
  });
  expect(res.status()).toBe(201);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await res.json());
  await page.goto(native.webUrl + "/patients/" + patient.id + "?tab=cadastro");
  const req = () =>
    page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/care-plan"),
    );
  await page.getByRole("button", { name: "Adicionar meta", exact: true }).click();
  await page.getByLabel("Título", { exact: true }).fill("Meta sintética");
  await page.getByLabel("Finalidade", { exact: true }).fill("Acompanhar resultado");
  await page.getByLabel("Motivo da alteração", { exact: true }).fill("Confirmado no atendimento");
  const save = page.getByRole("button", { name: "Confirmar alteração", exact: true });
  await save.focus();
  await expect(save).toBeFocused();
  const refreshPending = Promise.withResolvers<void>(),
    releaseRefresh = Promise.withResolvers<void>();
  await page.route(carePath, async (route) => {
    if (route.request().method() === "GET") {
      refreshPending.resolve();
      await releaseRefresh.promise;
    }
    await route.continue();
  });
  try {
    const [first] = await Promise.all([req(), save.press("Enter")]);
    expect(first.status()).toBe(200);
    await refreshPending.promise;
    await expect(
      page.getByRole("button", { name: "Adicionar intervenção", exact: true }),
    ).toBeDisabled();
  } finally {
    releaseRefresh.resolve();
  }
  await page.getByRole("button", { name: "Adicionar intervenção", exact: true }).click();
  await page.getByLabel("Título", { exact: true }).fill("Rever evolução");
  await page
    .getByLabel("Meta vinculada", { exact: true })
    .selectOption({ label: "Meta sintética" });
  await page.getByLabel("Motivo da alteração", { exact: true }).fill("Planejamento manual");
  const [second] = await Promise.all([req(), save.click()]);
  expect(second.status()).toBe(200);
  await page.reload();
  await expect(page.getByText(/Rever evolução · Planejada/u)).toBeVisible();
  await expect(page.getByText(/Meta sintética · Ativa/u)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page
    .getByRole("heading", { name: "Plano longitudinal", exact: true })
    .scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("plano-longitudinal-mobile-dark.png") });
});
