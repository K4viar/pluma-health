import { Schema } from "effect";
import { isDeepStrictEqual } from "node:util";
import type { ClinicalEntity, ClinicalRecord } from "@pluma/clinical-facts/record";
import type { DocumentContent } from "@pluma/contracts/clinical/document-purpose";
import {
  confirmDocumentReviewResultSchema,
  type ConfirmDocumentReviewResult,
  type DocumentIdentityState,
  type DocumentKind,
  type DocumentLayoutSnapshot,
  type DocumentOutputInput,
  type DocumentRenderModel,
  type PreparedDocumentSnapshot,
} from "@pluma/contracts/clinical/document-review";
import { documentPurposeSections } from "@pluma/clinical-domain/document-purpose";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalContext } from "./context";

export type ReviewedRecord = { [K in DocumentKind]: ClinicalRecord<K> }[DocumentKind];

export function decorativeLetterhead(record: ClinicalRecord<"letterhead">): DocumentLayoutSnapshot {
  const { entity } = record;
  return {
    letterheadId: entity.id,
    sourceHead: record.revision.head,
    name: entity.name,
    clinicName: entity.clinicName,
    hasLogo: !!entity.logoDataUrl,
    marginMm: entity.marginMm,
  };
}

export function assertUnconflictedStream(context: ClinicalContext, streamId: string) {
  if (context.vault.readStreamConflict(streamId))
    throw new AppError("Conflito pendente de revisão neste registro.", 409);
}

export function loadReviewedRecord(
  context: ClinicalContext,
  kind: DocumentKind,
  id: string,
): ReviewedRecord {
  switch (kind) {
    case "prescription":
      return context.require(kind, id);
    case "examRequest":
      return context.require(kind, id);
    case "medicalCertificate":
      return context.require(kind, id);
    case "encounterDocument":
      return context.require(kind, id);
  }
  throw new AppError("Tipo de documento inválido.", 400);
}

export function assertPatientRecord(
  context: ClinicalContext,
  record: ReviewedRecord,
  patientId: string,
) {
  if (record.entity.patientId !== patientId)
    throw new AppError("Documento não pertence ao paciente.", 409);
  assertUnconflictedStream(context, record.streamId);
}

function documentContent(record: ReviewedRecord): DocumentContent | null {
  const issue = record.entity.issue;
  if (!issue) return null;
  switch (record.kind) {
    case "prescription": {
      const { medications, notes, outsideEncounterReason } = record.entity;
      return {
        kind: record.kind,
        medications,
        notes,
        outsideEncounterReason,
        purpose: { kind: "prescription" },
      };
    }
    case "examRequest": {
      const { requestedExams, clinicalIndication, notes, outsideEncounterReason, purpose } =
        record.entity;
      return purpose
        ? {
            kind: record.kind,
            requestedExams,
            clinicalIndication,
            notes,
            outsideEncounterReason,
            purpose,
          }
        : null;
    }
    case "medicalCertificate": {
      const { certificateType, body, startDate, durationDays, outsideEncounterReason, purpose } =
        record.entity;
      return purpose
        ? {
            kind: record.kind,
            certificateType,
            body,
            startDate,
            durationDays,
            outsideEncounterReason,
            purpose,
          }
        : null;
    }
    case "encounterDocument": {
      const { title, kind: documentKind, templateId, contentJson, purpose } = record.entity;
      return purpose
        ? { kind: record.kind, title, documentKind, templateId, contentJson, purpose }
        : null;
    }
  }
  return null;
}

export function buildDocumentRenderModel(
  content: DocumentContent,
  identity: DocumentIdentityState,
  mode: PreparedDocumentSnapshot["mode"],
  documentDate: string,
): DocumentRenderModel {
  const title =
    content.kind === "prescription"
      ? "Receita médica"
      : content.kind === "examRequest"
        ? "Solicitação de exames"
        : content.kind === "encounterDocument"
          ? content.title || "Registro clínico"
          : (
              {
                attendance: "Declaração de comparecimento",
                medical_leave: "Atestado médico de afastamento",
                accompaniment: "Atestado de acompanhamento",
                health_statement: "Atestado de saúde",
                internal_legacy: "Registro clínico de atestado",
              } as const
            )[content.purpose.kind];
  return { title, documentDate, identity, mode, sections: documentPurposeSections(content) };
}

