import { expect, test } from "bun:test";
import type { DocumentIssueSnapshot } from "@pluma/contracts/clinical/document-issue";
import type { PatientDocument } from "@pluma/contracts/patient-document";
import type { RegimeAssessment } from "@pluma/contracts/rx/regime";
import { createQueryKeys } from "../src/state/query-keys";
import { applyServerEvent } from "../src/state/server-events";
import {
  classifyHandoverResource,
  documentHandoverCandidate,
  handoverOriginal,
  hasSourceArchive,
  matchesPaperOutput,
  extendDocumentHandover,
  handoverStatusMessage,
  resolveDocumentHandover,
} from "../src/document-handover";
const readyQuery = {
  isError: false,
  isSuccess: true,
  isFetching: false,
  isPaused: false,
  isPlaceholderData: false,
};
test("handover distinguishes partial, failed, loading and actually confirmed resources", () => {
  const rx = classifyHandoverResource("receitas", readyQuery);
  const labs = classifyHandoverResource("exames", { ...readyQuery, isFetching: true });
  const records = classifyHandoverResource("atestados", { ...readyQuery, isError: true });
  expect(resolveDocumentHandover([labs])).toMatchObject({ kind: "loading" });
  expect(resolveDocumentHandover([records])).toMatchObject({ kind: "unavailable" });
  const partial = resolveDocumentHandover([rx, labs, records]);
  if (partial.kind === "ready") throw new Error("Partial lists cannot be ready.");
  expect(partial).toEqual({
    kind: "partial",
    confirmed: ["receitas"],
    pending: ["exames"],
    failed: ["atestados"],
  });
  expect(handoverStatusMessage(partial)).toContain("Não carregou: atestados");
  expect(handoverStatusMessage(partial)).toContain("Falta conferir: exames");
  expect(resolveDocumentHandover([rx])).toEqual({ kind: "ready", confirmed: ["receitas"] });
  expect(
    extendDocumentHandover(
      resolveDocumentHandover([rx]),
      classifyHandoverResource("arquivos", { ...readyQuery, isPaused: true }),
    ),
  ).toMatchObject({ kind: "partial", pending: ["arquivos"] });
  expect(classifyHandoverResource("cache", { ...readyQuery, isPlaceholderData: true }).state).toBe(
    "pending",
  );
});

const now = "2026-12-24T00:00:00.000Z";
const head = "a".repeat(43);
const reviewDigest = "b".repeat(43);
const identity = {
  kind: "complete",
  issuer: {
    userId: "doctor",
    name: "Dra. Sintética",
    profileRevision: "profile",
    registrationVerification: "self_declared",
    signingIdentityDigest: null,
    professionalProfile: {
      crmNumber: "123",
      crmUf: "SP",
      rqe: { kind: "none_declared" },
      phone: "000",
      email: null,
      address: "Endereço sintético",
    },
  },
  subject: {
    kind: "patient",
    patientId: "patient",
    patientDemographicsHead: head,
    person: { name: "Paciente sintético", cpf: "52998224725" },
  },
  requester: { kind: "self" },
  attestation: {
    reviewedByUserId: "doctor",
    reviewedAt: now,
    patientChecked: true,
    patientDemographicsHead: head,
  },
} as const satisfies DocumentIssueSnapshot["identity"];
function assessment(regime: "ordinary" | "NRB"): RegimeAssessment {
  return {
    kind: "single",
    regime,
    policyVersion: "test",
    items: [
      {
        lineIndex: 0,
        medicationName: "Teste",
        status: "verified",
        regime,
        presentationIdentity: "test",
        sourceVersion: "test",
        sourceRef: "test",
      },
    ],
  };
}
const issue = {
  kind: "prescription",
  mode: "paper",
  identity,
  reviewDigest,
  regimeAssessment: assessment("ordinary"),
} as const;
const item = { id: "source", patientId: "patient", sourceHead: head, issue };

