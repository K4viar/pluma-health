import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import {
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
} from "@pluma/contracts/clinical/document-review";
import { configureSyntheticProfessional } from "../fixtures/document-review";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { apiBaseUrl, createPatientAndOpen, signInAsAdmin } from "./helpers";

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
