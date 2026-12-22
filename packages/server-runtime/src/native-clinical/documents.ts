import { createHash } from "node:crypto";
import { clinicDayBoundary } from "@pluma/clinical-domain/clinic-calendar";
import { Context, Effect, Schema } from "effect";
import {
  createPrescriptionInputSchema,
  prescriptionPreviewInputSchema,
} from "@pluma/contracts/prescription";
import {
  createExamRequestInputSchema,
  updateExamRequestInputSchema,
} from "@pluma/contracts/exam-request";
import {
  createMedicalCertificateInputSchema,
  updateMedicalCertificateInputSchema,
} from "@pluma/contracts/certificate";
import {
  AudioArchiveGovernanceInput,
  createPatientDocumentInputSchema,
} from "@pluma/contracts/patient-document";
import type { PatientDocument } from "@pluma/contracts/patient-document";
import {
  renalMeasurements,
  latestPossibleCollection,
  listPatientLabs,
  listPatientVitals,
} from "@pluma/projections/longitudinal";
import { evaluateManualPrescriptionSafety } from "@pluma/clinical-domain/medication-safety";
import type {
  ExternalPrescriptionProviderPort,
  PrescriptionProviderDraft,
} from "@pluma/contracts/rx/provider";
import { isDeepStrictEqual } from "node:util";
import type { PrescriptionProposal, SafetyAlert } from "@pluma/contracts/rx/proposal";
import type {
  Prescription,
  UpdatePrescriptionInput,
  PrescriptionMedication,
} from "@pluma/contracts/prescription";
import { newId } from "@pluma/shared/ids";
import { AppError } from "@pluma/shared/errors";
import { makeSymbolicSignature } from "../services/clinical-signature";
import { expectEncounterContext, validateDocumentPayload } from "@pluma/clinical-domain/payload";
import { warningMessages, requireWarningOverride } from "../services/prescription-review";
import type { ClinicalContext } from "./context";
import type { NativeEncounters } from "./encounters";
import { listProtocols, pediatricCheck } from "@pluma/rx-protocols";
import { PediatricWeightInput } from "@pluma/contracts/rx/protocol";

