import { chartExportSchema } from "@pluma/contracts/chart-export";
import { clinicalRevisionListOutputSchema } from "@pluma/contracts/revision";
import { afterEach, expect, test } from "bun:test";
import { Schema } from "effect";
import type {
  PrepareDocumentReview,
  ConfirmDocumentReview,
} from "@pluma/contracts/clinical/document-review";
import {
  documentIdentityStateSchema,
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
} from "@pluma/contracts/clinical/document-review";
import {
  consultationOutputSchema,
  clinicalFormDraftOutputSchema,
} from "@pluma/contracts/consultation";
import { createNativeHttpFixture } from "./native-http-helpers";

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
afterEach(async () => {
  const results = await Promise.allSettled(fixtures.splice(0).map((f) => f.close()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
});
async function fixture() {
  const item = await createNativeHttpFixture();
  fixtures.push(item);
  return item;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const examContent = {
  kind: "examRequest",
  purpose: {
    kind: "exam_request",
    diagnosisDisclosure: { kind: "absent" },
    minimumNecessaryConfirmed: true,
  },
  requestedExams: ["SYNTHETIC EXAM"],
  clinicalIndication: "SYNTHETIC INDICATION",
  notes: "SYNTHETIC NOTES",
  outsideEncounterReason: "Motivo sintético fora do atendimento.",
} as const;
function outsideExam(
  patientId: string,
  mode: PrepareDocumentReview["mode"] = "clinical_record",
): PrepareDocumentReview {
  return {
    target: { operation: "create" },
    editorScope: { kind: "outside", patientId, consultationId: null },
    mode,
    content: { ...examContent, requestedExams: [...examContent.requestedExams] },
  };
}
async function okJson(response: Response, status: number) {
  const body = await response.json();
  expect({ status: response.status, body }).toEqual({ status, body });
  return body;
}
async function prepare(api: Fixture, input: PrepareDocumentReview, cookie?: string) {
  return Schema.decodeUnknownSync(documentReviewResultSchema)(
    await okJson(await api.send("/api/document-reviews/prepare", "POST", input, cookie), 200),
  );
}
function approval(review: Awaited<ReturnType<typeof prepare>>): ConfirmDocumentReview {
  if (review.status !== "reviewable")
    throw new Error("Review blocked: " + JSON.stringify(review.issues));
  const warnings = [
    ...new Set(review.issues.filter((i) => i.severity === "warning").map((i) => i.message)),
  ];
  return {
    kind: review.snapshot.kind,
    reviewId: review.reviewId,
    requestId: crypto.randomUUID(),
    approved: true,
    ...(warnings.length && {
      warningOverride: {
        acknowledged: true,
        reviewedWarnings: warnings,
        reason: "SYNTHETIC CLINICIAN REVIEW",
      },
    }),
  };
}
async function commit(api: Fixture, input: ConfirmDocumentReview, cookie?: string) {
  return Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
    await okJson(await api.send("/api/document-reviews/confirm", "POST", input, cookie), 201),
  );
}
const professional = {
  crmNumber: "123456",
  crmUf: "SP",
  rqe: { kind: "none_declared" },
  phone: "SYNTHETIC PHONE",
  email: null,
  address: "SYNTHETIC PROFESSIONAL ADDRESS",
} as const;

test("exact hub review, originating session, immutable retry, historical patient/scope and draft CAS", async () => {
  const api = await fixture();
  const patient = await api.patient();
  const foreign = await api.patient("52998224725");
  const input = outsideExam(patient.id);
  expect(
    (await api.send("/api/exam-requests", "POST", { patientId: patient.id, ...examContent }))
      .status,
  ).toBe(409);
  expect(
    (
      await api.send("/api/document-reviews/prepare", "POST", {
        ...input,
        issuer: { name: "spoofed" },
      })
    ).status,
  ).toBe(400);
  const reviewed = await prepare(api, input);
  expect(reviewed.snapshot.identity.kind).toBe("internal_only");
  expect(reviewed.snapshot.content).toEqual(input.content);
  expect(reviewed.snapshot.model.sections.flatMap((s) => s.lines).join("\n")).toContain(
    "SYNTHETIC NOTES",
  );
  const command = approval(reviewed);
  const second = await api.send("/api/auth/sign-in/password", "POST", {
    email: api.admin.email,
    password: api.admin.password,
  });
  const peer = second.headers
    .getSetCookie()
    .map((s) => s.split(";")[0])
    .join("; ");
  expect(second.ok).toBe(true);
  expect(peer).not.toBe(api.cookie);
  expect((await api.send("/api/document-reviews/confirm", "POST", command, peer)).status).toBe(409);
  expect(
    (
      await api.send("/api/document-reviews/confirm", "POST", {
        ...command,
        content: { notes: "substituted" },
      })
    ).status,
  ).toBe(400);
  const original = await commit(api, command);
  expect(original.kind).toBe("examRequest");
  if (original.kind !== "examRequest") throw new Error("Unexpected kind");
  expect(original.entity.notes).toBe("SYNTHETIC NOTES");
  expect(original.entity.sourceHead).toBe(original.sourceHead);
  expect(original.entity.issue?.identity.kind).toBe("internal_only");
  expect(original.entity.signatureDigital).not.toContain("Assinado eletronicamente");
  expect(await commit(api, command, peer)).toEqual(original);
  expect(
    (
      await api.send("/api/document-reviews/confirm", "POST", {
        ...command,
        requestId: crypto.randomUUID(),
      })
    ).status,
  ).toBe(409);

  expect(
    (
      await api.send("/api/document-reviews/confirm", "POST", {
        ...command,
        kind: "medicalCertificate",
      })
    ).status,
  ).toBe(409);
  const target = {
    operation: "amend",
    id: original.entity.id,
    expectedUpdatedAt: original.entity.updatedAt,
    expectedSourceHead: original.sourceHead,
  } as const;
  expect(
    (
      await api.send("/api/document-reviews/prepare", "POST", {
        ...outsideExam(foreign.id),
        target,
      })
    ).status,
  ).toBe(409);
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await okJson(
      await api.send("/api/consultations/start", "POST", { patientId: patient.id }),
      201,
    ),
  );
  const draftPath = "/api/consultations/" + consultation.id + "/form-drafts/examRequest";
  const draftOf = async (
    payload: Record<string, string>,
    expectedRevision: string | null,
    cookie?: string,
  ) =>
    Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(
      await okJson(await api.send(draftPath, "PATCH", { payload, expectedRevision }, cookie), 200),
    ).draft!;
  const noDraftInput: PrepareDocumentReview = {
    ...input,
    target,
    editorScope: {
      kind: "active",
      patientId: patient.id,
      consultationId: consultation.id,
      expectedEncounterUpdatedAt: consultation.updatedAt,
      expectedDraftRevision: null,
    },
  };
  const noDraftReview = approval(await prepare(api, noDraftInput));
  const transient = await draftOf({ notes: "temporary" }, null);
  expect(
    (await api.send(draftPath, "DELETE", { expectedRevision: transient.revision }, peer)).status,
  ).toBe(200);
  expect(
    (
      await api.send("/api/document-reviews/confirm", "POST", {
        ...noDraftReview,
        amendmentReason: "SYNTHETIC CORRECTION",
      })
    ).status,
  ).toBe(409);
  const draft = await draftOf({ notes: "private first" }, null);
  const amend: PrepareDocumentReview = {
    ...input,
    target,
    editorScope: {
      kind: "active",
      patientId: patient.id,
      consultationId: consultation.id,
      expectedEncounterUpdatedAt: consultation.updatedAt,
      expectedDraftRevision: draft.revision,
    },
    content: {
      ...examContent,
      requestedExams: [...examContent.requestedExams],
      notes: "revised historical exam",
    },
  };
  const stale = approval(await prepare(api, amend));
  const freshDraft = await draftOf({ notes: "private second" }, draft.revision, peer);
  expect(
    (
      await api.send("/api/document-reviews/confirm", "POST", {
        ...stale,
        amendmentReason: "SYNTHETIC CORRECTION",
      })
    ).status,
  ).toBe(409);
  expect(
    Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(
      await okJson(await api.send(draftPath), 200),
    ).draft?.revision,
  ).toBe(freshDraft.revision);
  if (amend.editorScope.kind !== "active") throw new Error("Expected active context");
  const freshReview = await prepare(api, {
    ...amend,
    editorScope: { ...amend.editorScope, expectedDraftRevision: freshDraft.revision },
  });
  const updated = await commit(api, {
    ...approval(freshReview),
    amendmentReason: "SYNTHETIC CORRECTION",
  });
  expect(updated.kind).toBe("examRequest");
  if (updated.kind !== "examRequest") throw new Error("Unexpected kind");
  expect(updated.entity.consultationId).toBeNull();
  expect(updated.entity.notes).toBe("revised historical exam");
  expect(updated.entity.issue?.previousSourceHead).toBe(original.sourceHead);
  expect(updated.entity.createdByUserId).toBe(original.entity.createdByUserId);
  expect(
    Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(
      await okJson(await api.send(draftPath), 200),
    ).draft,
  ).toBeNull();
  expect(await commit(api, command)).toEqual(original);
  expect(updated.sourceHead).not.toBe(original.sourceHead);
  const richPath = "/api/encounters/" + consultation.id + "/documents";
  const richCommand = {
    requestId: crypto.randomUUID(),
    title: "SYNTHETIC DRAFT",
    kind: "custom",
    templateId: null,
    contentJson: { type: "doc", content: [{ type: "paragraph" }] },
  };
  const created = await okJson(await api.send(richPath, "POST", richCommand), 201);
  expect(created.document.sourceHead).toHaveLength(43);
  const richHistory = Schema.decodeUnknownSync(clinicalRevisionListOutputSchema)(
    await okJson(
      await api.send("/api/revisions?entityType=encounterDocument&entityId=" + created.document.id),
      200,
    ),
  );
  expect(richHistory.revisions).toHaveLength(1);
  expect(richHistory.revisions[0]).toMatchObject({
    sourceHead: created.document.sourceHead,
    entityId: created.document.id,
    actorUserId: created.document.createdByUserId,
    nextSnapshot: { title: "SYNTHETIC DRAFT" },
  });

  const { consultation: filled } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await okJson(
      await api.send("/api/consultations/" + consultation.id, "PATCH", {
        expectedUpdatedAt: consultation.updatedAt,
        reasonForEncounter: "Motivo sintético",
        assessment: "Avaliação sintética",
        plan: "Plano sintético",
      }),
      200,
    ),
  );
  await okJson(
    await api.send("/api/consultations/" + consultation.id + "/complete", "POST", {
      expectedUpdatedAt: filled.updatedAt,
    }),
    200,
  );
  expect(await okJson(await api.send(richPath, "POST", richCommand), 201)).toEqual(created);
  const exported = Schema.decodeUnknownSync(chartExportSchema)(
    await okJson(
      await api.send("/api/exports/patients/" + patient.id + "/chart", "POST", {
        confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
        purpose: "Auditoria exclusivamente sintética.",
      }),
      200,
    ),
  );
  expect(
    exported.encounterDocuments.find((doc) => doc.id === created.document.id)?.sourceHead,
  ).toBe(created.document.sourceHead);
  expect(
    exported.clinicalRevisions.find(
      (revision) =>
        revision.entityType === "encounterDocument" && revision.entityId === created.document.id,
    )?.sourceHead,
  ).toBe(created.document.sourceHead);

  expect(
    (await api.send(richPath, "POST", { ...richCommand, requestId: crypto.randomUUID() })).status,
  ).toBe(409);
}, 30000);

