import { Schema } from "effect";
import { UuidString, DateTimeString, ActorIdString } from "./schema";
import { NativeActorSchema, NativeRevisionSchema } from "./native-patient";
import { DeltaApplyResultSchema, DeltaPreflightResultSchema } from "./vault-delta";
const Hash = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const Sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const Count = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
);
export const NativeCheckpointSchema = Schema.Struct({
  version: Schema.Literal(2),
  vaultId: UuidString,
  checkpointId: UuidString,
  throughGlobalSeq: Count,
  merkleRoot: Hash,
  signerDeviceId: UuidString,
  signature: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{4412}$/u)),
});
export const ClinicalArchiveProfileSchema = Schema.Struct({
  transcripts: Schema.Boolean,
  drafts: Schema.Boolean,
  scheduling: Schema.Boolean,
});
const SnapshotResult = Schema.Struct({
  type: Schema.Literal("snapshot"),
  artifactId: UuidString,
  fileName: Schema.String.check(
    Schema.isPattern(/^[a-f0-9-]+-g[0-9]+-[a-f0-9]{64}\.(?:plumavault|plumaclinical)$/u),
  ),
  sha256: Sha256,
  checkpoint: NativeCheckpointSchema,
  automatic: Schema.optional(Schema.Boolean),
  repository: Schema.optional(Schema.Boolean),
  clinicalArchive: Schema.optional(Schema.Boolean),
  clinicalProfile: Schema.optional(ClinicalArchiveProfileSchema),
  observedThroughGlobalSeq: Schema.optional(Count),
  unchanged: Schema.optional(Schema.Boolean),
  replicaDirectories: Schema.optional(Schema.Array(Schema.String)),
  pendingReplicas: Schema.optional(Count),
  pruned: Schema.optional(Count),
  retentionWarnings: Schema.optional(Count),
});
const PreflightResult = Schema.Struct({
  type: Schema.Literal("preflight"),
  preflightId: UuidString,
  sourceSha256: Sha256,
  vaultId: UuidString,
  targetVaultId: UuidString,
  sameVault: Schema.Boolean,
  olderSnapshot: Schema.Boolean,
  facts: Count,
  projections: Count,
  checkpoint: NativeCheckpointSchema,
  expiresAt: DateTimeString,
});
const RestoreResult = Schema.Struct({
  type: Schema.Literal("restore"),
  vaultId: UuidString,
  previousVaultId: UuidString,
  safetyArtifactId: UuidString,
  safetyFileName: Schema.String.check(
    Schema.isPattern(/^[a-f0-9-]+-g[0-9]+-[a-f0-9]{64}\.plumavault$/u),
  ),
  safetySha256: Sha256,
  sourceSha256: Sha256,
});
export const NativeJobResultSchema = Schema.Union([SnapshotResult, PreflightResult, RestoreResult]);
export type NativeJobResult = Schema.Schema.Type<typeof NativeJobResultSchema>;
export const NativeJobTypeSchema = Schema.Literals([
  "vault.snapshot.create",
  "vault.restore.preflight",
  "vault.restore.apply",
]);
export type NativeJobType = Schema.Schema.Type<typeof NativeJobTypeSchema>;
export const NativeJobSummarySchema = Schema.Struct({
  id: UuidString,
  type: NativeJobTypeSchema,
  status: Schema.Literals(["queued", "running", "succeeded", "failed", "cancelled"]),
  createdAt: DateTimeString,
  startedAt: Schema.NullOr(DateTimeString),
  completedAt: Schema.NullOr(DateTimeString),
  progress: Schema.NullOr(
    Schema.Struct({
      current: Schema.optional(Count),
      total: Schema.optional(
        Schema.Number.check(
          Schema.isInt(),
          Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
        ),
      ),
      message: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300))),
    }),
  ),
  error: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300))),
  result: Schema.NullOr(NativeJobResultSchema),
});
export type NativeJobSummary = Schema.Schema.Type<typeof NativeJobSummarySchema>;
export const QueuedJobResultSchema = Schema.Union([
  NativeJobResultSchema,
  DeltaPreflightResultSchema,
  DeltaApplyResultSchema,
  Schema.Struct({ type: Schema.Literals(["diarization", "google_calendar"]) }),
  Schema.Struct({
    type: Schema.Literal("proposals"),
    scoreRouting: Schema.optional(Schema.Literals(["unconfigured", "evaluated", "disabled"])),
  }),
]);
const QueuedJobTypeSchema = Schema.Union([
  NativeJobTypeSchema,
  Schema.Literals([
    "encounter.diarization",
    "encounter.proposals",
    "calendar.google.sync",
    "vault.delta.preflight",
    "vault.delta.apply",
  ]),
]);
const QueuedJobSummarySchema = Schema.Struct({
  ...NativeJobSummarySchema.fields,
  type: QueuedJobTypeSchema,
  result: Schema.NullOr(QueuedJobResultSchema),
});
export type QueuedJobResult = Schema.Schema.Type<typeof QueuedJobResultSchema>;
export type QueuedJobType = Schema.Schema.Type<typeof QueuedJobTypeSchema>;
export type QueuedJobSummary = Schema.Schema.Type<typeof QueuedJobSummarySchema>;

