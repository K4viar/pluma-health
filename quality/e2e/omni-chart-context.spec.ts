import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { manualFollowup as scenario } from "../seed/fixtures/manual-followup";
import { apiBaseUrl, signInAsAdmin } from "./helpers";

test("Omni never submits outside-context vitals while its formerly empty encounter list is being revalidated", async ({
  page,
}) => {
  test.setTimeout(65_000);
  await signInAsAdmin(page);
  const headers = { Origin: new URL(page.url()).origin };
  const created = await page.request.post(apiBaseUrl + "/api/patients", {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        ...scenario.patient,
        fullName: "Paciente sintético contexto Omni",
        documentId: syntheticCpf(),
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
  await page.goto("/patients/" + patient.id + "?tab=resumo");
  await page.getByRole("heading", { name: patient.fullName }).waitFor();
  await page.keyboard.press("Control+k");
  const omni = page.getByRole("dialog", { name: "Omni local" });
  await omni.getByLabel("Comando").fill("pa 120/80 fc 85");
  const confirm = omni.getByRole("button", { name: "Confirmar criação" });
  await expect(confirm).toBeEnabled();

  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    (url) =>
      url.pathname === "/api/consultations" && url.searchParams.get("patientId") === patient.id,
    async (route) => {
      requested.resolve();
      await release.promise;
      return route.continue();
    },
  );
  try {
    const started = await page.request.post(apiBaseUrl + "/api/consultations/start", {
      headers,
      data: { patientId: patient.id, appointmentId: null },
    });
    expect(started.ok(), await started.text()).toBe(true);
    await requested.promise;
    await expect(omni).toBeVisible();
    const posted = page
      .waitForRequest(
        (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/vital-signs",
      )
      .then(() => "posted");
    const blocked = expect(omni.getByRole("alert"))
      .toContainText("O contexto do atendimento mudou")
      .then(() => "blocked");
    await confirm.click();
    expect(await Promise.race([posted, blocked])).toBe("blocked");
    const vitals = await page.request.get(
      apiBaseUrl + "/api/patients/" + patient.id + "/vital-signs",
    );
    expect(vitals.ok(), await vitals.text()).toBe(true);
    expect(await vitals.json()).toMatchObject({ vitalSigns: [] });
  } finally {
    release.resolve();
  }
});
