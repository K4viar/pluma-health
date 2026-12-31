import { documentLayoutListSchema } from "@pluma/contracts/clinical/document-review";
import { expect } from "bun:test";
import { Schema } from "effect";
import { createHash, createPrivateKey, sign, X509Certificate } from "node:crypto";
import { encounterDocumentSchema } from "@pluma/contracts/clinical/encounter-documents";
import { clinicalSigningPrepared, clinicalSigningPreview } from "@pluma/contracts/patient-document";
import {
  attestSyntheticPatient,
  configureSyntheticProfessional,
  confirmSyntheticDocument,
  prepareSyntheticDocument,
  readActiveSyntheticEditorScope,
  requireReviewableDocument,
} from "../../../quality/fixtures/document-review";
import fixture from "./fixtures/synthetic-pades.json";
import { createNativeHttpFixture } from "./native-http-helpers";

export function syntheticSigningMaterial() {
  const certificate = Buffer.from(fixture.leaf, "base64");
  return {
    certificate,
    cert: new X509Certificate(certificate),
    fingerprint: createHash("sha256").update(certificate).digest("hex"),
    key: createPrivateKey({
      key: Buffer.from(fixture.testPrivateKey, "base64"),
      format: "der",
      type: "pkcs8",
    }),
    trust: {
      roots: [Buffer.from(fixture.root, "base64")],
      intermediates: [],
      crls: [Buffer.from(fixture.fresh, "base64")],
    },
  };
}

export async function createSyntheticWindowsSigningFixture(onSign?: () => void) {
  const { certificate, cert, fingerprint, key, trust } = syntheticSigningMaterial();
  const api = await createNativeHttpFixture(undefined, undefined, {
    configuration: () => null,
    crm: "CRM-SP 12345",
    localSigningAdapter: {
      available: () => true,
      list: async () => [
        { fingerprint, subject: "Synthetic", expiresAt: cert.validTo, certificate },
      ],
      sign: async (_id, attributes) => {
        onSign?.();
        return sign("sha256", attributes, key);
      },
      trust: async () => trust,
    },
  });
  return { ...api, fingerprint, trust };
}

type Send = (path: string, method?: string, body?: unknown, cookie?: string) => Promise<Response>;

export async function configureSigningProfessional(send: Send) {
  await configureSyntheticProfessional(send, {
    crmNumber: "12345",
    crmUf: "SP",
    rqe: { kind: "none_declared" },
    phone: "555-0100",
    email: null,
    address: "Synthetic professional address",
  });
}

export async function reviewSigningDraft(
  send: Send,
  patientId: string,
  consultationId: string,
  draftInput: unknown,
  operation: "certify" | "amend",
  text: string,
  letterheadId?: string,
) {
  const draft = Schema.decodeUnknownSync(encounterDocumentSchema)(draftInput);
  if (!draft.sourceHead) throw new Error("Synthetic draft needs exact projected source head");
  const layout = letterheadId
    ? Schema.decodeUnknownSync(documentLayoutListSchema)(
        await (await send("/api/letterheads?view=review", "GET")).json(),
      ).letterheads.find((item) => item.letterheadId === letterheadId)
    : undefined;
  if (letterheadId && !layout) throw new Error("Synthetic decorative layout unavailable");
  const review = requireReviewableDocument(
    await prepareSyntheticDocument(send, {
      target: {
        operation,
        id: draft.id,
        expectedUpdatedAt: draft.updatedAt,
        expectedSourceHead: draft.sourceHead,
      },
      editorScope: await readActiveSyntheticEditorScope(send, patientId, consultationId),
      mode: "electronic_candidate",
      identityCheck: await attestSyntheticPatient(send, patientId),
      ...(layout
        ? { letterheadId: layout.letterheadId, expectedLetterheadSourceHead: layout.sourceHead }
        : {}),
      content: {
        kind: "encounterDocument",
        documentKind: "guidance",
        purpose: {
          kind: "guidance",
          instructions: text,
          returnAdvice: "Retorno sintético.",
          minimumNecessaryConfirmed: true,
        },
        title: draft.title,
        templateId: draft.templateId,
        contentJson: draft.contentJson,
      },
    }),
  );
  const result = await confirmSyntheticDocument(send, review, {
    requestId: crypto.randomUUID(),
    amendmentReason:
      operation === "amend" ? "Correção clínica sintética" : "Revisão clínica sintética",
  });
  if (result.kind !== "encounterDocument") throw new Error("Unexpected synthetic document kind");
  return { ...result.entity, sourceHead: result.sourceHead };
}
export async function prepareSigningAttempt(send: Send, response: Response, open = true) {
  expect(response.status, await response.clone().text()).toBe(201);
  const prepared = Schema.decodeUnknownSync(clinicalSigningPrepared)(await response.json());
  const path = "/api/vidaas/attempts/" + prepared.attemptId;
  if (open) {
    const preview = await send(path + "/preview-json");
    expect(preview.status).toBe(200);
    const body = Schema.decodeUnknownSync(clinicalSigningPreview)(await preview.json());
    const bytes = Buffer.from(body.pdfBase64, "base64");
    expect(body.sizeBytes).toBe(bytes.length);
    expect(body.previewSha256).toBe(prepared.previewSha256);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(prepared.previewSha256);
  }
  return {
    path,
    sourceHead: prepared.sourceHead,
    reviewed: { reviewed: true as const, previewSha256: prepared.previewSha256 },
  };
}
