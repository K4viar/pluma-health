import { expect, test } from "bun:test";
import { Schema } from "effect";
import {
  absentDiagnosisDisclosure,
  certificatePurposeDraftSchema,
  certificatePurposeSchema,
  renewDiagnosisDisclosure,
  documentContentSchema,
  emptyCertificatePurpose,
  emptyExamRequestPurpose,
  emptyRichDocumentPurpose,
  type DocumentContent,
  type CertificatePurpose,
  type RichDocumentPurpose,
} from "@pluma/contracts/clinical/document-purpose";
import {
  documentPurposeSections,
  normalizeDocumentPurpose,
  validateDocumentPurpose,
} from "../src/document-purpose";

const patient = {
  subjectKind: "patient",
  requesterRole: "self",
  documentDate: "2026-12-24",
} as const;
const strictDecode = Schema.decodeUnknownSync(documentContentSchema, { onExcessProperty: "error" });
const exam = {
  kind: "examRequest",
  purpose: { ...emptyExamRequestPurpose, minimumNecessaryConfirmed: true },
  requestedExams: ["Hemograma"],
  clinicalIndication: "Indicação avaliada",
  notes: "Nota pertinente",
  outsideEncounterReason: null,
} as const;
function cert(purpose: CertificatePurpose): DocumentContent {
  return {
    kind: "medicalCertificate",
    purpose,
    certificateType: purpose.kind === "internal_legacy" ? "other" : purpose.kind,
    body: "TEXTO NÃO CONFERIDO",
    startDate: null,
    durationDays: null,
    outsideEncounterReason: null,
  };
}
function rich(purpose: RichDocumentPurpose): DocumentContent {
  return {
    kind: "encounterDocument",
    purpose,
    title: "ASO NÃO É LAUDO PERICIAL",
    documentKind:
      purpose.kind === "referral"
        ? "referral"
        : purpose.kind === "guidance"
          ? "guidance"
          : purpose.kind === "internal_record"
            ? "custom"
            : "report",
    templateId: null,
    contentJson: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "TEXTO NÃO CONFERIDO" }] }],
    },
  };
}
const codes = (
  input: DocumentContent,
  mode: "clinical_record" | "paper" | "electronic_candidate" = "paper",
  context = patient,
) => validateDocumentPurpose(normalizeDocumentPurpose(input), mode, context).map((i) => i.code);

test("strict schema rejects diagnostic fields when disclosure is absent and invalid dates", () => {
  expect(() =>
    strictDecode({
      ...exam,
      purpose: {
        ...exam.purpose,
        diagnosisDisclosure: { kind: "absent", diagnosisText: "Dado indevido" },
      },
    }),
  ).toThrow();
  expect(() =>
    strictDecode(
      cert({ kind: "attendance", attendanceDate: "2025-02-29", startTime: null, endTime: null }),
    ),
  ).toThrow();
  expect(() =>
    strictDecode(
      cert({
        kind: "medical_leave",
        startDate: "2026-12-24",
        durationDays: 1.5,
        diagnosisDisclosure: absentDiagnosisDisclosure,
      }),
    ),
  ).toThrow();
  expect(
    strictDecode(
      cert({
        kind: "attendance",
        attendanceDate: "2024-02-29",
        startTime: "10:00",
        endTime: "11:00",
      }),
    ),
  ).toBeDefined();
});

test("exam list and indication require actual non-whitespace content", () => {
  expect(
    codes(strictDecode({ ...exam, requestedExams: ["  ", "Hemograma"], clinicalIndication: "  " })),
  ).toEqual(["purpose.required", "purpose.required"]);
  const canonical = normalizeDocumentPurpose(
    strictDecode({
      ...exam,
      requestedExams: [" Hemograma  ", " ECG "],
      clinicalIndication: " Indicação ",
      notes: " Nota ",
    }),
  );
  expect(canonical.kind).toBe("examRequest");
  if (canonical.kind !== "examRequest") throw Error("wrong kind");
  expect(canonical.requestedExams).toEqual(["Hemograma", "ECG"]);
  expect(canonical.clinicalIndication).toBe("Indicação");
  expect(codes(canonical)).toEqual([]);
  expect(documentPurposeSections(canonical).flatMap((i) => i.lines)).toEqual([
    "Hemograma",
    "ECG",
    "Indicação",
    "Nota",
  ]);
  expect(codes(strictDecode({ ...exam, purpose: emptyExamRequestPurpose }))).toContain(
    "disclosure.minimize_required",
  );
});