test("formal identity is explicit, profile ABA invalidates a lease, approved issuer cannot be rewritten", async () => {
  const api = await fixture(),
    patient = await api.patient();
  const input = outsideExam(patient.id, "electronic_candidate");
  const blocked = await prepare(api, input);
  expect(blocked.status).toBe("blocked");
  expect(blocked.reviewId).toBeNull();
  expect(blocked.issues.some((i) => i.code === "identity.incomplete")).toBe(true);
  const firstProfile = await okJson(
    await api.send("/api/auth/profile", "PATCH", { professionalDocumentProfile: professional }),
    200,
  );
  expect(firstProfile.user.professionalDocumentProfile).toEqual(professional);
  expect(firstProfile.user.documentProfileRevision).toBeTruthy();
  expect((await prepare(api, input)).status).toBe("blocked");
  const attested: PrepareDocumentReview = {
    ...input,
    identityCheck: {
      patient: {
        expectedDemographicsHead: patient.revision.head,
        photoIdentityChecked: true,
        cpfChecked: true,
      },
      requester: { kind: "self" },
    },
  };
  const first = await prepare(api, attested);
  expect(first.status).toBe("reviewable");
  expect(first.snapshot.identity.kind).toBe("complete");
  const stale = approval(first);
  await okJson(
    await api.send("/api/auth/profile", "PATCH", {
      professionalDocumentProfile: { ...professional, address: "SYNTHETIC NEW ADDRESS" },
    }),
    200,
  );
  await okJson(
    await api.send("/api/auth/profile", "PATCH", { professionalDocumentProfile: professional }),
    200,
  );
  expect((await api.send("/api/document-reviews/confirm", "POST", stale)).status).toBe(409);
  const result = await commit(api, approval(await prepare(api, attested)));
  if (result.kind !== "examRequest") throw new Error("Unexpected kind");
  expect(result.entity.issue?.identity.kind).toBe("complete");
  expect(result.entity.issue?.identity.issuer.professionalProfile?.address).toBe(
    professional.address,
  );
  await okJson(
    await api.send("/api/auth/profile", "PATCH", {
      professionalDocumentProfile: { ...professional, address: "SYNTHETIC THIRD ADDRESS" },
    }),
    200,
  );
  const current = await okJson(await api.send("/api/exam-requests/" + result.entity.id), 200);
  expect(current.examRequest.issue).toEqual(result.entity.issue);
  expect(current.examRequest.sourceHead).toBe(result.sourceHead);
  const facts = await api.clinicalFacts();
  expect(facts.some((f) => f.contentHash === result.sourceHead)).toBe(true);
  // Incomplete identities remain representable without assigning invented CPF.
  const issuer = result.entity.issue!.identity.issuer;
  expect(
    Schema.is(documentIdentityStateSchema)({
      kind: "internal_only",
      issuer,
      subject: {
        kind: "patient",
        patientId: patient.id,
        patientDemographicsHead: patient.revision.head,
        person: { name: "SYNTHETIC", cpf: null },
      },
      missing: ["CPF"],
    }),
  ).toBe(true);
}, 30000);

