import { validateDocumentReuseOrigin } from "@pluma/projections/integrity";
import { examRequestOutputSchema } from "@pluma/contracts/exam-request";
import {
  initialTrackingForm,
  makeTrackingCommand,
  trackingReturnSelection,
  trackingActions,
} from "../../../packages/client-runtime/src/exam-tracking-editor";
import { ClinicalContext } from "../../../packages/server-runtime/src/native-clinical/context";
import { readLocalAuthStateReadonly } from "../../../packages/server-runtime/src/auth/local-auth";
import { examOrderListSchema } from "@pluma/contracts/clinical/exam-order-tracking";
import { VersionedEncounterLabResult } from "@pluma/contracts/realtime/encounter-api";
import { chartExportSchema } from "@pluma/contracts/chart-export";
import { clinicalRevisionListOutputSchema } from "@pluma/contracts/revision";
import { afterEach, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { publishSnapshot } from "@pluma/vault-store";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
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
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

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
  const placeholder = await prepare(api, {
    ...attested,
    content: { ...examContent, requestedExams: ["{{selecionar exame}}"] },
  });
  expect(placeholder.status).toBe("blocked");
  expect(placeholder.issues.some((i) => i.code === "document.unresolved_variable")).toBe(true);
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

test("exam order occurrences stay distinct; complete human review closes only the selected item and correction reopens it", async () => {
  const api = await fixture(),
    patient = await api.patient(),
    other = await api.patient("52998224725");
  const scope = "/api/patients/" + patient.id,
    path = scope + "/exam-tracking";
  const input = outsideExam(patient.id);
  if (input.content.kind !== "examRequest") throw new Error("Expected exam order");
  const make = async () =>
    approval(
      await prepare(api, {
        ...input,
        content: { ...examContent, requestedExams: ["SYNTHETIC PANEL", "SYNTHETIC PANEL"] },
      }),
    );
  const first = await make(),
    issued = await commit(api, first);
  await commit(api, first);
  await commit(api, await make());
  const list = async () =>
    Schema.decodeUnknownSync(examOrderListSchema)(await okJson(await api.send(path), 200));
  const rows = await list();
  expect(rows.items).toHaveLength(4);
  expect(new Set(rows.items.map((i) => i.id)).size).toBe(4);
  const item = rows.items.find((i) => i.orderId === issued.entity.id && i.occurrence === 0)!;
  expect(item.trackingStatus).toBe("awaiting_result");
  expect(item.issuedSourceHead).toBe(issued.sourceHead);
  const itemPath = path + "/items/" + item.id,
    pending = "/api/pending-items/" + item.id;
  expect((await api.send(pending, "PATCH", { status: "done" })).status).toBe(409);
  expect((await api.send(pending, "DELETE", { reason: "Tentativa sintética" })).status).toBe(409);
  const identify = async () => (await list()).items.find((i) => i.id === item.id)!;
  const update = async (fields: Record<string, unknown>, status: number) => {
    const cmd = {
      expectedSourceHead: (await identify()).sourceHead,
      requestId: crypto.randomUUID(),
      ...fields,
    };
    const response = await api.send(itemPath, "POST", cmd);
    await okJson(response, status);
    return cmd;
  };
  await update({ kind: "superseded", reason: "Sem versão posterior" }, 409);
  await update({ kind: "assign", assigneeUserId: "usuario-inexistente", dueAt: null }, 409);
  const deadline = "2027-02-12T13:45:00-03:00";
  await update(
    { kind: "assign", assigneeUserId: (await identify()).createdByUserId, dueAt: deadline },
    200,
  );
  expect((await identify()).dueAt).toBe(deadline);
  const result = Schema.decodeUnknownSync(VersionedEncounterLabResult)(
    await okJson(
      await api.send(scope + "/labs", "POST", {
        requestId: crypto.randomUUID(),
        analyte: "creatinine",
        value: 1.5,
        unit: "mg/dL",
        measuredAt: "2026-11-05T10:00:00Z",
      }),
      201,
    ),
  );
  const current = (await list()).candidates.find((c) => c.id === result.id)!;
  const evidence = [{ id: current.id, kind: current.kind, sourceHead: current.sourceHead }];
  const receive = {
    kind: "receive",
    receipt: "partial",
    evidence,
    reason: "Resultado parcial do painel sintético",
  };
  expect(
    (
      await api.send("/api/patients/" + other.id + "/exam-tracking/items/" + item.id, "POST", {
        requestId: crypto.randomUUID(),
        expectedSourceHead: item.sourceHead,
        ...receive,
      })
    ).status,
  ).toBe(404);
  const replay = await update(receive, 200);
  await okJson(await api.send(itemPath, "POST", replay), 200);
  expect(
    (await api.send(itemPath, "POST", { ...replay, reason: "Intento diferente" })).status,
  ).toBe(409);
  const review = {
    kind: "review",
    evidence,
    receipt: "partial",
    note: "Revisão parcial sintética.",
    completed: true,
    returnConsultationId: null,
  };
  await update(review, 409);
  await update({ ...review, completed: false }, 200);
  expect((await identify()).open).toBe(true);
  await update({ ...receive, receipt: "complete" }, 200);
  expect((await identify()).review).toBeNull();
  await update(
    {
      ...review,
      receipt: "complete",
      note: "Revisado; não é necessário um retorno para este resultado.",
    },
    200,
  );
  expect((await identify()).open).toBe(false);
  const pendingIds = async () =>
    Schema.decodeUnknownSync(
      Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String })) }),
    )(
      await okJson(
        await api.send("/api/pending-items?scope=all&status=open&patientId=" + patient.id),
        200,
      ),
    ).items.map((x) => x.id);
  expect(await pendingIds()).not.toContain(item.id);
  expect(await pendingIds()).toHaveLength(3);
  await okJson(
    await api.send(scope + "/labs/" + result.id, "PATCH", {
      expectedRevision: result.revision,
      expectedSourceHead: current.sourceHead,
      requestId: crypto.randomUUID(),
      value: 1.6,
      reason: "Correção sintética do laudo",
    }),
    200,
  );
  expect((await identify()).trackingStatus).toBe("needs_review");
  expect(await pendingIds()).toContain(item.id);
  await update({ ...review, receipt: "complete" }, 409);
  expect(
    (await list()).items.filter((i) => i.id !== item.id).every((i) => i.evidence.length === 0),
  ).toBe(true);
  const attach = async (patientId: string, documentType: string, title: string) => {
    const bytes = Buffer.from("RELATORIO FICTICIO");
    const reply = await okJson(
      await api.send("/api/patient-documents", "POST", {
        requestId: crypto.randomUUID(),
        patientId,
        documentType,
        title,
        fileName: "resultado.txt",
        mimeType: "text/plain",
        sizeBytes: bytes.length,
        contentBase64: bytes.toString("base64"),
      }),
      201,
    );
    return Schema.decodeUnknownSync(
      Schema.Struct({ patientDocument: Schema.Struct({ id: Schema.String }) }),
    )(reply).patientDocument.id;
  };
  const fileId = await attach(patient.id, "exam_result", "Imagem sintética"),
    foreignId = await attach(other.id, "exam_result", "Laudo externo sintético"),
    irrelevant = await attach(patient.id, "other", "Arquivo administrativo sintético");
  const resultList = await list(),
    source = resultList.candidates.find((c) => c.id === fileId)!;
  expect(resultList.candidates.some((c) => c.id === irrelevant)).toBe(false);
  expect(resultList.candidates.some((c) => c.id === foreignId)).toBe(false);
  expect(source).not.toHaveProperty("contentBase64");
  const file = { kind: source.kind, id: fileId, sourceHead: source.sourceHead };
  await update({ ...receive, receipt: "complete", evidence: [{ ...file, id: foreignId }] }, 409);
  await update({ ...receive, receipt: "complete", evidence: [{ ...file, id: irrelevant }] }, 409);
  await update({ ...receive, receipt: "complete", evidence: [file] }, 200);
  const visit = Schema.decodeUnknownSync(consultationOutputSchema)(
    await okJson(
      await api.send("/api/consultations/start", "POST", {
        patientId: patient.id,
        appointmentId: null,
      }),
      201,
    ),
  ).consultation;
  await update(
    { ...review, receipt: "complete", evidence: [file], returnConsultationId: visit.id },
    200,
  );
  expect((await identify()).review?.returnConsultationId).toBe(visit.id);
  const linked = await identify(),
    form = { ...initialTrackingForm(linked), note: "Nota de retorno complementada pelo clínico" };
  const noteOnly = makeTrackingCommand(linked, form, "review_done", crypto.randomUUID());
  await okJson(await api.send(itemPath, "POST", noteOnly), 200);
  expect((await identify()).review?.returnConsultationId).toBe(visit.id);
  const missingVisit = { ...(await list()), visits: [] };
  expect(trackingReturnSelection(linked, missingVisit)).toEqual({
    recorded: "Atendimento indisponível · " + visit.id.slice(0, 8),
    options: [
      ["", "Retirar o vínculo com o retorno"],
      [visit.id, "Atendimento indisponível · " + visit.id.slice(0, 8)],
    ],
  });
  expect(
    trackingActions(linked, form, missingVisit).find(([kind]) => kind === "review_done")?.[2],
  ).toBe(false);
  const updated = await identify();
  const unlink = makeTrackingCommand(
    updated,
    { ...initialTrackingForm(updated), visit: "", note: "Retirar explicitamente o vínculo" },
    "review_done",
    crypto.randomUUID(),
  );
  await okJson(await api.send(itemPath, "POST", unlink), 200);
  expect((await identify()).review?.returnConsultationId).toBeNull();
  await update(
    { ...review, receipt: "complete", evidence: [file], returnConsultationId: visit.id },
    200,
  );
  const snapshot = await api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (s) =>
      s.withVault((v) => Effect.promise(() => publishSnapshot(v, api.directory, api.directory))),
    ),
  );
  const restored = await createNativeHttpFixture(undefined, {
    snapshot: snapshot.path,
    passphrase: nativeSyntheticPassphrase,
  });
  fixtures.push(restored);
  const rebuilt = Schema.decodeUnknownSync(examOrderListSchema)(
    await okJson(await restored.send(path), 200),
  );
  expect(rebuilt.items).toEqual((await list()).items);
  expect(rebuilt.candidates).toEqual((await list()).candidates);
  const exp = Schema.decodeUnknownSync(chartExportSchema)(
    await okJson(
      await restored.send("/api/exports/patients/" + patient.id + "/chart", "POST", {
        confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
        purpose: "Continuidade sintética.",
      }),
      200,
    ),
  );
  expect(exp.examOrderItems.find((i) => i.id === item.id)?.review?.returnConsultationId).toBe(
    visit.id,
  );
  expect(
    exp.clinicalRevisions.filter((r) => r.entityType === "examOrderItem" && r.entityId === item.id)
      .length,
  ).toBeGreaterThan(3);
}, 30000);
test("a reused order stays immutable and its exact reviewed origin is rechecked at confirmation", async () => {
  const api = await fixture(),
    first = await api.patient(),
    other = await api.patient("52998224725");
  const fresh = outsideExam(first.id);
  const original = await commit(api, approval(await prepare(api, fresh)));
  if (original.kind !== "examRequest") throw new Error("Unexpected kind");
  const reuseSource = {
    kind: "examRequest" as const,
    sourceId: original.entity.id,
    sourceHead: original.sourceHead,
  };
  const fromOriginal = { ...fresh, reuseSource };
  expect(
    (
      await api.send("/api/document-reviews/prepare", "POST", {
        ...outsideExam(other.id),
        reuseSource,
      })
    ).status,
  ).toBe(409);
  const review = await prepare(api, fromOriginal);
  expect(review.snapshot.reuseSource).toEqual(reuseSource);
  const copy = await commit(api, approval(review));
  expect(copy.entity.id).not.toBe(original.entity.id);
  expect(copy.entity.issue?.reuseSource).toEqual(reuseSource);
  const waiting = await prepare(api, fromOriginal);
  const amended = await prepare(api, {
    ...fresh,
    target: {
      operation: "amend",
      id: original.entity.id,
      expectedUpdatedAt: original.entity.updatedAt,
      expectedSourceHead: original.sourceHead,
    },
    content: { ...examContent, requestedExams: ["SYNTHETIC NEW ORDER"] },
  });
  const changed = await commit(api, {
    ...approval(amended),
    amendmentReason: "Revisão sintética do pedido.",
  });
  expect(changed.sourceHead).not.toBe(original.sourceHead);
  expect((await api.send("/api/document-reviews/confirm", "POST", approval(waiting))).status).toBe(
    409,
  );
  expect((await api.send("/api/document-reviews/prepare", "POST", fromOriginal)).status).toBe(409);
  // Restore the actual copy after the original has been amended; validate the older source
  // head, not today's head. Negative controls exercise the reference checker in memory,
  // without constructing modified vault files or injecting records.
  const target = { kind: "examRequest" as const, id: copy.entity.id, patientId: first.id };
  const snapshot = await api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (s) =>
      s.withVault((v) =>
        Effect.promise(async () => {
          expect(() => validateDocumentReuseOrigin(v, target, reuseSource)).not.toThrow();
          expect(() =>
            validateDocumentReuseOrigin(v, { ...target, patientId: other.id }, reuseSource),
          ).toThrow("Origem histórica");
          expect(() =>
            validateDocumentReuseOrigin(v, target, { ...reuseSource, sourceHead: copy.sourceHead }),
          ).toThrow("Origem histórica");
          expect(() =>
            validateDocumentReuseOrigin(v, target, { ...reuseSource, kind: "prescription" }),
          ).toThrow("Origem histórica");
          expect(() =>
            validateDocumentReuseOrigin(v, { ...target, id: original.entity.id }, reuseSource),
          ).toThrow("Origem histórica");
          return publishSnapshot(v, api.directory, api.directory);
        }),
      ),
    ),
  );
  const restored = await createNativeHttpFixture(undefined, {
    snapshot: snapshot.path,
    passphrase: nativeSyntheticPassphrase,
  });
  fixtures.push(restored);
  const restoredCopy = Schema.decodeUnknownSync(examRequestOutputSchema)(
    await okJson(await restored.send("/api/exam-requests/" + copy.entity.id), 200),
  );
  expect(restoredCopy.examRequest.issue?.reuseSource).toEqual(reuseSource);
  expect(restoredCopy.examRequest.sourceHead).toBe(copy.sourceHead);
}, 30_000);

