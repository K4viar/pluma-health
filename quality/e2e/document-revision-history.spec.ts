import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { encounterDocumentSchema } from "@pluma/contracts/clinical/encounter-documents";
import { apiBaseUrl, signInAsAdmin, expectNoSeriousAccessibilityViolations } from "./helpers";

const documentResponse = Schema.Struct({ document: encounterDocumentSchema });
function syntheticCpf() {
  const digits = Array.from(crypto.getRandomValues(new Uint8Array(9)), (n) => n % 10);
  digits[1] = (digits[0]! + 1) % 10;
  for (let length = 9; length <= 10; length++) {
    const remainder =
      (digits
        .slice(0, length)
        .reduce((sum, digit, index) => sum + digit * (length + 1 - index), 0) *
        10) %
      11;
    digits.push(remainder === 10 ? 0 : remainder);
  }
  return digits.join("");
}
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
  await expectNoSeriousAccessibilityViolations(page);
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
