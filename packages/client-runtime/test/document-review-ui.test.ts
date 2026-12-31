import { Schema } from "effect";
import {
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
  type PreparedDocumentSnapshot,
} from "@pluma/contracts/clinical/document-review";
import { expect, test } from "bun:test";
import {
  assertPreparedRxReview,
  assertPreparedLayout,
  reviewLayoutRequest,
  canonicalReviewSections,
  exactRxConfirmCommand,
  assertConfirmedRxReview,
  initialReviewOptions,
  reviewIdentityCheck,
  reviewOptionsError,
} from "../src/document-review-ui";

const subject = { name: "Paciente sintético", cpf: "52998224725", sourceHead: "a".repeat(43) };
test("internal record never fabricates formal identity and a changed demographic head invalidates attestation", () => {
  const initial = initialReviewOptions();
  expect(reviewIdentityCheck(initial, subject)).toBeUndefined();
  const paper = { ...initial, mode: "paper" as const };
  expect(reviewOptionsError(paper, subject)).toContain("Confira");
  const checked = { ...paper, checkedDemographicsHead: subject.sourceHead };
  expect(reviewIdentityCheck(checked, subject)).toMatchObject({
    patient: {
      expectedDemographicsHead: subject.sourceHead,
      photoIdentityChecked: true,
      cpfChecked: true,
    },
    requester: { kind: "self" },
  });
  expect(reviewOptionsError(checked, { ...subject, sourceHead: "b".repeat(43) })).toContain(
    "Confira",
  );
  expect(reviewOptionsError(checked, { ...subject, cpf: null })).not.toBeNull();
});
test("representative and companion must be individually attested and distinct from patient", () => {
  const initial = {
    ...initialReviewOptions(),
    mode: "paper" as const,
    checkedDemographicsHead: subject.sourceHead,
    requesterKind: "legal_representative" as const,
    requesterName: "Representante sintético",
    requesterCpf: "12345678909",
    requesterChecked: true,
    companionName: "Acompanhante sintético",
    companionCpf: "11144477735",
    companionChecked: true,
  };
  const check = reviewIdentityCheck(initial, subject, true);
  expect(check?.requester).toMatchObject({
    kind: "legal_representative",
    person: { cpf: "12345678909" },
  });
  expect(check?.subjectCompanion?.person.cpf).toBe("11144477735");
  expect(
    reviewOptionsError({ ...initial, requesterCpf: subject.cpf }, subject, true),
  ).not.toBeNull();
  expect(reviewOptionsError({ ...initial, companionChecked: false }, subject, true)).not.toBeNull();
  expect(reviewOptionsError({ ...initial, requesterChecked: false }, subject, true)).not.toBeNull();
});

