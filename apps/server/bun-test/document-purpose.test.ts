import { expect, test } from "bun:test";
import { Schema } from "effect";
import { documentTemplateSchema } from "@pluma/contracts/clinical/library";
import { encounterDocumentSchema } from "@pluma/contracts/clinical/encounter-documents";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import type { PrepareDocumentReview } from "@pluma/contracts/clinical/document-review";
import {
  attestSyntheticPatient,
  configureSyntheticProfessional,
  requireReviewableDocument,
  prepareSyntheticDocument,
  confirmSyntheticDocument,
  syntheticReviewWarnings,
  readActiveSyntheticEditorScope,
} from "../../../quality/fixtures/document-review";
import { createNativeHttpFixture } from "./native-http-helpers";

const templateList = Schema.Struct({ templates: Schema.Array(documentTemplateSchema) });
const readTemplate = Schema.decodeUnknownSync(Schema.Struct({ template: documentTemplateSchema }));
const readDocument = Schema.decodeUnknownSync(Schema.Struct({ document: encounterDocumentSchema }));
const blank = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "TEXTO NÃO APROVADO" }] }],
};
const referralPurpose = {
  kind: "referral",
  destination: "Ambulatório sintético",
  reason: "Pergunta clínica sintética",
  summary: "Resumo pertinente sintético",
  priority: "routine",
  diagnosisDisclosure: { kind: "absent" },
  minimumNecessaryConfirmed: true,
} as const;
const outside = (patientId: string) =>
  ({ kind: "outside", patientId, consultationId: null }) as const;
const reason = "Finalidade sintética fora do atendimento";

