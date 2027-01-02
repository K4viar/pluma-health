import { createHash } from "node:crypto";
import { parseClinicalEntity } from "@pluma/clinical-facts/record";
import {
  applyChartExportMinimization,
  buildStoreZip,
  renderReadableChartHtml,
  sanitizeBundleFileName,
} from "@pluma/clinical-domain/chart-export-bundle";
import { listPatientAcceptedScores } from "@pluma/projections/longitudinal";
import { NativeDocumentReviews } from "../native-clinical/document-review";
import { hasVaultSession } from "../auth/local-auth";
import { AppError } from "@pluma/shared/errors";
import { ExternalPrescriptionProviderPort } from "@pluma/contracts/rx/provider";
import { LocalSymbolicPrescriptionProvider } from "./prescription-provider";
import { Context, Effect, Layer, Schema } from "effect";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { ClinicalContext } from "../native-clinical/context";
import { NativeAgenda } from "../native-clinical/agenda";
import { NativeReturnRequests } from "../native-clinical/return-requests";
import { NativeEncounters } from "../native-clinical/encounters";
import {
  NativeEncounterDocuments,
  NativeLetterheads,
} from "../native-clinical/encounter-documents";
import { NativeLibrary } from "../native-clinical/library";
import { NativeScheduleConfig } from "../native-clinical/schedule-config";
import { NativeStructuredRecords } from "../native-clinical/structured";
import { NativeWorkspaceOps } from "../native-clinical/workspace-ops";
import { VaultLifecycleService } from "./vault-lifecycle";
import { EventBusService } from "../events/event-bus";
import { NativeDocuments } from "../native-clinical/documents";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import { nativeSystemAuditReducer, nativeVaultReducer } from "@pluma/projections/system-audit";
import { newId } from "@pluma/shared/ids";
import { clinicalRevisionSchema } from "@pluma/contracts/revision";
import type { RevisionEntityType, ClinicalRevision } from "@pluma/contracts/revision";
import { patientSchema } from "@pluma/contracts/patient";
import { decodeClinicalRecord } from "@pluma/projections/record";
import type { Projection } from "@pluma/vault-store";
import { StreamResolutionType } from "@pluma/vault-store";
import { DeltaResolutionFactSchema } from "@pluma/contracts/vault-delta";
import { NativeAdministration, type AuditScanLimits } from "../native-clinical/administration";
export type { AuditScanLimits };
import {
  chartExportSchema,
  type ChartExportAttachmentManifestItem,
  type ChartExportRecipient,
  type ChartExportRedactionItem,
} from "@pluma/contracts/chart-export";
import type { PatientDocument } from "@pluma/contracts/patient-document";
import { roleHasPermission } from "@pluma/contracts/permissions";

// HTTP model requests and their deferred work retain the originating login, not just a user ID.
export const ClinicalRequestSession = Context.Reference<string | undefined>(
  "@pluma/ClinicalRequestSession",
  { defaultValue: () => undefined },
);

export const AuditScanLimitsOverride = Context.Reference<AuditScanLimits | undefined>(
  "@pluma/AuditScanLimitsOverride",
  { defaultValue: () => undefined },
);

import { ScribeDecisionReceipt } from "@pluma/contracts/ai/scribe-decision";
import { examTrackingItems, NativeExamTracking } from "../native-clinical/exam-order-tracking";
export class NativeClinicalRepository {
  readonly examTracking: NativeExamTracking;
  readonly agenda: NativeAgenda;
  readonly returnRequests: NativeReturnRequests;
  readonly encounters: NativeEncounters;
  readonly encounterDocuments: NativeEncounterDocuments;
  readonly letterheads: NativeLetterheads;
  readonly library: NativeLibrary;
  readonly schedule: NativeScheduleConfig;
  readonly structured: NativeStructuredRecords;
  readonly workspaceOps: NativeWorkspaceOps;
  readonly documentReviews: NativeDocumentReviews;
  constructor(
    readonly context: ClinicalContext,
    provider: Context.Service.Shape<
      typeof ExternalPrescriptionProviderPort
    > = LocalSymbolicPrescriptionProvider,
    sessionId?: string,
    auditLimits?: AuditScanLimits,
  ) {
    this.examTracking = new NativeExamTracking(context, sessionId);
    this.agenda = new NativeAgenda(context);
    this.returnRequests = new NativeReturnRequests(context, this.agenda);
    this.encounters = new NativeEncounters(context);
    this.encounterDocuments = new NativeEncounterDocuments(context, this.encounters);
    this.letterheads = new NativeLetterheads(context);
    this.library = new NativeLibrary(context);
    this.schedule = new NativeScheduleConfig(context);
    this.structured = new NativeStructuredRecords(context, this.encounters);
    this.documents = new NativeDocuments(context, this.encounters, provider);
    this.documentReviews = new NativeDocumentReviews(
      context,
      this.encounters,
      this.documents,
      sessionId,
    );
    this.administration = new NativeAdministration(context, sessionId, auditLimits);
    this.workspaceOps = new NativeWorkspaceOps(context);
  }

