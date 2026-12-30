import { createHash } from "node:crypto";
import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { expect, test } from "./native-fixture";
import { setupFirstAdmin, signInAsAdmin } from "./helpers";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

// Exercise actual Web Share preparation and scope changes with synthetic transport bytes.
// Full authenticated ICP-Brasil and pair archival are verified separately by native-vidaas.test.ts.
test("original sharing never reuses prepared files for a new archive digest and verifies both detached files", async ({
  native,
  page,
}) => {
  test.setTimeout(90_000);
  await setupFirstAdmin(page, { origin: native.webUrl });
  await signInAsAdmin(page, native.webUrl);
  const created = await page.request.post(native.apiUrl + "/api/patients", {
    headers: { Origin: native.webUrl },
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente sintético para original",
        documentId: "52998224725",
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
  await page.goto(native.webUrl + "/patients/" + patient.id + "?tab=exames");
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