const patientId = "6c1a1000-0000-4000-8000-000000000001";
const reviewId = "6c1a1000-0000-4000-8000-000000000002";
const preparedAt = "2026-01-01T12:00:00.000Z";
const sourceHead = "c".repeat(43);
const editorScope = { kind: "outside", patientId, consultationId: null } as const;
const target = { operation: "create" } as const;
const mode = "clinical_record";
const identity = {
  kind: "internal_only",
  issuer: {
    userId: "clinician",
    name: "Profissional sintético",
    profileRevision: "profile-1",
    registrationVerification: "self_declared",
    signingIdentityDigest: null,
    professionalProfile: null,
  },
  subject: {
    kind: "patient",
    patientId,
    patientDemographicsHead: subject.sourceHead,
    person: { name: subject.name, cpf: subject.cpf },
  },
  missing: ["Registro profissional"],
} as const;
const purpose = { kind: "prescription" } as const;
const medication = {
  medicationName: "Medicamento sintético",
  dosage: "500 mg",
  route: "VO",
  frequency: "Se dor",
  duration: "3 dias",
  quantity: "9 comprimidos",
  instructions: "Instrução 1\nInstrução 2",
};
const content = {
  kind: "prescription" as const,
  purpose,
  medications: [medication],
  outsideEncounterReason: "Motivo sintético",
  notes: "Nota 1\nNota 2",
};
const snapshot = {
  schemaVersion: 1,
  kind: "prescription",
  operation: "create",
  target,
  editorScope,
  mode,
  identity,
  content,
  purpose,
  preparedAt,
  documentDate: "2026-01-01",
  provenance: { kind: "manual" },
  model: { title: "Receita", mode, documentDate: "2026-01-01", identity, sections: [] },
  regimeAssessment: {
    kind: "needs_review",
    policyVersion: "synthetic-v1",
    items: [
      {
        status: "unresolved",
        lineIndex: 0,
        medicationName: medication.medicationName,
        reason: "unknown",
      },
    ],
  },
  prescriptionSafety: {
    resolvedLines: [],
    alerts: [],
    evidenceRevision: sourceHead,
    deliveryEvidenceRevision: sourceHead,
    coverage: {
      catalogVersion: "synthetic-v1",
      ruleVersion: "synthetic-v1",
      status: "unknown",
      unknownLineIndexes: [0],
      limitedRuleSet: true,
    },
    clinicalEvidence: {
      ageMonths: null,
      pregnancy: "unknown",
      lactation: "unknown",
      unstableCreatinine: "unknown",
      kidneyReplacementTherapy: "unknown",
      renal: { status: "missing", value: null, observation: null, followUp: "unknown" },
      weight: { status: "missing", valueKg: null, observation: null },
    },
  },
} satisfies PreparedDocumentSnapshot;
const review = Schema.decodeUnknownSync(documentReviewResultSchema)({
  status: "reviewable",
  reviewId,
  expiresAt: "2026-01-01T13:00:00.000Z",
  snapshot,
  issues: [],
});

test("prepared Rx binds the reviewed patient, layout, scope and proposal", () => {
  const expected = { subject, identityCheck: undefined, editorScope, target, mode } as const;
  assertPreparedRxReview(review, expected);
  const layout = {
    letterheadId: "6c1a1000-0000-4000-8000-000000000101",
    sourceHead: "a".repeat(43),
    name: "Modelo decorativo",
    clinicName: "Clínica sintética",
    hasLogo: false,
    marginMm: 15,
  };
  const options = initialReviewOptions();
  expect(reviewLayoutRequest(options)).toEqual({});
  expect(() => reviewLayoutRequest({ ...options, layout })).toThrow("modalidade formal");
  expect(reviewLayoutRequest({ ...options, mode: "paper", layout })).toEqual({
    letterheadId: layout.letterheadId,
    expectedLetterheadSourceHead: layout.sourceHead,
  });
  expect(() => assertPreparedLayout(review, layout)).toThrow("timbrado");
  const reviewedWithLayout = {
    ...review,
    snapshot: { ...review.snapshot, layout },
  };
  expect(() => assertPreparedLayout(reviewedWithLayout, layout)).not.toThrow();
  expect(() => assertPreparedLayout(reviewedWithLayout, null)).toThrow("timbrado");
  expect(() =>
    assertPreparedLayout(reviewedWithLayout, { ...layout, sourceHead: "b".repeat(43) }),
  ).toThrow("timbrado");
  expect(() =>
    assertPreparedLayout(reviewedWithLayout, { ...layout, clinicName: "Outra" }),
  ).toThrow("timbrado");
  expect(canonicalReviewSections(reviewedWithLayout)[0]?.lines).toContain(
    "Revisão do timbrado: " + layout.sourceHead,
  );
  expect(() =>
    assertPreparedRxReview(review, {
      ...expected,
      subject: { ...subject, sourceHead: "b".repeat(43) },
    }),
  ).toThrow("identidade");
  expect(() =>
    assertPreparedRxReview(review, {
      ...expected,
      editorScope: { ...editorScope, patientId: "foreign" },
    }),
  ).toThrow("identidade");
  expect(() => assertPreparedRxReview(review, { ...expected, mode: "paper" })).toThrow("receita");
  expect(() =>
    assertPreparedRxReview(review, {
      ...expected,
      proposal: { proposalId: "other", protocolId: "other", medications: [] },
    }),
  ).toThrow("receita");
  const modified = {
    ...review,
    snapshot: {
      ...review.snapshot,
      model: { ...review.snapshot.model, documentDate: "2026-01-02" },
    },
  };
  expect(() => assertPreparedRxReview(modified, expected)).toThrow("identidade");
});