test("attendance uses only typed dated/timed presence, never stale body or leave values", () => {
  const candidate = cert({
    kind: "attendance",
    attendanceDate: "2026-12-24",
    startTime: "10:00",
    endTime: "11:00",
  });
  const canonical = normalizeDocumentPurpose(candidate);
  expect(canonical.kind).toBe("medicalCertificate");
  if (canonical.kind !== "medicalCertificate") throw Error("wrong kind");
  expect(canonical.body).toContain("24/12/2026");
  expect(canonical.body).toContain("10:00 às 11:00");
  expect(canonical.body).not.toContain("TEXTO NÃO CONFERIDO");
  expect(canonical.durationDays).toBeNull();
  expect(codes(canonical)).toEqual([]);
  expect(
    codes(
      cert({ kind: "attendance", attendanceDate: "2026-12-25", startTime: "10:00", endTime: null }),
    ),
  ).toEqual(["purpose.future_fact_date", "purpose.invalid_attendance_time"]);
});

test("leave disclosure must be documented and tied to the reviewed requester", () => {
  const missing = cert(emptyCertificatePurpose("medical_leave"));
  expect(codes(missing)).toEqual(["purpose.required", "purpose.duration_required"]);
  const noConsent = cert({
    kind: "medical_leave",
    startDate: "2026-12-25",
    durationDays: 2,
    diagnosisDisclosure: {
      kind: "requested",
      requester: "legal_representative",
      writtenConsentRecorded: false,
      diagnosisText: "Diagnóstico informado",
      code: "Z00.0",
    },
  });
  expect(codes(noConsent)).toEqual([
    "disclosure.consent_not_recorded",
    "disclosure.requester_mismatch",
  ]);
  const candidate = cert({
    kind: "medical_leave",
    startDate: "2026-12-25",
    durationDays: 2,
    diagnosisDisclosure: {
      kind: "requested",
      requester: "patient",
      writtenConsentRecorded: true,
      diagnosisText: "Diagnóstico informado",
      code: "Z00.0",
    },
  });
  expect(codes(candidate)).toEqual([]);
  const emitted = normalizeDocumentPurpose(candidate);
  if (emitted.kind !== "medicalCertificate") throw Error("wrong kind");
  expect(emitted.body).toContain("2 dia(s)");
  expect(emitted.body).toContain("solicitação expressa e concordância registrada do paciente");
  expect(emitted.startDate).toBe("2026-12-25");
  expect(emitted.durationDays).toBe(2);
});

test("just cause is retained inside approval purpose, not delivered as sensitive justification", () => {
  const candidate = normalizeDocumentPurpose(
    cert({
      kind: "medical_leave",
      startDate: "2026-12-24",
      durationDays: 1,
      diagnosisDisclosure: {
        kind: "just_cause",
        basis: "Justificativa interna concreta",
        diagnosisText: "Diagnóstico",
        code: null,
      },
    }),
  );
  expect(codes(candidate)).toEqual([]);
  expect(JSON.stringify(documentPurposeSections(candidate))).not.toContain(
    "Justificativa interna concreta",
  );
  expect(JSON.stringify(candidate.purpose)).toContain("Justificativa interna concreta");
});

test("companion distinct subject; certificate types cannot be reinterpreted", () => {
  const candidate = cert({ kind: "accompaniment", attendanceDate: "2026-12-24", durationDays: 1 });
  expect(codes(candidate)).toContain("purpose.companion_identity_required");
  const companion = {
    subjectKind: "companion",
    requesterRole: "self",
    documentDate: "2026-12-24",
  } as const;
  expect(validateDocumentPurpose(normalizeDocumentPurpose(candidate), "paper", companion)).toEqual(
    [],
  );
  expect(
    JSON.stringify(documentPurposeSections(normalizeDocumentPurpose(candidate))),
  ).not.toContain("TEXTO NÃO CONFERIDO");
  expect(codes(strictDecode({ ...candidate, certificateType: "attendance" }))).toContain(
    "purpose.certificate_type_mismatch",
  );
  expect(
    validateDocumentPurpose(normalizeDocumentPurpose(strictDecode(exam)), "paper", companion).map(
      (i) => i.code,
    ),
  ).toContain("purpose.subject_mismatch");
});