  readonly documents: NativeDocuments;

  history(entityType: RevisionEntityType, entityId: string): ClinicalRevision[] {
    const kind =
      entityType === "patientCarePlan"
        ? "patientExtended"
        : entityType === "patientSafetyEntry"
          ? "patientSafety"
          : entityType;
    const streamId = kind === "patient" ? entityId : this.context.find(kind, entityId)?.streamId;
    if (!streamId) return [];
    const conflict = this.context.vault.readStreamConflict(streamId);
    const tips = new Set(conflict?.alternatives.map(({ contentHash }) => contentHash));
    const revisions = new Map<string, Projection>();
    let legacyPrevious: Projection | null = null;
    const snapshot = (projection: Projection) => {
      if (kind === "patient") return Schema.decodeUnknownSync(patientSchema)(projection.value);
      const entity = decodeClinicalRecord(projection.value).entity;
      if (kind !== "patientExtended") return entity;
      const profile = parseClinicalEntity("patientExtended", entity);
      return {
        patientId: profile.patientId,
        careGoals: profile.careGoals,
        careInterventions: profile.careInterventions ?? [],
      };
    };
    return this.context.vault.readStream(streamId).flatMap((fact) => {
      const parent = fact.header.previousStreamHash;
      const previous =
        parent === undefined ? legacyPrevious : parent === null ? null : revisions.get(parent)!;
      const next = nativeVaultReducer.reduce(previous, fact);
      const nextSnapshot = snapshot(next),
        previousSnapshot = previous ? snapshot(previous) : null;
      legacyPrevious = next;
      revisions.set(fact.contentHash, next);
      if (
        kind === "patientExtended" &&
        !tips.has(fact.contentHash) &&
        fact.content.type !== StreamResolutionType &&
        (previousSnapshot
          ? this.context.intent(previousSnapshot) === this.context.intent(nextSnapshot)
          : "careGoals" in nextSnapshot &&
            !nextSnapshot.careGoals.length &&
            !nextSnapshot.careInterventions?.length)
      )
        return [];
      const payload = fact.content.payload;
      const data =
        payload && typeof payload === "object" && !Array.isArray(payload) ? payload.data : null;
      const correctionReason =
        data && typeof data === "object" && !Array.isArray(data) && typeof data.reason === "string"
          ? data.reason
          : null;
      const reason =
        fact.content.type === StreamResolutionType
          ? Schema.decodeUnknownSync(DeltaResolutionFactSchema)(payload).reason
          : kind === "patient"
            ? (correctionReason ??
              (previous ? "Correção de cadastro do paciente" : "Paciente cadastrado"))
            : decodeClinicalRecord(next.value).reason;
      const result = Schema.decodeUnknownSync(clinicalRevisionSchema)({
        id: fact.header.factId,
        sourceHead: fact.contentHash,
        entityType,
        entityId,
        patientId:
          "patientId" in nextSnapshot
            ? nextSnapshot.patientId
            : kind === "patient"
              ? entityId
              : null,
        consultationId:
          kind === "consultation"
            ? entityId
            : "consultationId" in nextSnapshot
              ? nextSnapshot.consultationId
              : null,
        actorUserId: fact.content.actorId,
        reason,
        ...(tips.has(fact.contentHash) && { conflictStatus: "pending-review" }),
        previousSnapshot,
        nextSnapshot,
        auditEventId: fact.header.factId,
        createdAt: fact.content.recordedAt,
      });
      return [result];
    });
  }

  readonly administration: NativeAdministration;