test("patient handover refuses internal, unclassified, controlled and foreign candidates; paper requires exact matching hub output", () => {
  const paper = documentHandoverCandidate("prescription", "patient", item);
  expect(paper?.mode).toBe("paper");
  const { regimeAssessment: _regime, ...withoutRegime } = issue;
  const altered = [
    { ...item, issue: undefined },
    { ...item, sourceHead: undefined },
    { ...item, issue: { ...issue, mode: "clinical_record" as const } },
    { ...item, issue: { ...issue, regimeAssessment: assessment("NRB") } },
    { ...item, issue: withoutRegime },
    { ...item, patientId: "foreign" },
    {
      ...item,
      issue: {
        ...issue,
        identity: { ...identity, subject: { ...identity.subject, patientId: "foreign" } },
      },
    },
  ];
  for (const rejected of altered)
    expect(documentHandoverCandidate("prescription", "patient", rejected)).toBeUndefined();
  if (!paper) throw new Error("Paper candidate unavailable");
  const output = {
    status: "paper",
    kind: "prescription" as const,
    sourceId: item.id,
    patientId: item.patientId,
    sourceHead: head,
    issueReviewDigest: reviewDigest,
  };
  expect(matchesPaperOutput(paper, output)).toBe(true);
  for (const changed of [
    { ...output, status: "blocked" },
    { ...output, status: "electronic_candidate" },
    { ...output, patientId: "foreign" },
    { ...output, sourceId: "another" },
    { ...output, sourceHead: "different" },
    { ...output, issueReviewDigest: "different" },
  ])
    expect(matchesPaperOutput(paper, changed)).toBe(false);
});

test("handover never regenerates a signed source and only selects an original with exact issue digest and source", () => {
  const paper = documentHandoverCandidate("prescription", "patient", item);
  const electronic = documentHandoverCandidate("prescription", "patient", {
    ...item,
    issue: { ...issue, mode: "electronic_candidate" },
  });
  if (!paper || !electronic) throw new Error("Synthetic candidates unavailable");
  const signedPdf = {
    provider: "a1",
    policyOid: "2.16.76.1.7.1.11.1.3",
    sourceOrigin: "clinical_record",
    sourceKind: "prescription",
    sourceId: item.id,
    sourceHead: head,
    sourceUpdatedAt: now,
    patientHead: head,
    issueReviewDigest: reviewDigest,
    sha256: "a".repeat(64),
    contentSha256: "b".repeat(64),
    certificateSha256: "c".repeat(64),
    evidenceDocumentId: "evidence",
    signerUserId: "doctor",
    verifiedAt: now,
  } as const;
  const original: PatientDocument = {
    id: "archive",
    patientId: item.patientId,
    consultationId: null,
    documentType: "pdf",
    signedPdf,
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
  const foreign = { ...original, patientId: "other" };
  const older = { ...original, signedPdf: { ...signedPdf, sourceHead: "different" } };
  const unapproved = {
    ...original,
    signedPdf: { ...signedPdf, sourceOrigin: "external_reviewed" as const },
  };
  const wrongDigest = { ...original, signedPdf: { ...signedPdf, issueReviewDigest: "different" } };
  expect(handoverOriginal(electronic, [foreign, older, unapproved, wrongDigest])).toBeUndefined();
  expect(handoverOriginal(electronic, [foreign, older, unapproved, wrongDigest, original])).toBe(
    original,
  );
  expect(handoverOriginal(paper, [original])).toBeUndefined();
  expect(hasSourceArchive(paper, [wrongDigest])).toBe(true);
  expect(hasSourceArchive(paper, [original])).toBe(true);
  expect(hasSourceArchive(paper, [older, foreign])).toBe(false);
});

test("server events invalidate dashboard worklist, deliveries, and return requests without reload", () => {
  const keys = createQueryKeys(() => ({
    epoch: 7,
    endpoint: "https://hub.example.invalid",
    environmentId: "env-1",
    vaultId: "vault-1",
    identity: "user-1",
    blocked: false,
  }));
  const invalidated = (event: Parameters<typeof applyServerEvent>[0]) => {
    const seen: (readonly (string | number)[])[] = [];
    applyServerEvent(
      event,
      keys,
      {
        invalidate: (key) => seen.push(key),
        invalidateDraft: () => undefined,
        setSession: () => undefined,
        updateJob: () => undefined,
        clearPrivate: () => undefined,
      },
      () => undefined,
    );
    return seen;
  };
  const patientId = "11111111-1111-4111-8111-111111111111";
  const entityId = "22222222-2222-4222-8222-222222222222";

  const deliveryKeys = invalidated({
    type: "record.changed",
    entityType: "documentDelivery",
    entityId,
    patientId,
  });
  expect(deliveryKeys).toContainEqual(keys.dashboard);
  expect(deliveryKeys).toContainEqual(keys.documentDeliveries(patientId));

  const returnKeys = invalidated({
    type: "record.changed",
    entityType: "returnRequest",
    entityId,
    patientId,
  });
  expect(returnKeys).toContainEqual(keys.dashboard);
  expect(returnKeys).toContainEqual(keys.returnRequestsRoot);

  const apptKeys = invalidated({
    type: "record.changed",
    entityType: "appointment",
    entityId,
    patientId,
  });
  expect(apptKeys).toContainEqual(keys.returnRequestsRoot);
  expect(apptKeys).toContainEqual(keys.dashboard);
});