test("health and reports require their explicit limits and decline unsupported output", () => {
  const candidate = cert({
    kind: "health_statement",
    evaluationDate: "2026-12-23",
    finality: "Atividade não ocupacional",
    assessment: "Conclusão avaliada",
    ordinaryHealthStatementConfirmed: false,
    minimumNecessaryConfirmed: true,
    diagnosisDisclosure: absentDiagnosisDisclosure,
  });
  expect(codes(candidate)).toContain("purpose.ordinary_health_only");
  expect(codes(cert({ kind: "internal_legacy" }))).toContain("purpose.legacy_internal_only");
  expect(codes(rich({ kind: "internal_record" }))).toContain("purpose.generic_internal_only");
  expect(codes(rich({ kind: "internal_record" }), "clinical_record")).toEqual([]);
});

test("typed rich documents derive their title, content, and complete sections only from confirmed fields", () => {
  const referral = rich({
    kind: "referral",
    destination: " Ambulatório ",
    reason: "Pergunta clínica",
    summary: "Resumo",
    priority: "routine",
    diagnosisDisclosure: absentDiagnosisDisclosure,
    minimumNecessaryConfirmed: true,
  });
  const normalized = normalizeDocumentPurpose(referral);
  if (normalized.kind !== "encounterDocument") throw Error("wrong kind");
  expect(normalized.title).toBe("Encaminhamento médico");
  expect(JSON.stringify(normalized.contentJson)).not.toContain("TEXTO NÃO CONFERIDO");
  expect(codes(normalized)).toEqual([]);
  expect(normalizeDocumentPurpose(normalized)).toEqual(normalized);
  expect(documentPurposeSections(normalized).flatMap((i) => i.lines)).toEqual([
    "Ambulatório",
    "Pergunta clínica",
    "Resumo",
    "Rotina",
  ]);
  expect(codes(rich(emptyRichDocumentPurpose("guidance")))).toContain("purpose.required");
  const report = rich({
    kind: "circumstantial_report",
    addressee: "Pessoa",
    finality: "Finalidade",
    followUpStart: "2026-12-01",
    course: "Evolução",
    therapy: "Terapia",
    prognosis: "Prognóstico",
    notExpertAssessmentConfirmed: false,
    diagnosisDisclosure: {
      kind: "legal_duty",
      basis: "Lei declarada",
      diagnosisText: "Diagnóstico",
      code: null,
    },
    minimumNecessaryConfirmed: true,
  });
  expect(codes(report)).toContain("purpose.report_not_expert_assessment");
  expect(codes(report)).toContain("disclosure.report_requires_request");
  expect(codes(rich(emptyRichDocumentPurpose("specialized_report")))).toContain(
    "disclosure.specialized_report_diagnosis_required",
  );
});

test("partial mobile date remains draft-only and changing diagnosis resets authorization", () => {
  const partial = {
    kind: "attendance",
    attendanceDate: "2026-1",
    startTime: "1",
    endTime: null,
  } as const;
  expect(Schema.decodeUnknownSync(certificatePurposeDraftSchema)(partial)).toEqual(partial);
  expect(() => Schema.decodeUnknownSync(certificatePurposeSchema)(partial)).toThrow();
  const prior = {
    kind: "requested",
    requester: "patient",
    writtenConsentRecorded: true,
    diagnosisText: "Diagnóstico anterior",
    code: null,
  } as const;
  expect(renewDiagnosisDisclosure({ ...prior, diagnosisText: "Diagnóstico alterado" })).toEqual({
    ...prior,
    diagnosisText: "Diagnóstico alterado",
    writtenConsentRecorded: false,
  });
  expect(
    renewDiagnosisDisclosure({
      kind: "legal_duty",
      diagnosisText: "Diagnóstico",
      code: null,
      basis: "Fundamento anterior",
    }),
  ).toEqual({ kind: "legal_duty", diagnosisText: "Diagnóstico", code: null, basis: "" });
});
