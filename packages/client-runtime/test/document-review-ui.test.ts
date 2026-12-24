import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import {
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
} from "@pluma/contracts/clinical/document-review";
import { createNativeHttpFixture } from "../../../apps/server/bun-test/native-http-helpers";
import {
  assertPreparedRxReview,
  assertPreparedLayout,
  reviewLayoutRequest,
  canonicalReviewSections,
  exactRxConfirmCommand,
  assertConfirmedRxReview,
} from "../src/document-review-ui";
import { expect, test } from "bun:test";
import {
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

test("real hub canonical Rx is bound to its exact patient, review scope, source and confirmation command", async () => {
  const api = await createNativeHttpFixture();
  try {
    const created = await api.patient();
    const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(
      await (await api.send("/api/patients/" + created.id, "GET")).json(),
    );
    const actualSubject = {
      name: patient.fullName,
      cpf: patient.documentId,
      sourceHead: patient.revision.head,
    };
    const editorScope = { kind: "outside" as const, patientId: patient.id, consultationId: null };
    const target = { operation: "create" as const };
    const mode = "clinical_record" as const;
    const response = await api.send("/api/document-reviews/prepare", "POST", {
      target,
      editorScope,
      mode,
      content: {
        kind: "prescription",
        purpose: { kind: "prescription" },
        outsideEncounterReason: "Motivo sintético",
        medications: [
          {
            medicationName: "Paracetamol 500 mg",
            dosage: "500 mg",
            route: "VO",
            frequency: "Se dor",
            duration: "3 dias",
            quantity: "9 comprimidos",
            instructions: "Instrução 1\nInstrução 2",
          },
        ],
        notes: "Nota 1\nNota 2",
      },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const review = Schema.decodeUnknownSync(documentReviewResultSchema)(await response.json());
    if (review.status !== "reviewable")
      throw new Error(
        "Synthetic internal record unexpectedly blocked: " + JSON.stringify(review.issues),
      );
    const expected = {
      subject: actualSubject,
      identityCheck: undefined,
      editorScope,
      target,
      mode,
    };
    expect(() => assertPreparedRxReview(review, expected)).not.toThrow();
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
    expect(() => assertPreparedLayout(review, null)).not.toThrow();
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
        subject: { ...actualSubject, sourceHead: "b".repeat(43) },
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
        model: { ...review.snapshot.model, documentDate: "2026-01-01" },
      },
    };
    expect(() => assertPreparedRxReview(modified, expected)).toThrow("identidade");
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
    expect(first.warningOverride?.reviewedWarnings).toContain("Atenção sintética");
    expect(exactRxConfirmCommand(first, syntheticWarning, id, true, "Justificativa A")).toBe(first);
    expect(() =>
      exactRxConfirmCommand(first, syntheticWarning, id, true, "Justificativa B"),
    ).toThrow("já foi enviada");
    const command = exactRxConfirmCommand(
      null,
      review,
      crypto.randomUUID(),
      true,
      "Justificativa clínica exclusiva de teste",
    );
    const issuedResponse = await api.send("/api/document-reviews/confirm", "POST", command);
    expect(issuedResponse.status, await issuedResponse.clone().text()).toBe(201);
    const issued = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
      await issuedResponse.json(),
    );
    expect(() => assertConfirmedRxReview(issued, review)).not.toThrow();
    assertConfirmedRxReview(issued, review);
    expect(issued.entity.notes).toBe("Nota 1\nNota 2");
    expect(() =>
      assertConfirmedRxReview(
        { ...issued, entity: { ...issued.entity, notes: "Outro texto" } },
        review,
      ),
    ).toThrow("diverge");
    const replay = await api.send("/api/document-reviews/confirm", "POST", command);
    expect(replay.status).toBe(201);
    expect(await replay.json()).toEqual(
      await (await api.send("/api/document-reviews/confirm", "POST", command)).json(),
    );
  } finally {
    await api.close();
  }
}, 20_000);
