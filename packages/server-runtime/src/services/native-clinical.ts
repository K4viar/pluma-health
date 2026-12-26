import { parseClinicalEntity } from "@pluma/clinical-facts/record";
import { NativeDocumentReviews } from "../native-clinical/document-review";
import { hasVaultSession } from "../auth/local-auth";
import { AppError } from "@pluma/shared/errors";
import { ExternalPrescriptionProviderPort } from "@pluma/contracts/rx/provider";
import { LocalSymbolicPrescriptionProvider } from "./prescription-provider";
import { Context, Effect, Layer, Schema } from "effect";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { ClinicalContext } from "../native-clinical/context";
import { NativeAgenda } from "../native-clinical/agenda";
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
import { NativeAdministration } from "../native-clinical/administration";
import { chartExportSchema } from "@pluma/contracts/chart-export";
import { roleHasPermission } from "@pluma/contracts/permissions";

// HTTP model requests and their deferred work retain the originating login, not just a user ID.
export const ClinicalRequestSession = Context.Reference<string | undefined>(
  "@pluma/ClinicalRequestSession",
  { defaultValue: () => undefined },
);

import { ScribeDecisionReceipt } from "@pluma/contracts/ai/scribe-decision";
import { examTrackingItems, NativeExamTracking } from "../native-clinical/exam-order-tracking";
export class NativeClinicalRepository {
  readonly examTracking: NativeExamTracking;
  readonly agenda: NativeAgenda;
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
  ) {
    this.examTracking = new NativeExamTracking(context, sessionId);
    this.agenda = new NativeAgenda(context);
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
    this.administration = new NativeAdministration(context);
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

  chart(patientId: string, purpose: string) {
    this.context.writePermission();
    const patient = this.context.patient(patientId);
    this.context.vault.appendSystem(
      prepareSystemAudit(
        {
          type: "PatientChartExported.v1",
          actor: this.context.actor,
          data: { patientId, purpose },
        },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    const consultations = this.encounters.list(patientId),
      prescriptions = this.documents.prescriptions(patientId),
      examRequests = this.documents.exams(patientId),
      examOrderItems = examTrackingItems(this.context, patientId),
      medicalCertificates = this.documents.certificates(patientId),
      vitalSigns = this.structured.vitals(patientId),
      safety = this.structured.safety(patientId);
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
      ...this.structured.labs(patientId).flatMap((row) => this.history("labResult", row.id)),
    ];
    return Schema.decodeUnknownSync(chartExportSchema)({
      exportedAt: new Date().toISOString(),
      patient,
      clinicalSummary: this.structured.summary(patientId),
      vitalSigns,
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
      patientDocuments: this.documents
        .archives(patientId)
        .map((document) => this.documents.archive(document.id)),
      medicalCertificates,
      patientSafetyEntries: safety,
      carePlan: this.workspaceOps.carePlan(patientId),
      clinicalRevisions: revisions,
      auditEvents: roleHasPermission(this.context.actor.role, "audit:read")
        ? this.administration.audit({ patientId, limit: 100 }, true)
        : [],
    });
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
            if (sessionId !== undefined && !hasVaultSession(vault, sessionId, actor.id))
              return yield* Effect.fail(new AppError("Sessão encerrada.", 401));
            const context = new ClinicalContext(vault, actor);
            const value = yield* Effect.try({
              try: () =>
                vault.transaction(() => {
                  const result = work(new NativeClinicalRepository(context, provider, sessionId));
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
