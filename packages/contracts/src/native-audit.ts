import { Schema } from "effect";
import { NativeActorSchema, NativeRevisionSchema } from "./native-patient";
import { UuidString, ActorIdString, DateTimeString } from "./schema";
import { ClinicalArchiveProfileSchema, NativeCheckpointSchema } from "./vault-jobs";
import { DeltaSummarySchema } from "./vault-delta";

import { ExternalPrescriptionConsent } from "./rx/provider";

const actor = Schema.NullOr(NativeActorSchema);
const user = Schema.Struct({ userId: ActorIdString });
const session = Schema.Struct({ userId: ActorIdString, sessionId: ActorIdString });
const credential = Schema.Struct({ userId: ActorIdString, accountId: ActorIdString });
const verification = Schema.Struct({ verificationId: ActorIdString });

export const NativeSystemEventSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("OverviewSourcesSelected.v1"),
    actor: NativeActorSchema,
    data: Schema.Struct({
      patientId: UuidString,
      snapshot: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
      sources: Schema.Int,
      followUps: Schema.Int,
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("ArchiveTimestampVerified.v1"),
    actor,
    data: Schema.Struct({
      checkpoint: NativeCheckpointSchema,
      clinicalSequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      requestedAt: DateTimeString,
      generatedAt: DateTimeString,
      policy: Schema.String,
      signerSha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
      request: Schema.String.check(Schema.isMaxLength(8192)),
      response: Schema.String.check(Schema.isMaxLength(180000)),
      trustAnchorSha256: Schema.Array(Schema.String).pipe(Schema.mutable),
      revocationEvidenceRequired: Schema.Boolean,
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("DeltaImported.v1"),
    actor,
    data: DeltaSummarySchema,
  }),
  Schema.Struct({
    type: Schema.Literal("ExternalPrescriptionTransmissionAuthorized.v1"),
    actor: NativeActorSchema,
    data: Schema.Struct({
      ...ExternalPrescriptionConsent.fields,
      // Historical V1 facts lack these fields; new registry operations always supply both.
      expectedSourceHead: Schema.optionalKey(ExternalPrescriptionConsent.fields.expectedSourceHead),
      actorSessionId: Schema.optionalKey(ActorIdString),
      operation: Schema.Literals(["createDraft", "getStatus", "fetchSignedArtifact"]),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("MaintenanceAdministratorRecovered.v1"),
    actor: Schema.Null,
    data: Schema.Struct({
      userId: ActorIdString,
      reason: Schema.String.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
      revokedSessions: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("PatientChartExported.v1"),
    actor: NativeActorSchema,
    data: Schema.Struct({
      patientId: UuidString,
      purpose: Schema.String.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
      recipient: Schema.optionalKey(
        Schema.Literals(["patient", "referral", "legal_archive", "internal_full"]),
      ),
      format: Schema.optionalKey(Schema.Literals(["json", "bundle"])),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("PatientImportApplied.v1"),
    actor: NativeActorSchema,
    data: Schema.Struct({
      receiptVersion: Schema.optionalKey(Schema.Literal(2)),
      batchRequestId: UuidString,
      format: Schema.Literals(["csv", "json"]),
      sourceSha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
      mappingSha256: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))),
      expectedPreviewDigest: Schema.optionalKey(
        Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
      ),
      resolutionsSha256: Schema.optionalKey(
        Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
      ),
      createdCount: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
      replayedCount: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
      skippedCount: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
      failedCount: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
      results: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            rowIndex: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
            outcome: Schema.Literals(["created", "replayed", "skipped", "failed"]),
            decision: Schema.optionalKey(Schema.Literals(["create", "skip", "blocked"])),
            rowRequestId: Schema.optionalKey(UuidString),
            rowSha256: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))),
            patientId: Schema.optionalKey(UuidString),
          }),
        )
          .check(Schema.isMaxLength(500))
          .pipe(Schema.mutable),
      ),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("SnapshotImportPrepared.v1"),
    actor,
    data: Schema.Struct({
      previousDeviceId: UuidString,
      sourceContentHash: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("NativeArtifactPublished.v1"),
    actor,
    data: Schema.Struct({
      artifactId: UuidString,
      fileName: Schema.String.check(
        Schema.isPattern(/^[a-f0-9-]+-g[0-9]+-[a-f0-9]{64}\.(?:plumavault|plumaclinical)$/u),
      ),
      directory: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
      checkpoint: NativeCheckpointSchema,
      clinicalProfile: Schema.optionalKey(ClinicalArchiveProfileSchema),
    }),
  }),
  Schema.Struct({
    type: Schema.Literals(["NativeArtifactReplicationRequested.v1", "NativeArtifactReplicated.v1"]),
    actor,
    data: Schema.Struct({
      artifactId: UuidString,
      directory: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("RestoreStarted.v1"),
    actor,
    data: Schema.Struct({
      jobId: UuidString,
      sourceVaultId: UuidString,
      sourceSha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    }),
  }),
  Schema.Struct({
    type: Schema.Literals(["RestorePrepared.v1", "RestoreCompleted.v1"]),
    actor,
    data: Schema.Struct({
      jobId: UuidString,
      previousVaultId: UuidString,
      safetyArtifactId: UuidString,
      safetySha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
      sourceSha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("RestoreRecovered.v1"),
    actor,
    data: Schema.Struct({
      jobId: UuidString,
      outcome: Schema.Literals(["published", "rolled-back"]),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("DeviceEnrolled.v1"),
    actor,
    data: Schema.Struct({ deviceId: UuidString, previousDeviceId: UuidString }),
  }),
  Schema.Struct({
    type: Schema.Literal("AdministrativePasswordReset.v1"),
    actor: NativeActorSchema,
    data: Schema.Struct({
      userId: ActorIdString,
      reason: Schema.String.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
      revokedSessions: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("ClinicalDataAccessed.v1"),
    actor: NativeActorSchema,
    data: Schema.Struct({
      operation: Schema.String.check(Schema.isPattern(/^\/api\/[A-Za-z0-9_/:.-]{1,180}$/u)),
      subjectId: Schema.NullOr(UuidString),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("UserCreated.v1"),
    actor,
    data: Schema.Struct({ userId: ActorIdString, role: NativeActorSchema.fields.role }),
  }),
  Schema.Struct({
    type: Schema.Literal("UserRoleChanged.v1"),
    actor,
    data: Schema.Struct({
      userId: ActorIdString,
      previousRole: NativeActorSchema.fields.role,
      role: NativeActorSchema.fields.role,
    }),
  }),
  Schema.Struct({ type: Schema.Literal("UserProfileChanged.v1"), actor, data: user }),
  Schema.Struct({ type: Schema.Literal("UserRemoved.v1"), actor, data: user }),
  Schema.Struct({ type: Schema.Literal("CredentialCreated.v1"), actor, data: credential }),
  Schema.Struct({ type: Schema.Literal("CredentialChanged.v1"), actor, data: credential }),
  Schema.Struct({ type: Schema.Literal("CredentialRemoved.v1"), actor, data: credential }),
  Schema.Struct({ type: Schema.Literal("PasswordCredentialChanged.v1"), actor, data: credential }),
  Schema.Struct({ type: Schema.Literal("SessionStarted.v1"), actor, data: session }),
  Schema.Struct({ type: Schema.Literal("SessionRefreshed.v1"), actor, data: session }),
  Schema.Struct({ type: Schema.Literal("SessionRevoked.v1"), actor, data: session }),
  Schema.Struct({ type: Schema.Literal("VerificationIssued.v1"), actor, data: verification }),
  Schema.Struct({ type: Schema.Literal("VerificationUpdated.v1"), actor, data: verification }),
  Schema.Struct({ type: Schema.Literal("VerificationRemoved.v1"), actor, data: verification }),
  Schema.Struct({
    type: Schema.Literal("AuthenticationFailed.v1"),
    actor,
    data: Schema.Struct({
      status: Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 400, maximum: 499 })),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("PatientSearchPerformed.v1"),
    actor: NativeActorSchema,
    data: Schema.Struct({
      resultCount: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
      limit: Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 100 })),
      offset: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("VaultInitialized.v1"),
    actor,
    data: Schema.Record(Schema.String, Schema.Never),
  }),
  Schema.Struct({
    type: Schema.Literal("VaultUnlocked.v1"),
    actor,
    data: Schema.Record(Schema.String, Schema.Never),
  }),
  Schema.Struct({
    type: Schema.Literal("VaultLocked.v1"),
    actor,
    data: Schema.Record(Schema.String, Schema.Never),
  }),
  Schema.Struct({
    type: Schema.Literal("VaultRecoveryChanged.v1"),
    actor,
    data: Schema.Record(Schema.String, Schema.Never),
  }),
  Schema.Struct({
    type: Schema.Literal("VaultOsUnlockChanged.v1"),
    actor,
    data: Schema.Struct({ enabled: Schema.Boolean }),
  }),
  Schema.Struct({
    type: Schema.Literal("VaultRecoveryKeyRegenerated.v1"),
    actor,
    data: Schema.Record(Schema.String, Schema.Never),
  }),
  Schema.Struct({
    type: Schema.Literal("VaultRecoveredWithKey.v1"),
    actor,
    data: Schema.Record(Schema.String, Schema.Never),
  }),
  Schema.Struct({
    type: Schema.Literal("VaultSecuritySettingsChanged.v1"),
    actor,
    data: Schema.Struct({
      inactivityTimeoutMinutes: Schema.NullOr(Schema.Literals([5, 15, 30])),
      exposeProfilesOnLan: Schema.Boolean,
    }),
  }),
  Schema.Struct({ type: Schema.Literal("UserPinChanged.v1"), actor, data: user }),
  Schema.Struct({ type: Schema.Literal("UserPinRemoved.v1"), actor, data: user }),
  Schema.Struct({ type: Schema.Literal("UserPinLockedOut.v1"), actor, data: user }),
]);
export type NativeSystemEvent = Schema.Schema.Type<typeof NativeSystemEventSchema>;
export const NativeSystemAuditSchema = Schema.Struct({
  id: UuidString,
  event: NativeSystemEventSchema,
  recordedAt: DateTimeString,
  revision: NativeRevisionSchema,
});
export type NativeSystemAudit = Schema.Schema.Type<typeof NativeSystemAuditSchema>;