test("Rx confirmation requires the reviewed warnings and retries the same decision", () => {
  const syntheticWarning = {
    ...review,
    issues: [
      ...review.issues,
      { code: "synthetic", severity: "warning" as const, message: "Atenção sintética" },
    ],
  };
  const id = crypto.randomUUID();
  expect(() => exactRxConfirmCommand(null, syntheticWarning, id, false, "Justificativa")).toThrow(
    "alertas",
  );
  const first = exactRxConfirmCommand(null, syntheticWarning, id, true, "Justificativa A");
  expect(exactRxConfirmCommand(first, syntheticWarning, id, true, "Justificativa A")).toBe(first);
  expect(() => exactRxConfirmCommand(first, syntheticWarning, id, true, "Justificativa B")).toThrow(
    "já foi enviada",
  );
  expect(first).toEqual({
    kind: "prescription",
    approved: true,
    reviewId,
    requestId: id,
    warningOverride: {
      acknowledged: true,
      reviewedWarnings: ["Atenção sintética"],
      reason: "Justificativa A",
    },
  });
  expect(() =>
    exactRxConfirmCommand(
      null,
      {
        ...syntheticWarning,
        issues: [{ code: "blocked", severity: "blocking", message: "Bloqueio sintético" }],
      },
      id,
      true,
      "Justificativa A",
    ),
  ).toThrow("bloqueada");
});

test("a confirmation receipt must match the approved Rx before releasing the edit", () => {
  const receipt = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)({
    kind: "prescription",
    sourceHead,
    entity: {
      id: "6c1a1000-0000-4000-8000-000000000003",
      patientId,
      consultationId: null,
      sourceHead,
      medications: content.medications,
      notes: content.notes,
      outsideEncounterReason: content.outsideEncounterReason,
      signatureDigital: "",
      interactionWarnings: [],
      warningAcknowledgementReason: null,
      warningAcknowledgedAt: null,
      createdByUserId: identity.issuer.userId,
      createdAt: preparedAt,
      updatedAt: preparedAt,
      issue: {
        schemaVersion: 1,
        kind: snapshot.kind,
        operation: snapshot.operation,
        mode,
        identity,
        purpose,
        provenance: snapshot.provenance,
        preparedAt,
        documentDate: snapshot.documentDate,
        issuedAt: preparedAt,
        reviewId,
        reviewDigest: sourceHead,
        contentDigest: sourceHead,
        reviewedByUserId: identity.issuer.userId,
        issues: [],
        prescriptionSafety: snapshot.prescriptionSafety,
        regimeAssessment: snapshot.regimeAssessment,
        renderModelVersion: 1,
      },
    },
  });
  assertConfirmedRxReview(receipt, review);
  expect(receipt.entity.notes).toBe("Nota 1\nNota 2");
  for (const changes of [
    { notes: "Outro texto" },
    { patientId: "6c1a1000-0000-4000-8000-000000000004" },
    { issue: undefined },
  ]) {
    const { issue, ...entity } = { ...receipt.entity, ...changes };
    expect(() =>
      assertConfirmedRxReview(
        { ...receipt, entity: { ...entity, ...(issue && { issue }) } },
        review,
      ),
    ).toThrow("diverge");
  }
});