export class NativeDocuments {
  constructor(
    private readonly context: ClinicalContext,
    private readonly encounters: NativeEncounters,
    private readonly prescriptionProvider: Context.Service.Shape<
      typeof ExternalPrescriptionProviderPort
    >,
  ) {}
  private signPrescription(prescription: PrescriptionProviderDraft["prescription"]) {
    if (
      this.prescriptionProvider.providerId !== "local-symbolic" ||
      this.prescriptionProvider.requiresCloudTransmission ||
      this.prescriptionProvider.supportsDigitalSignature
    )
      throw new AppError("Provedor de receita local indisponível.", 500);
    const { symbolicSignature } = Effect.runSync(
      this.prescriptionProvider.createDraft({
        prescription,
        issuer: this.context.actor,
      }),
    );
    if (!symbolicSignature) throw new AppError("Assinatura simbólica indisponível.", 500);
    return { ...prescription, signatureDigital: symbolicSignature };
  }
  catalog() {
    return { protocols: listProtocols() };
  }
  pediatricCheck(input: unknown) {
    return pediatricCheck(input);
  }
  pediatricWeight(input: unknown) {
    const { patientId, consultationId } = Schema.decodeUnknownSync(PediatricWeightInput)(input);
    this.context.link(patientId, consultationId);
    const encounter = consultationId ? this.encounters.get(consultationId) : null;
    const cutoff = Math.min(
      Date.now(),
      encounter ? clinicDayBoundary(encounter.consultationDate, "end") : Infinity,
    );
    const vital = listPatientVitals(this.context.vault, patientId).findLast(
      ({ weightKg, takenAt }) => weightKg !== null && Date.parse(takenAt) <= cutoff,
    );
    return { weightKg: vital?.weightKg ?? null, measuredAt: vital?.takenAt ?? null };
  }
  private alerts(
    patientId: string,
    medications: readonly PrescriptionMedication[],
    consultationId?: string | null,
    verifiedRenalEstimate = false,
  ) {
    const safety = this.context
      .list("patientSafety", patientId)
      .map(({ entity }) => entity)
      .filter(({ status }) => status === "active");
    const now = Date.parse(this.context.now());
    const labs = listPatientLabs(this.context.vault, patientId).filter(
      (lab) =>
        latestPossibleCollection(lab) <= now &&
        (lab.analyte === "egfr" || lab.analyte === "creatinine"),
    );
    const { egfrMlMin173m2 } = renalMeasurements(labs);
    const encounterCutoff =
      verifiedRenalEstimate && consultationId
        ? clinicDayBoundary(this.encounters.get(consultationId).consultationDate, "end")
        : -Infinity;
    const egfrNeedsReview =
      egfrMlMin173m2 == null && labs.some((lab) => latestPossibleCollection(lab) > encounterCutoff);
    return evaluateManualPrescriptionSafety(
      medications.map(({ medicationName, route }) => ({ name: medicationName, route })),
      {
        activeAllergies: safety
          .filter(({ category }) => category === "allergy")
          .map(({ label }) => ({ substance: label })),
        activeMedications: safety
          .filter(({ category }) => category === "medication")
          .map(({ label }) => ({ name: label })),
        ...(egfrMlMin173m2 != null && { egfrMlMin173m2 }),
        egfrNeedsReview,
      },
    );
  }
  previewPrescription(input: unknown) {
    this.context.writePermission();
    const data = Schema.decodeUnknownSync(prescriptionPreviewInputSchema)(input);
    this.context.link(data.patientId, data.consultationId);
    expectEncounterContext(data.consultationId, data.outsideEncounterReason);
    const alerts = this.alerts(data.patientId, data.medications, data.consultationId);
    return {
      alerts,
      blocked: alerts.some(({ severity }) => severity === "blocking"),
      interactionWarnings: [
        ...new Set(
          alerts.filter(({ severity }) => severity === "warning").map(({ message }) => message),
        ),
      ],
    };
  }
  prescriptions(patientId: string) {
    return this.context
      .list("prescription", patientId)
      .map((record) => record.entity)
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  prescription(id: string) {
    return this.context.require("prescription", id).entity;
  }
  createPrescription(
    input: unknown,
    protocol?: Pick<PrescriptionProposal, "protocolId" | "alerts">,
  ) {
    const { expectedDraftRevision, ...data } = Schema.decodeUnknownSync(
      createPrescriptionInputSchema,
    )(input);
    const replay = this.context.replay("prescription", data.requestId, data);
    if (replay) return replay.entity;
    if (data.consultationId && expectedDraftRevision !== undefined)
      this.encounters.removeFormDraft(data.consultationId, "prescription", expectedDraftRevision);
    this.context.link(data.patientId, data.consultationId);
    expectEncounterContext(data.consultationId, data.outsideEncounterReason);
    const warnings = [
      ...new Set([
        ...warningMessages(
          this.alerts(
            data.patientId,
            data.medications,
            data.consultationId,
            protocol?.alerts.some(({ code }) => code === "renal_estimate"),
          ),
        ),
        ...warningMessages(protocol?.alerts ?? []),
      ]),
    ];
    const override = requireWarningOverride(warnings, data.warningOverride);
    const id = newId(),
      now = this.context.now();
    return this.context.save(
      "prescription",
      id,
      this.signPrescription({
        id,
        patientId: data.patientId,
        consultationId: data.consultationId ?? null,
        outsideEncounterReason: data.outsideEncounterReason,
        medications: data.medications,
        notes: data.notes,
        protocolId: protocol?.protocolId ?? null,
        interactionWarnings: warnings,
        warningAcknowledgementReason: override?.reason ?? null,
        warningAcknowledgedAt: override ? now : null,
        createdByUserId: this.context.actor.id,
        createdAt: now,
        updatedAt: now,
      }),
      data,
      {
        reason: override?.reason ?? "Receita criada após revisão clínica",
        ...(data.requestId ? { requestId: data.requestId } : {}),
      },
    );
  }
  amendmentReview(
    current: Prescription,
    data: UpdatePrescriptionInput,
    protocolAlerts: readonly SafetyAlert[],
  ) {
    const medications = data.medications ?? current.medications;
    const sameRegimen = isDeepStrictEqual(medications, current.medications);
    const alerts = [
      ...protocolAlerts,
      ...this.alerts(
        current.patientId,
        medications,
        current.consultationId,
        protocolAlerts.some(({ code }) => code === "renal_estimate"),
      ),
    ];
    const interactionWarnings = [
      ...new Set([
        ...alerts.filter(({ severity }) => severity === "warning").map(({ message }) => message),
        ...(sameRegimen && current.protocolId === undefined ? current.interactionWarnings : []),
      ]),
    ];
    const blocked = alerts.some(({ severity }) => severity === "blocking");
    const acknowledged =
      !blocked &&
      sameRegimen &&
      current.warningAcknowledgedAt &&
      isDeepStrictEqual(new Set(interactionWarnings), new Set(current.interactionWarnings));
    return {
      alerts,
      blocked,
      interactionWarnings,
      ...(acknowledged &&
        current.warningAcknowledgementReason && {
          priorAcknowledgementReason: current.warningAcknowledgementReason,
        }),
    };
  }
  updatePrescription(
    current: Prescription,
    data: UpdatePrescriptionInput,
    protocol: PrescriptionProposal | null,
  ) {
    const review = this.amendmentReview(current, data, protocol?.alerts ?? []);
    if (review.blocked) warningMessages(review.alerts);
    const keepReason = review.priorAcknowledgementReason && !data.warningOverride;
    const override = keepReason
      ? null
      : requireWarningOverride(review.interactionWarnings, data.warningOverride);
    const now = this.context.now(current.updatedAt);
    return this.context.save(
      "prescription",
      current.id,
      this.signPrescription({
        ...current,
        ...(current.protocolId !== undefined && { protocolId: protocol?.protocolId ?? null }),
        medications: data.medications ?? current.medications,
        notes: data.notes ?? current.notes,
        interactionWarnings: review.interactionWarnings,
        warningAcknowledgementReason: keepReason
          ? current.warningAcknowledgementReason
          : (override?.reason ?? null),
        warningAcknowledgedAt: keepReason ? current.warningAcknowledgedAt : override ? now : null,
        updatedAt: now,
      }),
      data,
      { reason: override?.reason ?? "Atualização de receita", type: "PrescriptionUpdated.v1" },
    );
  }
  exams(patientId: string) {
    return this.context
      .list("examRequest", patientId)
      .map((record) => record.entity)
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  exam(id: string) {
    return this.context.require("examRequest", id).entity;
  }
  createExam(input: unknown) {
    const { expectedDraftRevision, ...data } = Schema.decodeUnknownSync(
      createExamRequestInputSchema,
    )(input);
    const replay = this.context.replay("examRequest", data.requestId, data);
    if (replay) return replay.entity;
    if (data.consultationId && expectedDraftRevision !== undefined)
      this.encounters.removeFormDraft(data.consultationId, "examRequest", expectedDraftRevision);
    this.context.link(data.patientId, data.consultationId);
    expectEncounterContext(data.consultationId, data.outsideEncounterReason);
    const id = newId(),
      now = this.context.now();
    return this.context.save(
      "examRequest",
      id,
      {
        id,
        patientId: data.patientId,
        consultationId: data.consultationId ?? null,
        outsideEncounterReason: data.outsideEncounterReason,
        requestedExams: data.requestedExams,
        clinicalIndication: data.clinicalIndication,
        notes: data.notes,
        signatureDigital: makeSymbolicSignature(this.context.actor, now),
        createdByUserId: this.context.actor.id,
        createdAt: now,
        updatedAt: now,
      },
      data,
      {
        reason: "Solicitação de exames registrada",
        ...(data.requestId ? { requestId: data.requestId } : {}),
      },
    );
  }
  updateExam(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updateExamRequestInputSchema)(input),
      current = this.exam(id);
    this.context.expected(current.updatedAt, data.expectedUpdatedAt);
    const now = this.context.now(current.updatedAt);
    return this.context.save(
      "examRequest",
      id,
      {
        ...current,
        requestedExams: data.requestedExams ?? current.requestedExams,
        clinicalIndication: data.clinicalIndication ?? current.clinicalIndication,
        notes: data.notes ?? current.notes,
        signatureDigital: makeSymbolicSignature(this.context.actor, now),
        updatedAt: now,
      },
      data,
      { reason: "Atualização de solicitação de exames", type: "ExamRequestUpdated.v1" },
    );
  }
  certificates(patientId: string) {
    return this.context
      .list("medicalCertificate", patientId)
      .map((record) => record.entity)
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  certificate(id: string) {
    return this.context.require("medicalCertificate", id).entity;
  }
  createCertificate(input: unknown) {
    const { expectedDraftRevision, ...data } = Schema.decodeUnknownSync(
      createMedicalCertificateInputSchema,
    )(input);
    const replay = this.context.replay("medicalCertificate", data.requestId, data);
    if (replay) return replay.entity;
    if (data.consultationId && expectedDraftRevision !== undefined)
      this.encounters.removeFormDraft(
        data.consultationId,
        "medicalCertificate",
        expectedDraftRevision,
      );
    this.context.link(data.patientId, data.consultationId);
    expectEncounterContext(data.consultationId, data.outsideEncounterReason);
    const id = newId(),
      now = this.context.now();
    return this.context.save(
      "medicalCertificate",
      id,
      {
        id,
        patientId: data.patientId,
        consultationId: data.consultationId ?? null,
        outsideEncounterReason: data.outsideEncounterReason,
        certificateType: data.certificateType,
        body: data.body,
        startDate: data.startDate ?? null,
        durationDays: data.durationDays ?? null,
        signatureDigital: makeSymbolicSignature(this.context.actor, now),
        createdByUserId: this.context.actor.id,
        createdAt: now,
        updatedAt: now,
      },
      data,
      {
        reason: "Atestado registrado após revisão clínica",
        ...(data.requestId ? { requestId: data.requestId } : {}),
      },
    );
  }
  updateCertificate(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updateMedicalCertificateInputSchema)(input),
      current = this.certificate(id);
    this.context.expected(current.updatedAt, data.expectedUpdatedAt);
    const certificateType = data.certificateType ?? current.certificateType,
      startDate = data.startDate === undefined ? current.startDate : data.startDate,
      durationDays = data.durationDays === undefined ? current.durationDays : data.durationDays;
    if (certificateType === "medical_leave" && (!startDate || !durationDays))
      throw new AppError("Afastamento exige data inicial e período.", 400);
    const now = this.context.now(current.updatedAt);
    return this.context.save(
      "medicalCertificate",
      id,
      {
        ...current,
        certificateType,
        startDate,
        durationDays,
        body: data.body ?? current.body,
        signatureDigital: makeSymbolicSignature(this.context.actor, now),
        updatedAt: now,
      },
      data,
      { reason: "Atualização de atestado", type: "MedicalCertificateUpdated.v1" },
    );
  }
  archives(patientId: string) {
    return this.context
      .list("patientDocument", patientId)
      .map((record) => {
        const document = record.entity;
        const signature = document.signedPdf;
        if (!signature || signature.sourceUpdatedAt) return document;
        // Older archives have the source head but not its timestamp. Resolve only an exact
        // current-head match, without modifying the immutable archived clinical fact.
        const source = this.context.find(signature.sourceKind, signature.sourceId);
        if (
          !source ||
          source.deleted ||
          source.entity.patientId !== patientId ||
          source.revision.head !== signature.sourceHead
        )
          return document;
        return {
          ...document,
          signedPdf: { ...signature, sourceUpdatedAt: source.entity.updatedAt },
        };
      })
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  archive(id: string) {
    return this.hydrate(this.context.require("patientDocument", id).entity);
  }
  archiveFile(id: string) {
    const document = this.context.require("patientDocument", id).entity;
    return this.withVerifiedArchiveBytes(document, (bytes) => ({
      file: Buffer.from(bytes),
      fileName: document.fileName,
      mimeType: document.mimeType,
      signedPdf: document.signedPdf,
    }));
  }
  private hydrate(document: PatientDocument): PatientDocument {
    return this.withVerifiedArchiveBytes(document, (bytes) => ({
      ...document,
      contentBase64: bytes.toString("base64"),
    }));
  }
  private withVerifiedArchiveBytes<A>(document: PatientDocument, project: (bytes: Buffer) => A): A {
    const info = this.context.vault.blobInfo(document.id);
    if (info.scopeId !== document.patientId || info.bytes !== document.sizeBytes)
      throw new AppError("Integridade do documento inválida.", 500);
    const bytes = this.context.vault.readBlob(
      document.id,
      document.documentType === "consultation_audio" ? 240 * 1024 * 1024 : undefined,
    );
    try {
      if (
        document.signedPdf &&
        createHash("sha256").update(bytes).digest("hex") !== document.signedPdf.sha256
      )
        throw new AppError("Integridade do PDF assinado inválida.", 500);
      return project(bytes);
    } finally {
      bytes.fill(0);
    }
  }
  updateArchiveGovernance(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(AudioArchiveGovernanceInput, {
      onExcessProperty: "error",
    })(input);
    const replay = this.context.replay("patientDocument", data.requestId, { id, ...data });
    if (replay) return replay.entity;
    const current = this.context.require("patientDocument", id).entity;
    const governance = current.archiveGovernance;
    if (current.documentType !== "consultation_audio" || !governance)
      throw new AppError("Somente gravações arquivadas permitem gestão de guarda.", 400);
    this.context.expected(current.updatedAt, data.expectedUpdatedAt);
    const now = this.context.now(current.updatedAt);
    let next: typeof governance;
    let type: string;
    if (data.action === "retention") {
      if (data.retention.mode === "review" && data.retention.reviewDate <= now.slice(0, 10))
        throw new AppError("A data de revisão da guarda deve ser futura.", 400);
      next = { ...governance, retention: data.retention };
      type = "PatientDocumentRetentionReviewed.v1";
    } else if (data.action === "place-hold") {
      if (governance.legalHold)
        throw new AppError("A gravação já está sob preservação legal.", 409);
      next = {
        ...governance,
        legalHold: { placedAt: now, placedByUserId: this.context.actor.id, reason: data.reason },
      };
      type = "PatientDocumentLegalHoldPlaced.v1";
    } else {
      if (!governance.legalHold)
        throw new AppError("A gravação não está sob preservação legal.", 409);
      next = { ...governance, legalHold: null };
      type = "PatientDocumentLegalHoldReleased.v1";
    }
    return this.context.save(
      "patientDocument",
      id,
      { ...current, archiveGovernance: next, updatedAt: now },
      { id, ...data },
      { reason: data.reason, requestId: data.requestId, type },
    );
  }
  createArchive(input: unknown, signedPdf?: PatientDocument["signedPdf"]) {
    return this.hydrate(this.persistArchive(input, signedPdf));
  }
  createArchiveReceipt(input: unknown, signedPdf?: PatientDocument["signedPdf"]) {
    const document = this.persistArchive(input, signedPdf);
    return this.withVerifiedArchiveBytes(document, () => ({
      id: document.id,
      sizeBytes: document.sizeBytes,
    }));
  }
  private persistArchive(input: unknown, signedPdf?: PatientDocument["signedPdf"]) {
    const data = Schema.decodeUnknownSync(createPatientDocumentInputSchema)(input);
    const replay = this.context.replay("patientDocument", data.requestId, data);
    if (replay) return replay.entity;
    this.context.link(data.patientId, data.consultationId);
    validateDocumentPayload(data);
    if (
      data.documentType === "recording_consent" &&
      (!data.consultationId ||
        data.mimeType !== "application/pdf" ||
        !Buffer.from(data.contentBase64.slice(0, 8), "base64")
          .subarray(0, 5)
          .equals(Buffer.from("%PDF-")))
    )
      throw new AppError("Vincule o PDF de autorização assinada ao atendimento.", 400);
    const id = newId(),
      now = this.context.now(),
      bytes = Buffer.from(data.contentBase64, "base64");
    try {
      this.context.vault.writeBlob(data.patientId, id, [bytes]);
    } finally {
      bytes.fill(0);
    }
    return this.context.save(
      "patientDocument",
      id,
      {
        id,
        patientId: data.patientId,
        consultationId: data.consultationId ?? null,
        documentType: data.documentType,
        ...(signedPdf ? { signedPdf } : {}),
        title: data.title,
        fileName: data.fileName,
        mimeType: data.mimeType,
        sizeBytes: data.sizeBytes,
        contentBase64: "",
        resultText: data.resultText,
        notes: data.notes,
        createdByUserId: this.context.actor.id,
        createdAt: now,
        updatedAt: now,
      },
      data,
      {
        reason: signedPdf ? "PDF assinado e verificado ICP-Brasil" : "Documento clínico arquivado",
        ...(data.requestId ? { requestId: data.requestId } : {}),
      },
    );
  }
}