test("a reviewed Rx is invalidated by new allergy facts and cannot override a blocking alert", async () => {
  const api = await fixture(),
    patient = await api.patient();
  const input: PrepareDocumentReview = {
    target: { operation: "create" },
    editorScope: { kind: "outside", patientId: patient.id, consultationId: null },
    mode: "clinical_record",
    content: {
      kind: "prescription",
      purpose: { kind: "prescription" },
      outsideEncounterReason: "Registro sintético avulso.",
      medications: [
        {
          medicationName: "Ibuprofeno",
          dosage: "dose sintética",
          route: "oral",
          frequency: "frequência sintética",
          duration: "período sintético",
          quantity: "quantidade sintética",
          instructions: "instrução sintética",
        },
      ],
      notes: "nota sintética",
    },
  };
  const reviewed = await prepare(api, input);
  const command = approval(reviewed);
  expect(reviewed.snapshot.model.sections.flatMap((section) => section.lines).join("\n")).toContain(
    "instrução sintética",
  );
  if (command.warningOverride)
    expect(
      (
        await api.send("/api/document-reviews/confirm", "POST", {
          ...command,
          warningOverride: null,
        })
      ).status,
    ).toBe(409);
  const allergy = await api.send("/api/patient-safety", "POST", {
    patientId: patient.id,
    category: "allergy",
    label: "Ibuprofeno",
    details: "SYNTHETIC ALLERGY",
  });
  expect(allergy.status).toBe(201);
  expect((await api.send("/api/document-reviews/confirm", "POST", command)).status).toBe(409);
  const blocked = await prepare(api, input);
  expect(blocked.status).toBe("blocked");
  expect(blocked.reviewId).toBeNull();
  expect(blocked.issues.some((issue) => issue.severity === "blocking")).toBe(true);
  expect(await okJson(await api.send("/api/prescriptions?patientId=" + patient.id), 200)).toEqual({
    prescriptions: [],
  });
}, 30000);