  private buildChartExportPayload(
    patientId: string,
    purpose: string,
    recipient: ChartExportRecipient,
    options: { embedBase64: boolean },
  ) {
    const hasAuditRead = roleHasPermission(this.context.actor.role, "audit:read");
    if (recipient === "internal_full" && !hasAuditRead) {
      throw new AppError(
        "Permissão de auditoria necessária para exportação interna completa.",
        403,
      );
    }
    const patient = this.context.patient(patientId);
    const consultations = this.encounters.list(patientId),
      prescriptions = this.documents.prescriptions(patientId),
      examRequests = this.documents.exams(patientId),
      examOrderItems = examTrackingItems(this.context, patientId),
      medicalCertificates = this.documents.certificates(patientId),
      vitalSigns = this.structured.vitals(patientId),
      safety = this.structured.safety(patientId),
      labResults = this.structured.labs(patientId),
      acceptedScores = listPatientAcceptedScores(this.context.vault, patientId),
      extendedProfile = this.context.find("patientExtended", patientId)?.entity ?? null,
      carePlan = this.workspaceOps.carePlan(patientId);
    const encounterIds = new Set(consultations.map(({ id }) => id));
    const encounterDocuments = this.context
      .list("encounterDocument", patientId)
      .filter((record) => encounterIds.has(record.entity.consultationId))
      .map((record) => ({ ...record.entity, sourceHead: record.revision.head }));
    const revisions = [
      ...this.history("patient", patientId),
      ...this.history("clinicalSummary", patientId),
      ...this.history("patientCarePlan", patientId),
      ...consultations.flatMap((row) => this.history("consultation", row.id)),
      ...encounterDocuments.flatMap((row) => this.history("encounterDocument", row.id)),
      ...prescriptions.flatMap((row) => this.history("prescription", row.id)),
      ...examOrderItems.flatMap((row) => this.history("examOrderItem", row.id)),
      ...examRequests.flatMap((row) => this.history("examRequest", row.id)),
      ...medicalCertificates.flatMap((row) => this.history("medicalCertificate", row.id)),
      ...safety.flatMap((row) => this.history("patientSafetyEntry", row.id)),
      ...vitalSigns.flatMap((row) => this.history("vitalSigns", row.id)),
      ...labResults.flatMap((row) => this.history("labResult", row.id)),
    ];

    const archives = this.documents.archives(patientId);
    const archiveById = new Map(archives.map((doc) => [doc.id, doc]));
    const detachedSignatureIds = new Set<string>();
    for (const doc of archives) {
      if (doc.signedPdf?.detachedSignature && doc.signedPdf.detachedSignatureDocumentId) {
        detachedSignatureIds.add(doc.signedPdf.detachedSignatureDocumentId);
      }
    }

    const redactionReport: ChartExportRedactionItem[] = [];
    const attachmentManifest: ChartExportAttachmentManifestItem[] = [];
    const patientDocuments: PatientDocument[] = [];
    const bundleFiles: { path: string; data: Buffer; sha256: string }[] = [];
    const bundledPaths = new Set<string>();

    const addBundleFile = (path: string, bytes: Buffer, sha256: string) => {
      if (bundledPaths.has(path)) return;
      bundledPaths.add(path);
      bundleFiles.push({ path, data: bytes, sha256 });
    };

    try {
      for (const doc of archives) {
        if (doc.historicalExternalPdf?.supersededBy) {
          redactionReport.push({
            section: `patientDocuments.${doc.id}`,
            reason:
              "PDF histórico externo reassociado para outro prontuário foi omitido desta exportação.",
          });
          continue;
        }
        if (doc.documentType === "consultation_audio") {
          if (recipient === "referral") {
            redactionReport.push({
              section: `patientDocuments.${doc.id}`,
              reason: "Gravações de consulta são omitidas em encaminhamento clínico.",
            });
            continue;
          }
          patientDocuments.push({ ...doc, contentBase64: "" });
          redactionReport.push({
            section: `patientDocuments.${doc.id}`,
            reason:
              "Gravação de áudio omitida da exportação portável para evitar sobrecarga de memória; baixe o arquivo original no prontuário.",
          });
          continue;
        }
        if (doc.documentType === "recording_consent" && recipient === "referral") {
          redactionReport.push({
            section: `patientDocuments.${doc.id}`,
            reason: "Termos de gravação de áudio são omitidos em encaminhamento clínico.",
          });
          continue;
        }

        if (detachedSignatureIds.has(doc.id)) {
          if (options.embedBase64) {
            const sigFile = this.documents.archiveFile(doc.id, "original");
            try {
              patientDocuments.push({ ...doc, contentBase64: sigFile.file.toString("base64") });
            } finally {
              sigFile.file.fill(0);
            }
          } else {
            patientDocuments.push({ ...doc, contentBase64: "" });
          }
          continue;
        }

        const original = this.documents.archiveFile(doc.id, "original");
        let originalManaged = false;
        try {
          const sha256 = createHash("sha256").update(original.file).digest("hex");
          const bundlePath = `anexos/${doc.id}-${sanitizeBundleFileName(doc.fileName)}`;

          let detachedSignatureBundlePath: string | undefined;
          let detachedSignatureSha256: string | undefined;
          const detached = doc.signedPdf?.detachedSignature;
          if (detached && doc.signedPdf?.detachedSignatureDocumentId) {
            const sig = this.documents.archiveFile(doc.id, "signature", detached.sha256);
            const sigDoc = archiveById.get(detached.id);
            const sigName = sigDoc?.fileName ?? sig.fileName;
            detachedSignatureBundlePath = `anexos/${detached.id}-${sanitizeBundleFileName(sigName)}`;
            detachedSignatureSha256 = detached.sha256;
            if (options.embedBase64) {
              sig.file.fill(0);
            } else {
              addBundleFile(detachedSignatureBundlePath, sig.file, detached.sha256);
            }
          }

          attachmentManifest.push({
            documentId: doc.id,
            fileName: doc.fileName,
            bundlePath,
            mimeType: doc.mimeType,
            sizeBytes: doc.sizeBytes,
            sha256,
            signedPdf: Boolean(doc.signedPdf),
            ...(detachedSignatureBundlePath ? { detachedSignatureBundlePath } : {}),
            ...(detachedSignatureSha256 ? { detachedSignatureSha256 } : {}),
          });

          if (options.embedBase64) {
            patientDocuments.push({ ...doc, contentBase64: original.file.toString("base64") });
          } else {
            patientDocuments.push({ ...doc, contentBase64: "" });
            addBundleFile(bundlePath, original.file, sha256);
            originalManaged = true;
          }
        } finally {
          if (!originalManaged) original.file.fill(0);
        }
      }
    } catch (error) {
      for (const file of bundleFiles) file.data.fill(0);
      throw error;
    }

    const includeAudit =
      hasAuditRead && (recipient === "internal_full" || recipient === "legal_archive");
    if (!hasAuditRead && recipient === "legal_archive") {
      redactionReport.push({
        section: "auditEvents",
        reason:
          "Eventos de auditoria omitidos porque a conta atual não possui permissão de leitura de auditoria.",
      });
    }
    const raw = Schema.decodeUnknownSync(chartExportSchema)({
      schemaVersion: 2,
      recipient,
      purpose,
      exportedAt: new Date().toISOString(),
      patient,
      extendedProfile,
      clinicalSummary: this.structured.summary(patientId),
      vitalSigns,
      labResults,
      acceptedScores,
      consultations,
      encounterDocuments,
      prescriptions,
      examRequests,
      examOrderItems,
      recordedScribeUses: this.context
        .list("scribeDecision", patientId)
        .filter(
          (r) =>
            r.entity.status === "recorded" && !this.context.vault.readStreamConflict(r.streamId),
        )
        .map((r) =>
          Schema.decodeUnknownSync(ScribeDecisionReceipt)({
            ...r.entity,
            items: r.entity.items.filter((i) => i.insertion !== null),
          }),
        ),
      patientDocuments,
      attachmentManifest,
      medicalCertificates,
      patientSafetyEntries: safety,
      carePlan,
      clinicalRevisions: revisions,
      auditEvents: includeAudit ? this.administration.audit({ patientId, limit: 100 }, true) : [],
      redactionReport,
    });

    const chart = Schema.decodeUnknownSync(chartExportSchema)(
      applyChartExportMinimization(raw, recipient),
    );
    return { patient, chart, bundleFiles };
  }