export const NativeJobEventTypeSchema = Schema.Literals([
  "JobQueued.v1",
  "JobStarted.v1",
  "JobProgressed.v1",
  "JobSucceeded.v1",
  "JobFailed.v1",
  "JobCancelled.v1",
  "JobRecoveredAfterRestore.v1",
  "JobContinuedAfterRestore.v1",
]);
export type NativeJobEventType = Schema.Schema.Type<typeof NativeJobEventTypeSchema>;
export const NativeJobEventSchema = Schema.Struct({
  type: NativeJobEventTypeSchema,
  actor: Schema.NullOr(NativeActorSchema),
  data: Schema.Struct({ job: QueuedJobSummarySchema, intentHash: Hash }),
});
export const NativeJobStateSchema = Schema.Struct({
  job: QueuedJobSummarySchema,
  intentHash: Hash,
  streamId: UuidString,
  scopeId: UuidString,
  revision: NativeRevisionSchema,
});
export type NativeJobState = Schema.Schema.Type<typeof NativeJobStateSchema>;
export const NativeSnapshotCreateInputSchema = Schema.Struct({
  requestId: UuidString,
  kind: Schema.optionalKey(Schema.Literals(["clinical", "recovery"])),
});
export const nativeRestoreUploadMaxBytes = 64 * 1024 * 1024;
export const NativeRestorePreflightInputSchema = Schema.Struct({
  requestId: UuidString,
  uploadId: Schema.optional(UuidString),
  artifactId: Schema.optional(UuidString),
  sourcePath: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096))),
  passphrase: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(1024)),
});
export const NativeRestoreApplyInputSchema = Schema.Struct({
  requestId: UuidString,
  preflightId: UuidString,
  passphrase: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(1024)),
  confirmation: Schema.Literal("RESTAURAR"),
});
const BackupPath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096));
const BackupRetention = Schema.Struct({
  daily: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 })),
  weekly: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 104 })),
  monthly: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120 })),
});
const RecoveryRoutine = Schema.Struct({
  enabled: Schema.Boolean,
  intervalMinutes: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 10080 })),
  intervalEnabled: Schema.Boolean,
  dailyAt: Schema.NullOr(Schema.String.check(Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u))),
  onClose: Schema.Boolean,
  onLock: Schema.Boolean,
  directory: BackupPath,
  mirrorDirectories: Schema.Array(BackupPath).check(Schema.isMaxLength(8)),
  deduplicate: Schema.Boolean,
  retention: Schema.NullOr(BackupRetention),
});
const BackupRoutineFields = {
  recoveryRoutine: Schema.optional(Schema.NullOr(RecoveryRoutine)),
  clinicalArchive: Schema.optional(Schema.NullOr(ClinicalArchiveProfileSchema)),
  timestamp: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        frequency: Schema.Literals(["consultation", "daily", "weekly", "monthly"]),
        endpoint: Schema.String.check(Schema.isMinLength(9), Schema.isMaxLength(2048)),
        trustedCertificates: Schema.Array(
          Schema.String.check(Schema.isMinLength(100), Schema.isMaxLength(45000)),
        )
          .check(Schema.isMinLength(1), Schema.isMaxLength(4))
          .pipe(Schema.mutable),
        policyOid: Schema.optional(
          Schema.String.check(Schema.isPattern(/^\d+(\.\d+)+$/u), Schema.isMaxLength(200)),
        ),
        requireRevocationEvidence: Schema.Boolean,
      }),
    ),
  ),
  deduplicate: Schema.optional(Schema.Boolean),
  compressionLevel: Schema.optional(Schema.Literals([3, 6, 12, 22])),
  onLock: Schema.optional(Schema.Boolean),
  intervalEnabled: Schema.optional(Schema.Boolean),
  afterConsultation: Schema.optional(Schema.Boolean),
  onClose: Schema.optional(Schema.Boolean),
  dailyAt: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u))),
  ),
  timezone: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100))),
  mirrorDirectories: Schema.optional(Schema.Array(BackupPath).check(Schema.isMaxLength(8))),
  retention: Schema.optional(Schema.NullOr(BackupRetention)),
};
export const NativeBackupPolicySchema = Schema.Struct({
  ...BackupRoutineFields,
  enabled: Schema.Boolean,
  intervalMinutes: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 5, maximum: 10080 }),
  ),
  directory: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  ownerUserId: ActorIdString,
  ownerName: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
  updatedAt: DateTimeString,
});
export type NativeBackupPolicy = Schema.Schema.Type<typeof NativeBackupPolicySchema>;
export const NativeBackupPolicyInputSchema = Schema.Struct({
  ...BackupRoutineFields,
  enabled: Schema.Boolean,
  intervalMinutes: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 5, maximum: 10080 }),
  ),
  directory: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096))),
});

export const BackupVerificationSummarySchema = Schema.Struct({
  lastVerifiedBackup: Schema.NullOr(
    Schema.Struct({
      artifactId: UuidString,
      fileName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
      sha256: Sha256,
      completedAt: DateTimeString,
      throughGlobalSeq: Count,
      verifiedOnDisk: Schema.Boolean,
      pendingReplicas: Count,
      mirrorDirectoriesCount: Count,
    }),
  ),
  lastProvenRestore: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["live_restore"]),
      jobId: UuidString,
      completedAt: DateTimeString,
      sourceSha256: Sha256,
      vaultId: UuidString,
      previousVaultId: UuidString,
      safetyFileName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
    }),
  ),
  lastVerifiedPreflight: Schema.NullOr(
    Schema.Struct({
      jobId: UuidString,
      completedAt: DateTimeString,
      sourceSha256: Sha256,
      facts: Count,
      projections: Count,
      sameVault: Schema.Boolean,
    }),
  ),
  storageLocality: Schema.Struct({
    sameFilesystemAsVault: Schema.NullOr(Schema.Boolean),
    mirrorsOnSameFilesystemAsVault: Count,
    checkedDestinations: Count,
    physicalDiskSeparationGuaranteed: Schema.Literal(false),
  }),
});
export type BackupVerificationSummary = Schema.Schema.Type<typeof BackupVerificationSummarySchema>;