export function approvedModel(context: ClinicalContext, record: ReviewedRecord) {
  const issue = record.entity.issue;
  const content = documentContent(record);
  if (
    !issue ||
    !content ||
    issue.kind !== record.kind ||
    !isDeepStrictEqual(issue.purpose, content.purpose) ||
    context.intent(content) !== issue.contentDigest
  )
    throw new AppError(
      "Revisão documental e autoria não confirmadas. Revise o documento antes de emitir.",
      409,
    );
  return {
    sourceHead: context.clinicalSourceHead(record),
    patientId: record.entity.patientId,
    sourceUpdatedAt: record.entity.updatedAt,
    issue,
    model: buildDocumentRenderModel(content, issue.identity, issue.mode, issue.documentDate),
  };
}

export function readCurrentDocumentRevision(context: ClinicalContext, input: DocumentOutputInput) {
  const record = loadReviewedRecord(context, input.kind, input.sourceId);
  context.patient(input.patientId);
  assertPatientRecord(context, record, input.patientId);
  context.expected(record.revision.head, input.expectedSourceHead);
  const approved = approvedModel(context, record);
  assertUnconflictedStream(context, input.patientId);
  if (approved.issue.layout) {
    const layout = context.require("letterhead", approved.issue.layout.letterheadId);
    assertUnconflictedStream(context, layout.streamId);
    if (layout.revision.head !== approved.issue.layout.sourceHead)
      throw new AppError("O timbrado aprovado mudou. Revise novamente a emissão.", 409);
  }
  return approved;
}

export function readApprovedDocument(context: ClinicalContext, input: DocumentOutputInput) {
  const approved = readCurrentDocumentRevision(context, input);
  if (approved.issue.mode !== "electronic_candidate" || approved.issue.identity.kind !== "complete")
    throw new AppError("O registro não foi revisado para emissão eletrônica.", 409);
  return approved;
}

// The renderable identity and content are sealed together in the review. Never substitute
// today's login, patient profile or mutable letterhead fields for the actual author/version.
export function reviewedDocumentPresentation(
  context: ClinicalContext,
  approved: ReturnType<typeof readCurrentDocumentRevision>,
): { title: string; lines: string[]; logoDataUrl?: string; marginMm?: number } {
  const { model: renderModel, issue } = approved;
  const identity = renderModel.identity;
  if (identity.kind !== "complete") throw new AppError("Identificação documental incompleta.", 409);
  const { issuer, subject, requester } = identity;
  const profile = issuer.professionalProfile;
  const lines = [
    "Data: " + renderModel.documentDate,
    "Emissão: " + issue.issuedAt,
    "Versão: " + approved.sourceHead,
    (subject.kind === "patient" ? "Paciente: " : "Acompanhante: ") + subject.person.name,
    "CPF: " + subject.person.cpf,
    ...(subject.kind === "patient" && subject.residentialAddress
      ? ["Endereço: " + subject.residentialAddress]
      : []),
    ...(subject.kind === "patient" && requester.kind === "legal_representative"
      ? ["Representante: " + requester.person.name, "CPF: " + requester.person.cpf]
      : []),
    "Médico: " + issuer.name + " - CRM/" + profile.crmUf + " " + profile.crmNumber,
    "Registro profissional declarado no perfil; não consultado em cadastro externo.",
    ...(profile.rqe.kind === "number" ? ["RQE: " + profile.rqe.number] : []),
    "Endereço profissional: " + profile.address,
    ...[profile.phone, profile.email].filter((value): value is string => !!value),
    "",
    ...renderModel.sections.flatMap((section) => [section.title, ...section.lines, ""]),
  ];
  if (!issue.layout) return { title: renderModel.title, lines };
  const layout = context.require("letterhead", issue.layout.letterheadId);
  if (
    layout.revision.head !== issue.layout.sourceHead ||
    context.vault.readStreamConflict(layout.streamId)
  )
    throw new AppError("O timbrado aprovado mudou. Revise novamente a emissão.", 409);
  const l = layout.entity;
  return {
    title: renderModel.title,
    // Formal layout is decorative. Its arbitrary subtitle/footer cannot add unreviewed
    // diagnostic or prescribing claims, and its physician/contact fields cannot replace the issuer.
    lines: ["Clínica (timbrado): " + l.clinicName, ...lines],
    ...(l.logoDataUrl ? { logoDataUrl: l.logoDataUrl } : {}),
    marginMm: l.marginMm,
  };
}

export function confirmReviewResponse(
  kind: DocumentKind,
  entity: ClinicalEntity<DocumentKind>,
  sourceHead: string,
): ConfirmDocumentReviewResult {
  return Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)({
    kind,
    entity: { ...entity, sourceHead },
    sourceHead,
  });
}