  chart(patientId: string, purpose: string, recipient?: ChartExportRecipient) {
    this.context.writePermission();
    this.context.patient(patientId);
    const hasAuditRead = roleHasPermission(this.context.actor.role, "audit:read");
    const resolvedRecipient: ChartExportRecipient =
      recipient ?? (hasAuditRead ? "internal_full" : "patient");
    this.context.vault.appendSystem(
      prepareSystemAudit(
        {
          type: "PatientChartExported.v1",
          actor: this.context.actor,
          data: { patientId, purpose, recipient: resolvedRecipient, format: "json" },
        },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    return this.buildChartExportPayload(patientId, purpose, resolvedRecipient, {
      embedBase64: true,
    }).chart;
  }

  chartBundle(patientId: string, purpose: string, recipient?: ChartExportRecipient) {
    this.context.writePermission();
    this.context.patient(patientId);
    const hasAuditRead = roleHasPermission(this.context.actor.role, "audit:read");
    const resolvedRecipient: ChartExportRecipient =
      recipient ?? (hasAuditRead ? "internal_full" : "patient");
    this.context.vault.appendSystem(
      prepareSystemAudit(
        {
          type: "PatientChartExported.v1",
          actor: this.context.actor,
          data: { patientId, purpose, recipient: resolvedRecipient, format: "bundle" },
        },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    const { patient, chart, bundleFiles } = this.buildChartExportPayload(
      patientId,
      purpose,
      resolvedRecipient,
      { embedBase64: false },
    );
    try {
      const encoder = new TextEncoder();
      const jsonBytes = encoder.encode(JSON.stringify(chart, null, 2));
      const htmlBytes = encoder.encode(renderReadableChartHtml(chart));
      const jsonSha256 = createHash("sha256").update(jsonBytes).digest("hex");
      const htmlSha256 = createHash("sha256").update(htmlBytes).digest("hex");

      const manifest = {
        schemaVersion: 2,
        exportedAt: chart.exportedAt,
        patientId: patient.id,
        recipient: resolvedRecipient,
        purpose,
        files: [
          { path: "prontuario.json", sizeBytes: jsonBytes.byteLength, sha256: jsonSha256 },
          { path: "prontuario.html", sizeBytes: htmlBytes.byteLength, sha256: htmlSha256 },
          ...bundleFiles.map((file) => ({
            path: file.path,
            sizeBytes: file.data.byteLength,
            sha256: file.sha256,
          })),
        ],
        attachments: chart.attachmentManifest,
        redactionReport: chart.redactionReport,
      };
      const manifestBytes = encoder.encode(JSON.stringify(manifest, null, 2));
      const bytes = buildStoreZip([
        { name: "manifest.json", data: manifestBytes },
        { name: "prontuario.json", data: jsonBytes },
        { name: "prontuario.html", data: htmlBytes },
        ...bundleFiles.map((file) => ({ name: file.path, data: file.data })),
      ]);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const fileName = `prontuario-${sanitizeBundleFileName(patient.fullName)}-${resolvedRecipient}.zip`;
      return { fileName, bytes, sha256 };
    } finally {
      for (const file of bundleFiles) file.data.fill(0);
    }
  }
}
export interface NativeClinicalServiceShape {
  readonly perform: <A>(
    actor: NativeActor,
    work: (repository: NativeClinicalRepository) => A,
    access?: { operation: string; subjectId: string | null },
  ) => Effect.Effect<A, unknown>;
}
export class NativeClinicalService extends Context.Service<
  NativeClinicalService,
  NativeClinicalServiceShape
>()("@pluma/NativeClinicalService") {}
export const NativeClinicalLive = Layer.effect(
  NativeClinicalService,
  Effect.gen(function* () {
    const lifecycle = yield* VaultLifecycleService;
    const events = yield* EventBusService;
    const provider = yield* ExternalPrescriptionProviderPort;
    return {
      perform: <A>(
        actor: NativeActor,
        work: (repository: NativeClinicalRepository) => A,
        access?: { operation: string; subjectId: string | null },
      ) =>
        lifecycle.withVault((vault) =>
          Effect.gen(function* () {
            const sessionId = yield* ClinicalRequestSession;
            const auditLimits = yield* AuditScanLimitsOverride;
            if (sessionId !== undefined && !hasVaultSession(vault, sessionId, actor.id))
              return yield* Effect.fail(new AppError("Sessão encerrada.", 401));
            const context = new ClinicalContext(vault, actor);
            const value = yield* Effect.try({
              try: () =>
                vault.transaction(() => {
                  const result = work(
                    new NativeClinicalRepository(context, provider, sessionId, auditLimits),
                  );
                  if (access)
                    vault.appendSystem(
                      prepareSystemAudit(
                        { type: "ClinicalDataAccessed.v1", actor, data: access },
                        newId(),
                      ),
                      nativeSystemAuditReducer,
                    );
                  return result;
                }),
              catch: (error) => error,
            });
            for (const event of context.changes)
              yield* events
                .publish(
                  event,
                  event.entityType === "assistantThread"
                    ? { type: "user", userId: context.actor.id }
                    : undefined,
                )
                .pipe(Effect.catchCause(() => Effect.void));
            if (context.lastDraftFactId)
              yield* events
                .publish({ type: "audit.appended", auditEventId: context.lastDraftFactId })
                .pipe(Effect.catchCause(() => Effect.void));
            return value;
          }),
        ),
    } satisfies NativeClinicalServiceShape;
  }),
);