test("typed clinical templates cannot become default notes or be relabeled; generic and mismatched purposes cannot issue", async () => {
  const api = await createNativeHttpFixture();
  try {
    const patient = await api.patient();
    const templates = Schema.decodeUnknownSync(templateList)(
      await (await api.send("/api/library/templates")).json(),
    ).templates;
    const typed = templates.filter((item) => item.purposeTemplate);
    expect(typed).toHaveLength(9);
    expect(new Set(typed.map((item) => item.purposeTemplate?.kind)).size).toBe(9);
    const template = typed.find((item) => item.purposeTemplate?.kind === "referral");
    if (!template) throw new Error("Missing typed referral template");
    const templatePath = "/api/library/templates/" + template.id;
    expect((await api.send(templatePath, "PATCH", { isDefault: true })).status).toBe(400);
    expect((await api.send(templatePath, "PATCH", { contentJson: blank })).status).toBe(400);
    expect(
      (
        await api.send(templatePath, "PATCH", {
          purposeTemplate: { kind: "attendance", version: 1 },
        })
      ).status,
    ).toBe(400);
    const favorite = await api.send(templatePath, "PATCH", { isFavorite: true });
    expect(favorite.status).toBe(200);
    expect(readTemplate(await favorite.json()).template).toMatchObject({
      purposeTemplate: { kind: "referral", version: 1 },
      isFavorite: true,
      isDefault: false,
      contentJson: template.contentJson,
    });
    expect(
      (
        await api.send("/api/consultations/start", "POST", {
          patientId: patient.id,
          templateId: template.id,
        })
      ).status,
    ).toBe(400);
    const started = await api.send("/api/consultations/start", "POST", { patientId: patient.id });
    expect(started.status).toBe(201);
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await started.json(),
    );
    const path = "/api/encounters/" + consultation.id + "/documents";
    expect(
      (
        await api.send(path, "POST", {
          title: "Modelo incompatível",
          kind: "referral",
          templateId: template.id,
          purpose: { kind: "internal_record" },
          contentJson: blank,
        })
      ).status,
    ).toBe(400);
    const genericResponse = await api.send(path, "POST", {
      title: "Atestado de saúde — texto livre",
      kind: "custom",
      purpose: { kind: "internal_record" },
      contentJson: blank,
    });
    expect(genericResponse.status).toBe(201);
    const generic = readDocument(await genericResponse.json()).document;
    if (!generic.sourceHead) throw new Error("Missing generic source head");
    await configureSyntheticProfessional(api.send);
    const identityCheck = await attestSyntheticPatient(api.send, patient.id);
    const genericReview = await prepareSyntheticDocument(api.send, {
      target: {
        operation: "certify",
        id: generic.id,
        expectedUpdatedAt: generic.updatedAt,
        expectedSourceHead: generic.sourceHead,
      },
      editorScope: await readActiveSyntheticEditorScope(api.send, patient.id, consultation.id),
      mode: "electronic_candidate",
      content: {
        kind: "encounterDocument",
        purpose: { kind: "internal_record" },
        documentKind: generic.kind,
        title: generic.title,
        templateId: generic.templateId,
        contentJson: generic.contentJson,
      },
      identityCheck,
    });
    expect(genericReview.status).toBe("blocked");
    expect(genericReview.reviewId).toBeNull();
    expect(
      genericReview.issues.some((issue) => issue.code === "purpose.generic_internal_only"),
    ).toBe(true);
    const created = await api.send(path, "POST", {
      title: "Nome livre no rascunho",
      kind: "referral",
      templateId: template.id,
      purpose: referralPurpose,
      contentJson: blank,
    });
    expect(created.status).toBe(201);
    const doc = readDocument(await created.json()).document;
    if (!doc.sourceHead) throw new Error("Missing typed source head");
    expect(
      (
        await api.send(path + "/" + doc.id, "PATCH", {
          expectedUpdatedAt: doc.updatedAt,
          purpose: { kind: "internal_record" },
        })
      ).status,
    ).toBe(409);
    const reviewed = requireReviewableDocument(
      await prepareSyntheticDocument(api.send, {
        target: {
          operation: "certify",
          id: doc.id,
          expectedUpdatedAt: doc.updatedAt,
          expectedSourceHead: doc.sourceHead,
        },
        editorScope: await readActiveSyntheticEditorScope(api.send, patient.id, consultation.id),
        mode: "paper",
        content: {
          kind: "encounterDocument",
          purpose: referralPurpose,
          documentKind: "referral",
          title: "ASO DISFARÇADO",
          templateId: template.id,
          contentJson: blank,
        },
        identityCheck,
      }),
    );
    expect(reviewed.snapshot.content.kind).toBe("encounterDocument");
    expect(reviewed.snapshot.model.title).toBe("Encaminhamento médico");
    expect(JSON.stringify(reviewed.snapshot.model.sections)).toContain(
      "Pergunta clínica sintética",
    );
    expect(JSON.stringify(reviewed.snapshot.model)).not.toContain("TEXTO NÃO APROVADO");
    expect(JSON.stringify(reviewed.snapshot.model)).not.toContain("ASO DISFARÇADO");
    const warnings = syntheticReviewWarnings(reviewed);
    const result = await confirmSyntheticDocument(api.send, reviewed, {
      requestId: crypto.randomUUID(),
      amendmentReason: "Revisão sintética de encaminhamento",
      ...(warnings.length && {
        warningOverride: {
          acknowledged: true,
          reviewedWarnings: warnings,
          reason: "Revisão sintética",
        },
      }),
    });
    expect(result.kind).toBe("encounterDocument");
    if (result.kind !== "encounterDocument") throw Error("Unexpected kind");
    expect(result.entity.title).toBe("Encaminhamento médico");
    expect(result.entity.purpose).toEqual(referralPurpose);
    expect(result.entity.issue?.mode).toBe("paper");
    expect(result.entity.certification?.version).toBe(1);
    expect(result.entity.sourceHead).toBe(result.sourceHead);
    expect(result.entity.renderedHtml).toContain("Ambulatório sintético");
    expect(result.entity.renderedHtml).not.toContain("TEXTO NÃO APROVADO");
    expect(
      (
        await api.send(path + "/" + doc.id, "PATCH", {
          expectedUpdatedAt: result.entity.updatedAt,
          contentJson: blank,
        })
      ).status,
    ).toBe(409);
  } finally {
    await api.close();
  }
}, 15000);