test("retry of a confirmed legacy tracking activation survives a later amendment without duplicating work", async () => {
  const api = await fixture(),
    patient = await api.patient(),
    id = crypto.randomUUID(),
    now = new Date().toISOString();
  const old = await api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (s) =>
      s.withVault((v) =>
        Effect.sync(() =>
          v.transaction(() => {
            const a = readLocalAuthStateReadonly(v).state.users.find(
              (u) => u.email === api.admin.email,
            )!;
            const ctx = new ClinicalContext(v, { id: a.id, name: a.name, role: a.role });
            ctx.save(
              "examRequest",
              id,
              {
                id,
                patientId: patient.id,
                consultationId: null,
                createdAt: now,
                updatedAt: now,
                createdByUserId: a.id,
                outsideEncounterReason: examContent.outsideEncounterReason,
                requestedExams: ["A"],
                notes: "",
                clinicalIndication: "Controle",
                signatureDigital: "Histórico sintético",
              },
              null,
              { reason: "Registro de versão legada sintética" },
            );
            return ctx.require("examRequest", id);
          }),
        ),
      ),
    ),
  );
  const path = "/api/patients/" + patient.id + "/exam-tracking/orders/" + id;
  const cmd = { requestId: crypto.randomUUID(), expectedSourceHead: old.revision.head };
  expect((await api.send(path, "POST", cmd, "")).status).toBe(401);
  await okJson(await api.send(path, "POST", cmd), 200);
  const amend = await prepare(api, {
    ...outsideExam(patient.id),
    target: {
      operation: "amend",
      id,
      expectedUpdatedAt: now,
      expectedSourceHead: old.revision.head,
    },
    content: { ...examContent, requestedExams: ["A corrigido"] },
  });
  const updated = await commit(api, {
    ...approval(amend),
    amendmentReason: "Correção posterior sintética do pedido",
  });
  expect(updated.sourceHead).not.toBe(old.revision.head);
  const before = (await api.clinicalFacts()).filter(
    (f) => f.content.type === "ExamOrderItemStarted.v1",
  ).length;
  const originalReplay = await api.send(path, "POST", cmd);
  expect(originalReplay.status).toBe(200);
  expect((await api.send(path, "POST", { ...cmd, requestId: crypto.randomUUID() })).status).toBe(
    409,
  );
  expect(
    (await api.send(path, "POST", { ...cmd, expectedSourceHead: updated.sourceHead })).status,
  ).toBe(409);
  expect(
    (await api.clinicalFacts()).filter((f) => f.content.type === "ExamOrderItemStarted.v1").length,
  ).toBe(before);
});
