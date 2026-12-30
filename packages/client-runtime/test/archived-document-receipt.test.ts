import { expect, test } from "bun:test";
import type { PatientDocument } from "@pluma/contracts/patient-document";
import { createDocumentOperations, activeSignedDocument } from "../src/operations/documents";
import { createRpcClient } from "../src/rpc";

test("upload requests a receipt, including from hubs that still return the full archive", async () => {
  const id = crypto.randomUUID();
  const input = {
    requestId: crypto.randomUUID(),
    patientId: crypto.randomUUID(),
    title: "Synthetic",
    documentType: "report" as const,
    fileName: "test.txt",
    mimeType: "text/plain",
    sizeBytes: 1,
    contentBase64: "YQ==",
    notes: "",
    resultText: "",
  };
  const api = createRpcClient("https://hub.example.invalid", {
    fetch: async (url, init) => {
      expect(typeof url === "string" ? url : url instanceof URL ? url.href : url.url).toBe(
        "https://hub.example.invalid/api/patient-documents?response=receipt",
      );
      expect(init?.method).toBe("POST");
      expect(init?.body).toBe(JSON.stringify(input));
      return Response.json({ patientDocument: { ...input, id } });
    },
  });
  expect(await createDocumentOperations(api).uploadPatientDocument(input)).toEqual({
    patientDocument: { id, sizeBytes: 1 },
  });
});

test("current original selection requires the exact source head and reviewed issuance provenance", () => {
  const now = "2026-01-01T00:00:00.000Z";
  const signature = {
    provider: "a1",
    policyOid: "2.16.76.1.7.1.11.1.3",
    sourceOrigin: "clinical_record",
    sourceKind: "prescription",
    sourceId: "source",
    sourceHead: "A".repeat(43),
    sourceUpdatedAt: now,
    patientHead: "B".repeat(43),
    issueReviewDigest: "C".repeat(43),
    sha256: "a".repeat(64),
    contentSha256: "b".repeat(64),
    certificateSha256: "c".repeat(64),
    evidenceDocumentId: "evidence",
    signerUserId: "doctor",
    verifiedAt: now,
  } as const;
  const current: PatientDocument = {
    id: "archive",
    patientId: "patient",
    consultationId: null,
    documentType: "pdf",
    signedPdf: signature,
    title: "Synthetic",
    fileName: "synthetic.pdf",
    mimeType: "application/pdf",
    sizeBytes: 10,
    contentBase64: "",
    resultText: "",
    notes: "",
    createdByUserId: "doctor",
    createdAt: now,
    updatedAt: now,
  };
  const stale = {
    ...current,
    id: "stale",
    signedPdf: { ...signature, sourceHead: "D".repeat(43) },
  };
  const external = {
    ...current,
    id: "external",
    signedPdf: { ...signature, sourceOrigin: "external_reviewed" as const },
  };
  const { issueReviewDigest: _, ...oldSignature } = signature;
  const legacy = { ...current, id: "legacy", signedPdf: oldSignature };
  expect(
    activeSignedDocument(
      [stale, external, legacy, current],
      "patient",
      "prescription",
      "source",
      signature.sourceHead,
    ),
  ).toBe(current);
  expect(
    activeSignedDocument([stale], "patient", "prescription", "source", signature.sourceHead),
  ).toBeUndefined();
  expect(
    activeSignedDocument([current], "patient", "prescription", "source", undefined),
  ).toBeUndefined();
  expect(
    activeSignedDocument(
      [external, legacy],
      "patient",
      "prescription",
      "source",
      signature.sourceHead,
    ),
  ).toBeUndefined();
  expect(
    activeSignedDocument(
      [current],
      "other-patient",
      "prescription",
      "source",
      signature.sourceHead,
    ),
  ).toBeUndefined();
});