test("positive companion issuance retains distinct confirmed identity; whitespace exams and hidden diagnosis fail at actual review boundary", async () => {
  const api = await createNativeHttpFixture();
  try {
    const patient = await api.patient();
    await configureSyntheticProfessional(api.send);
    const identityCheck = await attestSyntheticPatient(api.send, patient.id);
    const exam: PrepareDocumentReview = {
      target: { operation: "create" },
      editorScope: outside(patient.id),
      mode: "paper",
      content: {
        kind: "examRequest",
        purpose: {
          kind: "exam_request",
          diagnosisDisclosure: { kind: "absent" },
          minimumNecessaryConfirmed: true,
        },
        requestedExams: ["  "],
        clinicalIndication: "  ",
        notes: "",
        outsideEncounterReason: reason,
      },
      identityCheck,
    };
    const blocked = await prepareSyntheticDocument(api.send, exam);
    expect(blocked.status).toBe("blocked");
    expect(blocked.reviewId).toBeNull();
    expect(blocked.issues.filter((item) => item.code === "purpose.required")).toHaveLength(2);
    expect(
      (
        await api.send("/api/document-reviews/prepare", "POST", {
          ...exam,
          content: {
            ...exam.content,
            purpose: {
              kind: "exam_request",
              minimumNecessaryConfirmed: true,
              diagnosisDisclosure: { kind: "absent", diagnosisText: "SEGREDO NÃO AUTORIZADO" },
            },
          },
        })
      ).status,
    ).toBe(400);
    const base: PrepareDocumentReview = {
      target: { operation: "create" },
      editorScope: outside(patient.id),
      mode: "paper",
      content: {
        kind: "medicalCertificate",
        purpose: { kind: "accompaniment", attendanceDate: "2025-01-10", durationDays: 1 },
        certificateType: "accompaniment",
        body: "TEXTO CLÍNICO QUE NÃO PERTENCE AO ACOMPANHANTE",
        startDate: null,
        durationDays: null,
        outsideEncounterReason: reason,
      },
      identityCheck,
    };
    const without = await prepareSyntheticDocument(api.send, base);
    expect(without.status).toBe("blocked");
    expect(
      without.issues.some(
        (issue) =>
          issue.code === "purpose.companion_identity_required" ||
          issue.code === "identity.incomplete",
      ),
    ).toBe(true);
    const reviewed = requireReviewableDocument(
      await prepareSyntheticDocument(api.send, {
        ...base,
        identityCheck: {
          ...identityCheck,
          subjectCompanion: {
            person: { name: "Acompanhante exclusivamente sintético", cpf: "52998224725" },
            photoIdentityChecked: true,
            cpfChecked: true,
          },
        },
      }),
    );
    expect(reviewed.snapshot.identity.subject).toMatchObject({
      kind: "companion",
      person: { name: "Acompanhante exclusivamente sintético", cpf: "52998224725" },
    });
    expect(JSON.stringify(reviewed.snapshot.model)).not.toContain(patient.documentId);
    expect(JSON.stringify(reviewed.snapshot.model)).not.toContain(patient.fullName);
    expect(JSON.stringify(reviewed.snapshot.model)).not.toContain(
      "TEXTO CLÍNICO QUE NÃO PERTENCE AO ACOMPANHANTE",
    );
    const result = await confirmSyntheticDocument(api.send, reviewed, {
      requestId: crypto.randomUUID(),
    });
    expect(result.kind).toBe("medicalCertificate");
    if (result.kind !== "medicalCertificate") throw Error("Unexpected kind");
    expect(result.entity.patientId).toBe(patient.id);
    expect(result.entity.issue?.identity.subject.kind).toBe("companion");
    expect(result.entity.body).toContain("acompanhou atendimento médico");
    expect(result.entity.body).not.toContain(patient.fullName);
    expect(result.entity.body).not.toContain("TEXTO CLÍNICO");
    const list = await api.send("/api/certificates?patientId=" + patient.id);
    expect(list.status).toBe(200);
    expect((await list.json()).medicalCertificates).toHaveLength(1);
  } finally {
    await api.close();
  }
}, 15000);
