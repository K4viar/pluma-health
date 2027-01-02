import {
  acquireArchiveEvidence,
  saveArchiveEvidence,
  selectArchiveEvidence,
  validateTimestampPolicy,
} from "./archive-evidence";
import { EncounterAudioService } from "./encounter-audio";
import { EncounterAiService } from "./encounter-ai";
import { EncounterCollaboration } from "./encounter-collaboration";
import { EncounterFocusService } from "./encounter-focus";
import { prepareNativeJobEvent } from "@pluma/clinical-facts/jobs";
import { clinicalRecordEventTypes } from "@pluma/clinical-facts/record";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { DateTimeString } from "@pluma/contracts/schema";
import type {
  BackupVerificationSummary,
  NativeBackupPolicy,
  QueuedJobSummary,
} from "@pluma/contracts/vault-jobs";
import {
  BackupVerificationSummarySchema,
  NativeBackupPolicyInputSchema,
  NativeJobEventTypeSchema,
  NativeBackupPolicySchema,
  NativeJobResultSchema,
  NativeRestoreApplyInputSchema,
  NativeRestorePreflightInputSchema,
  NativeSnapshotCreateInputSchema,
  nativeRestoreUploadMaxBytes,
} from "@pluma/contracts/vault-jobs";
import { validateNativeGraph } from "@pluma/projections/integrity";
import { readNativeJob, readNativeJobs } from "@pluma/projections/jobs";
import { getClinicalRecord, listClinicalRecords } from "@pluma/projections/record";
import {
  nativeSystemAuditReducer,
  nativeVaultReducer,
  readNativeSystemAudit,
} from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import { ArchiveHoldConflict } from "./archive-hold";
import { prepareClinicalArchive } from "./clinical-archive-work";
import { newId } from "@pluma/shared/ids";
import type { SnapshotReceipt, Vault } from "@pluma/vault-store";
import {
  expandSnapshot,
  openVault,
  prepareSnapshot,
  isClinicalArchive,
  publishSnapshot,
  restoreVerifiedSnapshot,
} from "@pluma/vault-store";
import { Context, Effect, Exit, Layer, Schedule, Schema, Semaphore, Stream } from "effect";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  realpathSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, relative, isAbsolute, sep } from "node:path";
import { prepareImportedIdentity, validateStoredIdentity } from "../auth/import-policy";
import { ClinicalContext } from "../native-clinical/context";
import { currentVaultActor } from "./native-authority";
import { makeDeltaOperations } from "./native-delta";
import { EventBusService } from "../events/event-bus";
export type { DeltaAuthority } from "./native-delta";
import { NativeJobsService } from "./native-jobs";
import {
  backupDue,
  archiveProfilesMatch,
  normalizeBackupDirectories,
  replicateBackup,
  requireBackupPublicationSupport,
  retainedSnapshotIds,
  successfulSnapshots,
} from "./backup-routines";
import { EncryptedRestoreUploads } from "./native-uploads";
import { fileSha256 } from "./native-vault-files";
import { VaultLifecycleService } from "./vault-lifecycle";
import { WebSocketConnectionsService } from "./websocket-connections";
const recordArtifact = (
  vault: Vault,
  actor: NativeActor | null,
  artifactId: string,
  snapshot: SnapshotReceipt,
  replicaDirectories: readonly string[] = [],
) =>
  vault.transaction(() => {
    vault.appendSystem(
      prepareSystemAudit(
        {
          type: "NativeArtifactPublished.v1",
          actor,
          data: {
            artifactId,
            fileName: basename(snapshot.path),
            directory: dirname(snapshot.path),
            sha256: snapshot.sha256,
            checkpoint: snapshot.checkpoint,
            ...(snapshot.clinicalProfile && { clinicalProfile: snapshot.clinicalProfile }),
          },
        },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    for (const directory of replicaDirectories)
      vault.appendSystem(
        prepareSystemAudit(
          {
            type: "NativeArtifactReplicationRequested.v1",
            actor,
            data: { artifactId, directory, sha256: snapshot.sha256 },
          },
          newId(),
        ),
        nativeSystemAuditReducer,
      );
  });

const authorize = (vault: Vault, actor: NativeActor): NativeActor => {
  const current = currentVaultActor(vault, actor);
  if (!roleHasPermission(current.role, "settings:manage"))
    throw new AppError("Permissão insuficiente.", 403);
  return current;
};

interface Preflight {
  readonly id: string;
  readonly ownerId: string;
  readonly epoch: number;
  readonly source: string;
  readonly normalizedSha256: string;
  readonly sourceSha256: string;
  readonly targetStamp: string;
  readonly targetVaultId: string;
  readonly sourceVaultId: string;
  readonly expiresAt: number;
  consumedBy: string | null;
}
export interface NativeBackupServiceShape {
  readonly create: (actor: NativeActor, input: unknown) => Effect.Effect<QueuedJobSummary, unknown>;
  readonly upload: (
    actor: NativeActor,
    body: ReadableStream<Uint8Array> | null,
  ) => Effect.Effect<{ uploadId: string; sizeBytes: number; sha256: string }, unknown>;
  readonly preflight: (
    actor: NativeActor,
    input: unknown,
  ) => Effect.Effect<QueuedJobSummary, unknown>;
  readonly apply: (actor: NativeActor, input: unknown) => Effect.Effect<QueuedJobSummary, unknown>;
  readonly artifact: (
    actor: NativeActor,
    id: string,
  ) => Effect.Effect<{ path: string; fileName: string; sha256: string }, unknown>;
  readonly policy: (actor: NativeActor) => Effect.Effect<NativeBackupPolicy, unknown>;
  readonly setPolicy: (
    actor: NativeActor,
    input: unknown,
  ) => Effect.Effect<NativeBackupPolicy, unknown>;
  readonly scheduled: Effect.Effect<QueuedJobSummary | null, unknown>;
  readonly beforeShutdown: Effect.Effect<void, unknown>;
  readonly beforeLock: Effect.Effect<void, unknown>;
  readonly replicationStatus: (actor: NativeActor) => Effect.Effect<number, unknown>;
  readonly verificationSummary: (
    actor: NativeActor,
  ) => Effect.Effect<BackupVerificationSummary, unknown>;
  readonly discard: (actor: NativeActor) => Effect.Effect<void, unknown>;
  readonly clearTransient: Effect.Effect<void>;
  readonly delta: ReturnType<typeof makeDeltaOperations>;
}
export class NativeBackupService extends Context.Service<
  NativeBackupService,
  NativeBackupServiceShape
>()("@pluma/NativeBackupService") {}
const criticalTypes = [
  "PatientRegistered.v1",
  "PatientDemographicsCorrected.v1",
  ...clinicalRecordEventTypes,
];

const canonicalPath = (value: string): string => {
  const absolute = resolve(value);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  return parent === absolute ? absolute : join(canonicalPath(parent), basename(absolute));
};
const inside = (a: string, b: string) => {
  const rel = relative(a, b);
  return rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel));
};

function stampTime(value = Date.now()) {
  return Schema.decodeUnknownSync(DateTimeString)(new Date(value).toISOString());
}

function activeArchiveHolds(vault: Vault): Set<string> {
  const holds = new Set<string>();
  for (const { entity } of listClinicalRecords(vault, "patientDocument")) {
    const hold = entity.archiveGovernance?.legalHold;
    if (!hold || !entity.audioArchive) continue;
    holds.add(
      JSON.stringify([
        vault.vaultId,
        entity.id,
        entity.audioArchive.archiveSha256,
        entity.audioArchive.consentDocumentId,
        vault.blobInfo(entity.audioArchive.consentDocumentId).digest,
        hold.placedAt,
        hold.placedByUserId,
        hold.reason,
      ]),
    );
  }
  return holds;
}

function requirePreservedArchiveHolds(current: Vault, source: ReadonlySet<string>) {
  for (const hold of activeArchiveHolds(current))
    if (!source.has(hold)) throw new ArchiveHoldConflict();
}

function recoveryPolicy(policy: NativeBackupPolicy): NativeBackupPolicy | null {
  if (!policy.clinicalArchive) return policy;
  if (!policy.recoveryRoutine) return null;
  return {
    ...policy,
    ...policy.recoveryRoutine,
    clinicalArchive: null,
    recoveryRoutine: null,
    afterConsultation: false,
    timestamp: null,
  };
}
const backupAuditTypes = [
  "NativeArtifactPublished.v1",
  "NativeArtifactReplicationRequested.v1",
  "NativeArtifactReplicated.v1",
] as const;
type ReplicaRequest = {
  artifactId: string;
  destination: string;
  sha256: string;
  source: string;
  vaultId: string;
  deviceId: string;
  clinicalProfile: NativeBackupPolicy["clinicalArchive"];
  clinicalArchive: boolean;
};
function safeDeviceId(directory: string): bigint | null {
  try {
    return statSync(directory, { bigint: true }).dev;
  } catch {
    return null;
  }
}

function backupPathKey(value: string): string {
  const resolved = resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function summarizeStorageLocality(
  vaultPath: string,
  policy: NativeBackupPolicy,
  privateRecovery: string,
): BackupVerificationSummary["storageLocality"] {
  const vaultDev = safeDeviceId(dirname(vaultPath));
  if (vaultDev === null) {
    return {
      sameFilesystemAsVault: null,
      mirrorsOnSameFilesystemAsVault: 0,
      checkedDestinations: 0,
      physicalDiskSeparationGuaranteed: false,
    };
  }
  const recovery = recoveryPolicy(policy);
  const primaryDir = recovery?.directory ?? privateRecovery;
  const primaryDev = safeDeviceId(primaryDir);
  const sameFilesystemAsVault = primaryDev === null ? null : primaryDev === vaultDev;
  let checkedDestinations = primaryDev === null ? 0 : 1;
  const seen = new Set<string>([backupPathKey(primaryDir)]);
  const mirrorDirs = recovery?.mirrorDirectories ?? [];
  let mirrorsOnSameFilesystemAsVault = 0;
  for (const dir of mirrorDirs) {
    const key = backupPathKey(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    const dev = safeDeviceId(resolve(dir));
    if (dev === null) continue;
    checkedDestinations += 1;
    if (dev === vaultDev) mirrorsOnSameFilesystemAsVault += 1;
  }
  return {
    sameFilesystemAsVault,
    mirrorsOnSameFilesystemAsVault,
    checkedDestinations,
    physicalDiskSeparationGuaranteed: false,
  };
}

interface DiskVerificationTarget {
  readonly path: string;
  readonly sha256: string;
}

function buildVerificationSummarySnapshot(
  vault: Vault,
  vaultPath: string,
  policy: NativeBackupPolicy,
  allowedRoots: readonly string[],
  privateRecovery: string,
): {
  readonly summary: BackupVerificationSummary;
  readonly diskTarget: DiskVerificationTarget | null;
} {
  const allJobs = readNativeJobs(vault).map((state) => state.job);
  const audits = readNativeSystemAudit(vault)
    .filter((entry) => vault.factDeviceId(entry.revision.factId) === vault.deviceId)
    .map((entry) => entry.event);
  const recovery = recoveryPolicy(policy);
  const artifacts = new Map(
    audits.flatMap((event) =>
      event.type === "NativeArtifactPublished.v1"
        ? [[event.data.artifactId, event.data] as const]
        : [],
    ),
  );
  const latestRecoveryBackup = allJobs
    .filter(
      (
        job,
      ): job is QueuedJobSummary & {
        result: Extract<NonNullable<QueuedJobSummary["result"]>, { type: "snapshot" }>;
      } =>
        job.status === "succeeded" &&
        job.type === "vault.snapshot.create" &&
        job.result?.type === "snapshot" &&
        !job.result.clinicalArchive,
    )
    .toSorted(
      (a, b) =>
        (b.result.observedThroughGlobalSeq ?? b.result.checkpoint.throughGlobalSeq) -
          (a.result.observedThroughGlobalSeq ?? a.result.checkpoint.throughGlobalSeq) ||
        (b.completedAt ?? b.createdAt).localeCompare(a.completedAt ?? a.createdAt) ||
        b.id.localeCompare(a.id),
    )[0];

  const allowedKeys = new Set(allowedRoots.map(backupPathKey));
  const allPending = pendingReplicas(vault, policy);
  let diskTarget: DiskVerificationTarget | null = null;
  const lastVerifiedBackup = (() => {
    if (!latestRecoveryBackup) return null;
    const { result } = latestRecoveryBackup;
    const published = artifacts.get(result.artifactId);
    if (published && basename(published.fileName) === published.fileName) {
      const publishedDir = resolve(published.directory);
      const target = resolve(join(publishedDir, published.fileName));
      if (allowedKeys.has(backupPathKey(publishedDir)) && inside(publishedDir, target)) {
        diskTarget = { path: target, sha256: result.sha256 };
      }
    }
    return {
      artifactId: result.artifactId,
      fileName: result.fileName,
      sha256: result.sha256,
      completedAt: latestRecoveryBackup.completedAt ?? latestRecoveryBackup.createdAt,
      throughGlobalSeq: result.checkpoint.throughGlobalSeq,
      verifiedOnDisk: false,
      pendingReplicas: allPending.filter((item) => item.artifactId === result.artifactId).length,
      mirrorDirectoriesCount: (recovery?.mirrorDirectories ?? []).length,
    };
  })();

  const latestRestore = allJobs
    .filter(
      (
        job,
      ): job is QueuedJobSummary & {
        result: Extract<NonNullable<QueuedJobSummary["result"]>, { type: "restore" }>;
      } =>
        job.status === "succeeded" &&
        job.type === "vault.restore.apply" &&
        job.result?.type === "restore",
    )
    .toSorted(
      (a, b) =>
        (b.completedAt ?? b.createdAt).localeCompare(a.completedAt ?? a.createdAt) ||
        b.createdAt.localeCompare(a.createdAt) ||
        b.id.localeCompare(a.id),
    )[0];

  const lastProvenRestore = latestRestore
    ? {
        kind: "live_restore" as const,
        jobId: latestRestore.id,
        completedAt: latestRestore.completedAt ?? latestRestore.createdAt,
        sourceSha256: latestRestore.result.sourceSha256,
        vaultId: latestRestore.result.vaultId,
        previousVaultId: latestRestore.result.previousVaultId,
        safetyFileName: latestRestore.result.safetyFileName,
      }
    : null;

  const latestPreflight = allJobs
    .filter(
      (
        job,
      ): job is QueuedJobSummary & {
        result: Extract<NonNullable<QueuedJobSummary["result"]>, { type: "preflight" }>;
      } =>
        job.status === "succeeded" &&
        job.type === "vault.restore.preflight" &&
        job.result?.type === "preflight",
    )
    .toSorted(
      (a, b) =>
        (b.completedAt ?? b.createdAt).localeCompare(a.completedAt ?? a.createdAt) ||
        b.createdAt.localeCompare(a.createdAt) ||
        b.id.localeCompare(a.id),
    )[0];

  const lastVerifiedPreflight = latestPreflight
    ? {
        jobId: latestPreflight.id,
        completedAt: latestPreflight.completedAt ?? latestPreflight.createdAt,
        sourceSha256: latestPreflight.result.sourceSha256,
        facts: latestPreflight.result.facts,
        projections: latestPreflight.result.projections,
        sameVault: latestPreflight.result.sameVault,
      }
    : null;

  return {
    summary: Schema.decodeUnknownSync(BackupVerificationSummarySchema)({
      lastVerifiedBackup,
      lastProvenRestore,
      lastVerifiedPreflight,
      storageLocality: summarizeStorageLocality(vaultPath, policy, privateRecovery),
    }),
    diskTarget,
  };
}

const replicaCache = new WeakMap<Vault, { sequence: number; requests: ReplicaRequest[] }>();

function pendingReplicas(vault: Vault, policy: NativeBackupPolicy) {
  const sequence = vault.lastFactSequence(backupAuditTypes);
  let cached = replicaCache.get(vault);
  if (!cached || cached.sequence !== sequence) {
    const audits = readNativeSystemAudit(vault)
      .filter((entry) => vault.factDeviceId(entry.revision.factId) === vault.deviceId)
      .map((entry) => entry.event);
    const completed = new Set(
      audits.flatMap((event) =>
        event.type === "NativeArtifactReplicated.v1"
          ? [JSON.stringify([event.data.artifactId, event.data.directory, event.data.sha256])]
          : [],
      ),
    );
    const artifacts = new Map(
      audits.flatMap((event) =>
        event.type === "NativeArtifactPublished.v1"
          ? [[event.data.artifactId, event.data] as const]
          : [],
      ),
    );
    const requests = audits.flatMap((event): ReplicaRequest[] => {
      if (event.type !== "NativeArtifactReplicationRequested.v1") return [];
      const { artifactId, directory: destination, sha256 } = event.data;
      const artifact = artifacts.get(artifactId);
      if (
        !artifact ||
        artifact.sha256 !== sha256 ||
        completed.has(JSON.stringify([artifactId, destination, sha256]))
      )
        return [];
      return [
        {
          artifactId,
          destination,
          sha256,
          source: join(artifact.directory, artifact.fileName),
          vaultId: vault.vaultId,
          deviceId: vault.deviceId,
          clinicalProfile: artifact.clinicalProfile ?? null,
          clinicalArchive: isClinicalArchive(artifact.fileName),
        },
      ];
    });
    cached = { sequence, requests };
    replicaCache.set(vault, cached);
  }
  return cached.requests.filter((item) => {
    const selected = item.clinicalArchive ? policy : recoveryPolicy(policy);
    return (
      selected &&
      archiveProfilesMatch(item.clinicalProfile, selected.clinicalArchive) &&
      item.clinicalArchive === Boolean(selected.clinicalArchive) &&
      (selected.mirrorDirectories ?? []).includes(item.destination)
    );
  });
}

export function makeNativeBackupLayer(path: string, options: { snapshotDirectory?: string } = {}) {
  return Layer.effect(
    NativeBackupService,
    Effect.gen(function* () {
      const lifecycle = yield* VaultLifecycleService,
        jobs = yield* NativeJobsService,
        connections = yield* WebSocketConnectionsService;
      const events = yield* EventBusService;
      const encounterAudio = yield* EncounterAudioService;
      const encounterAi = yield* EncounterAiService;
      const encounterCollaboration = yield* EncounterCollaboration;
      const encounterFocus = yield* EncounterFocusService;
      const directory = resolve(options.snapshotDirectory ?? join(dirname(path), "snapshots"));
      const privateRecovery = resolve(dirname(path), "full-recovery");
      const requireSelectiveDestinations = (policy: NativeBackupPolicy) => {
        if (!policy.clinicalArchive) return;
        const clinicalRoots = [policy.directory, ...(policy.mirrorDirectories ?? [])];
        const fullRoots = [
          privateRecovery,
          ...(policy.recoveryRoutine
            ? [policy.recoveryRoutine.directory, ...policy.recoveryRoutine.mirrorDirectories]
            : []),
        ];
        for (const value of fullRoots) {
          if (inside(canonicalPath(value), canonicalPath(path)))
            throw new AppError(
              "A recuperação operacional precisa ficar fora da pasta ativa do cofre.",
              400,
            );
        }
        for (const value of clinicalRoots) {
          const target = canonicalPath(value);
          const overlaps = fullRoots.some((root) => {
            const recovery = canonicalPath(root);
            return inside(target, recovery) || inside(recovery, target);
          });
          if (overlaps || inside(target, canonicalPath(path)))
            throw new AppError(
              "Separe o arquivo seletivo da pasta do cofre e das cópias completas locais.",
              400,
            );
        }
      };
      const workDirectory = mkdtempSync(join(tmpdir(), `pluma-native-backup-p${process.pid}-`)),
        uploads = new EncryptedRestoreUploads(),
        previews = new Map<string, Preflight>(),
        diskHashCache = new Map<
          string,
          { size: number; mtimeMs: number; ctimeMs: number; sha256: string; matched: boolean }
        >();
      const delta = makeDeltaOperations(
        lifecycle,
        jobs,
        events,
        join(privateRecovery, "deltas"),
        join(privateRecovery, "delta-safety"),
        encounterCollaboration.syncImportedRooms,
      );
      const ownerEpochs = new Map<string, number>();
      let epoch = 0,
        disposed = false;
      const clear = () => {
        epoch++;
        ownerEpochs.clear();
        uploads.clear();
        delta.clear();
        previews.clear();
        if (existsSync(workDirectory))
          for (const name of readdirSync(workDirectory))
            rmSync(join(workDirectory, name), { recursive: true, force: true });
      };
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          disposed = true;
          clear();
          uploads.close();
          delta.close();
          rmSync(workDirectory, { recursive: true, force: true });
        }),
      );

      const access = <A>(actor: NativeActor, work: (vault: Vault, current: NativeActor) => A) =>
        lifecycle.withVault((vault) =>
          Effect.try({ try: () => work(vault, authorize(vault, actor)), catch: (error) => error }),
        );
      const getPolicy = (vault: Vault, actor: NativeActor): NativeBackupPolicy => {
        const saved = getClinicalRecord(vault, "backupPolicy", vault.vaultId)?.entity;
        const lastControl = vault.lastFactType([
          "BackupPolicyChanged.v1",
          "RestoreCompleted.v1",
          "DeviceEnrolled.v1",
        ]);
        const suspended =
          lastControl === "RestoreCompleted.v1" || lastControl === "DeviceEnrolled.v1";
        return Schema.decodeUnknownSync(NativeBackupPolicySchema)({
          enabled: suspended ? false : (saved?.enabled ?? false),
          intervalMinutes: saved?.intervalMinutes ?? 1440,
          intervalEnabled: saved?.intervalEnabled ?? true,
          deduplicate: saved?.deduplicate ?? false,
          clinicalArchive: saved?.clinicalArchive ?? null,
          recoveryRoutine: saved?.recoveryRoutine
            ? {
                ...saved.recoveryRoutine,
                ...(suspended && {
                  enabled: false,
                  directory: privateRecovery,
                  mirrorDirectories: [],
                }),
              }
            : saved?.clinicalArchive
              ? {
                  enabled: false,
                  intervalMinutes: 1440,
                  intervalEnabled: true,
                  dailyAt: null,
                  onClose: false,
                  onLock: false,
                  directory: privateRecovery,
                  mirrorDirectories: [],
                  deduplicate: false,
                  retention: null,
                }
              : null,
          compressionLevel: saved?.compressionLevel ?? 6,
          timestamp: suspended ? null : (saved?.timestamp ?? null),
          onLock: saved?.onLock ?? false,
          afterConsultation: saved?.afterConsultation ?? false,
          onClose: saved?.onClose ?? false,
          dailyAt: saved?.dailyAt ?? null,
          timezone: saved?.timezone ?? "America/Sao_Paulo",
          mirrorDirectories: suspended ? [] : (saved?.mirrorDirectories ?? []),
          retention: saved?.retention ?? null,
          directory: suspended ? directory : (saved?.directory ?? directory),
          ownerUserId: saved?.ownerUserId ?? actor.id,
          ownerName: saved?.ownerName ?? actor.name,
          updatedAt: saved?.updatedAt ?? stampTime(),
        });
      };

      const replicating = new Set<string>();
      let replicaCursor = 0;
      const replicatePending = (actor: NativeActor, artifactId?: string) =>
        Effect.gen(function* () {
          const pending = yield* access(actor, (vault, current) =>
            pendingReplicas(vault, getPolicy(vault, current)).filter(
              (item) => !artifactId || item.artifactId === artifactId,
            ),
          );
          const ordered =
            artifactId || pending.length < 2
              ? pending
              : [
                  ...pending.slice(replicaCursor % pending.length),
                  ...pending.slice(0, replicaCursor % pending.length),
                ];
          if (!artifactId) replicaCursor = (replicaCursor + 4) % Math.max(1, pending.length);
          for (const item of ordered.slice(0, artifactId ? 8 : 4)) {
            const key = JSON.stringify([item.artifactId, item.destination, item.sha256]);
            if (replicating.has(key)) continue;
            replicating.add(key);
            yield* Effect.gen(function* () {
              yield* access(actor, (vault, current) => {
                const policy = getPolicy(vault, current);
                requireSelectiveDestinations(policy);
                if (
                  !pendingReplicas(vault, policy).some(
                    (entry) =>
                      entry.artifactId === item.artifactId &&
                      entry.destination === item.destination &&
                      entry.sha256 === item.sha256,
                  )
                )
                  throw new AppError("Política de replicação alterada.", 409);
              });
              yield* Effect.tryPromise({
                try: (signal) =>
                  replicateBackup(item.source, item.destination, item.sha256, signal),
                catch: (error) => error,
              });
              yield* access(actor, (vault, current) => {
                if (vault.vaultId !== item.vaultId || vault.deviceId !== item.deviceId)
                  throw new AppError("O cofre mudou durante a replicação.", 409);
                vault.appendSystem(
                  prepareSystemAudit(
                    {
                      type: "NativeArtifactReplicated.v1",
                      actor: current,
                      data: {
                        artifactId: item.artifactId,
                        directory: item.destination,
                        sha256: item.sha256,
                      },
                    },
                    newId(),
                  ),
                  nativeSystemAuditReducer,
                );
              });
            }).pipe(
              Effect.catchCause(() => Effect.void),
              Effect.ensuring(
                Effect.sync(() => {
                  replicating.delete(key);
                }),
              ),
            );
          }
          return yield* access(
            actor,
            (vault, current) =>
              pendingReplicas(vault, getPolicy(vault, current)).filter(
                (item) => !artifactId || item.artifactId === artifactId,
              ).length,
          );
        });
      const artifact = (actor: NativeActor, id: string) =>
        access(actor, (vault, current) => {
          const policy = getPolicy(vault, current);
          const artifactLocal = readNativeSystemAudit(vault)
            .map((entry) => entry.event)
            .find(
              (event) =>
                event.type === "NativeArtifactPublished.v1" && event.data.artifactId === id,
            );
          if (
            !artifactLocal ||
            artifactLocal.type !== "NativeArtifactPublished.v1" ||
            ![
              directory,
              privateRecovery,
              resolve(policy.directory),
              ...(policy.recoveryRoutine ? [resolve(policy.recoveryRoutine.directory)] : []),
            ].includes(resolve(artifactLocal.data.directory))
          )
            throw new AppError("Cópia indisponível neste computador.", 404);
          const target = join(artifactLocal.data.directory, artifactLocal.data.fileName);
          if (!existsSync(target) || fileSha256(target) !== artifactLocal.data.sha256)
            throw new AppError("Cópia indisponível ou alterada.", 409);
          return {
            path: target,
            fileName: artifactLocal.data.fileName,
            sha256: artifactLocal.data.sha256,
          };
        });

      const create = (actor: NativeActor, input: unknown, automatic = false) =>
        Effect.gen(function* () {
          const data = yield* Effect.try({
            try: () =>
              Schema.decodeUnknownSync(NativeSnapshotCreateInputSchema, {
                onExcessProperty: "error",
              })(input),
            catch: (error) => error,
          });
          return yield* jobs.enqueue(
            actor,
            "vault.snapshot.create",
            data.requestId,
            { automatic, kind: data.kind ?? null },
            (report) =>
              Effect.gen(function* () {
                yield* report({
                  current: 1,
                  total: 2,
                  message: "Verificando e copiando o cofre criptografado.",
                });
                const {
                  snapshot,
                  deviceId: snapshotDeviceId,
                  policy: snapshotPolicy,
                } = yield* Effect.acquireUseRelease(
                  access(actor, (vault, current) => {
                    const configured = getPolicy(vault, current);
                    requireSelectiveDestinations(configured);
                    const kind =
                      data.kind ??
                      (automatic && configured.clinicalArchive ? "clinical" : "recovery");
                    if (kind === "clinical" && !configured.clinicalArchive)
                      throw new AppError(
                        "Configure o arquivo de prontuários antes de criar uma versão.",
                        409,
                      );
                    const policy =
                      kind === "clinical"
                        ? configured
                        : (recoveryPolicy(configured) ?? {
                            ...configured,
                            directory: privateRecovery,
                            mirrorDirectories: [],
                            clinicalArchive: null,
                            recoveryRoutine: null,
                          });
                    if (automatic && !policy.enabled)
                      throw new AppError("Rotina de backup desativada.", 409);
                    mkdirSync(policy.directory, { recursive: true, mode: 0o700 });
                    requireBackupPublicationSupport(policy.directory);
                    return {
                      prepared: policy.clinicalArchive
                        ? (() => {
                            const previous = readNativeSystemAudit(vault).find(
                              ({ event }) =>
                                event.type === "NativeArtifactPublished.v1" &&
                                event.data.checkpoint.vaultId === vault.vaultId &&
                                event.data.checkpoint.signerDeviceId === vault.deviceId &&
                                event.data.directory === policy.directory &&
                                archiveProfilesMatch(
                                  event.data.clinicalProfile,
                                  policy.clinicalArchive,
                                ) &&
                                isClinicalArchive(event.data.fileName),
                            );
                            const prior =
                              previous?.event.type === "NativeArtifactPublished.v1"
                                ? {
                                    path: join(
                                      previous.event.data.directory,
                                      previous.event.data.fileName,
                                    ),
                                    sha256: previous.event.data.sha256,
                                  }
                                : undefined;
                            if (prior && !existsSync(prior.path))
                              throw new AppError(
                                "A versão anterior do arquivo clínico está ausente. Restaure-a antes de continuar.",
                                409,
                              );
                            return prepareClinicalArchive(
                              vault,
                              policy.directory,
                              policy.clinicalArchive,
                              policy.compressionLevel ?? 6,
                              prior,
                              lifecycle.generationSignal(vault),
                            );
                          })()
                        : prepareSnapshot(vault, workDirectory, policy.directory, {
                            repository: automatic && policy.deduplicate === true,
                          }),
                      deviceId: vault.deviceId,
                      policy,
                    };
                  }),
                  ({ prepared, deviceId, policy }) =>
                    Effect.tryPromise({
                      try: async (signal) => ({
                        snapshot: await prepared.publish(signal),
                        deviceId,
                        policy,
                      }),
                      catch: (error) => error,
                    }),
                  ({ prepared }) => Effect.promise(() => prepared.close()),
                );
                yield* access(actor, (vault, current) => {
                  if (
                    vault.vaultId !== snapshot.checkpoint.vaultId ||
                    vault.deviceId !== snapshotDeviceId
                  )
                    throw new AppError("O cofre mudou durante a criação do backup.", 409);
                  recordArtifact(
                    vault,
                    current,
                    data.requestId,
                    snapshot,
                    snapshotPolicy.mirrorDirectories,
                  );
                });
                const remaining = yield* replicatePending(actor, data.requestId);
                const result = yield* access(actor, (vault, current) => {
                  if (
                    vault.vaultId !== snapshot.checkpoint.vaultId ||
                    vault.deviceId !== snapshotDeviceId
                  )
                    throw new AppError("O cofre mudou durante a criação do backup.", 409);
                  let pruned = 0,
                    retentionWarnings = 0;
                  if (
                    automatic &&
                    remaining === 0 &&
                    !snapshot.clinicalArchive &&
                    snapshotPolicy.retention &&
                    getPolicy(vault, current).updatedAt === snapshotPolicy.updatedAt
                  ) {
                    const older = successfulSnapshots(
                      jobs
                        .recoverInterrupted(vault)
                        .filter(
                          (state) => vault.factDeviceId(state.revision.factId) === vault.deviceId,
                        )
                        .map((state) => state.job),
                    );
                    const pending = new Set(
                      pendingReplicas(vault, snapshotPolicy).map((item) => item.artifactId),
                    );
                    const now = Date.now();
                    const sameProfile = older.filter(
                      (job) =>
                        Boolean(job.result.clinicalArchive) === Boolean(snapshot.clinicalArchive) &&
                        archiveProfilesMatch(job.result.clinicalProfile, snapshot.clinicalProfile),
                    );
                    const keep = retainedSnapshotIds(sameProfile, snapshotPolicy.retention, now);
                    const artifacts = readNativeSystemAudit(vault)
                      .map((entry) => entry.event)
                      .filter((event) => event.type === "NativeArtifactPublished.v1");
                    for (const previous of sameProfile) {
                      if (
                        !previous.result.automatic ||
                        keep.has(previous.id) ||
                        pending.has(previous.result.artifactId)
                      )
                        continue;
                      const olderArtifact = artifacts.find(
                        (entry) => entry.data.artifactId === previous.result.artifactId,
                      );
                      if (
                        !olderArtifact ||
                        olderArtifact.data.directory !== snapshotPolicy.directory ||
                        olderArtifact.data.fileName === basename(snapshot.path)
                      )
                        continue;
                      // Retain externally mirrored versions. Local deletion is opt-in and only
                      // touches previously authenticated automatic artifacts in this directory.
                      const oldPath = join(snapshotPolicy.directory, olderArtifact.data.fileName);
                      try {
                        if (!existsSync(oldPath)) continue;
                        if (fileSha256(oldPath) !== olderArtifact.data.sha256) {
                          retentionWarnings++;
                          continue;
                        }
                        rmSync(oldPath);
                        pruned++;
                      } catch {
                        retentionWarnings++;
                      }
                    }
                  }
                  return Schema.decodeUnknownSync(NativeJobResultSchema)({
                    type: "snapshot",
                    artifactId: data.requestId,
                    fileName: basename(snapshot.path),
                    sha256: snapshot.sha256,
                    checkpoint: snapshot.checkpoint,
                    automatic,
                    repository: snapshot.repository ?? false,
                    clinicalArchive: snapshot.clinicalArchive ?? false,
                    ...(snapshot.clinicalProfile && { clinicalProfile: snapshot.clinicalProfile }),
                    ...(snapshot.observedThroughGlobalSeq !== undefined && {
                      observedThroughGlobalSeq: snapshot.observedThroughGlobalSeq,
                    }),
                    ...(snapshot.unchanged !== undefined && { unchanged: snapshot.unchanged }),
                    replicaDirectories: snapshotPolicy.mirrorDirectories ?? [],
                    pendingReplicas: remaining,
                    pruned,
                    retentionWarnings,
                  });
                });
                yield* report({
                  current: 2,
                  total: 2,
                  message: remaining
                    ? "Cópia local publicada; replicação pendente."
                    : snapshot.unchanged
                      ? "Sem alterações clínicas; versão existente verificada."
                      : "Cópia autenticada e publicada.",
                });
                return result;
              }),
          );
        });
      const preflight = (actor: NativeActor, input: unknown) =>
        Effect.gen(function* () {
          const data = yield* Effect.try({
            try: () =>
              Schema.decodeUnknownSync(NativeRestorePreflightInputSchema, {
                onExcessProperty: "error",
              })(input),
            catch: (error) => error,
          });
          if ([data.uploadId, data.artifactId, data.sourcePath].filter(Boolean).length !== 1)
            return yield* Effect.fail(
              new AppError("Selecione exatamente um arquivo de recuperação.", 400),
            );
          const selectedEpoch = epoch,
            selectedOwnerEpoch = ownerEpochs.get(actor.id) ?? 0;
          const isCurrent = () =>
            !disposed &&
            epoch === selectedEpoch &&
            (ownerEpochs.get(actor.id) ?? 0) === selectedOwnerEpoch;
          return yield* jobs.enqueue(
            actor,
            "vault.restore.preflight",
            data.requestId,
            {
              uploadId: data.uploadId ?? null,
              sourcePath: data.sourcePath ?? null,
              ...(data.artifactId ? { artifactId: data.artifactId } : {}),
            },
            (report) =>
              Effect.gen(function* () {
                yield* report({
                  current: 1,
                  total: 3,
                  message: "Autenticando o arquivo sem gravar conteúdo em claro.",
                });
                const published = data.artifactId ? yield* artifact(actor, data.artifactId) : null;
                const sourcePath = published?.path ?? (data.sourcePath && resolve(data.sourcePath));
                for (const [id, preview] of previews) {
                  if (preview.expiresAt <= Date.now()) {
                    rmSync(dirname(preview.source), { recursive: true, force: true });
                    previews.delete(id);
                  }
                }
                if (previews.size >= 16)
                  return yield* Effect.fail(
                    new AppError("Há muitas prévias pendentes. Descarte as anteriores.", 429),
                  );
                const id = newId();
                const staging = yield* Effect.acquireRelease(
                  Effect.sync(() => mkdtempSync(join(workDirectory, "preflight-"))),
                  (stagingDirectory, exit) =>
                    Effect.sync(() => {
                      if (Exit.isFailure(exit)) {
                        rmSync(stagingDirectory, { recursive: true, force: true });
                        previews.delete(id);
                      }
                    }),
                );
                const { normalized, verified, sourceSha256, sourceHolds } =
                  yield* Effect.tryPromise({
                    try: async (signal) => {
                      let source: Vault | undefined, bytes: Buffer | undefined, digest: string;
                      const expanded = join(staging, "source.plumavault");
                      try {
                        if (!isCurrent()) throw new AppError("Prévia cancelada.", 409);
                        if (data.uploadId) {
                          const uploaded = uploads.read(actor.id, data.uploadId);
                          bytes = uploaded.bytes;
                          digest = (
                            await expandSnapshot(bytes, expanded, {
                              maximumBytes: nativeRestoreUploadMaxBytes,
                              signal,
                            })
                          ).sourceSha256;
                          if (digest !== uploaded.sha256)
                            throw new AppError("A cópia enviada foi alterada.", 409);
                        } else {
                          if (sourcePath && isClinicalArchive(sourcePath))
                            throw new AppError(
                              "Arquivo clínico seletivo não é uma cópia de restauração do cofre.",
                              400,
                            );
                          if (!sourcePath)
                            throw new AppError("Arquivo de recuperação indisponível.", 400);
                          digest = (await expandSnapshot(sourcePath, expanded, { signal }))
                            .sourceSha256;
                          if (published && published.sha256 !== digest)
                            throw new AppError("A cópia publicada foi alterada.", 409);
                        }
                        source = await openVault(expanded, data.passphrase, { readonly: true });
                        source.verifySnapshot();
                        await validateStoredIdentity(source, true);
                        if (signal.aborted || !isCurrent())
                          throw new AppError("Prévia cancelada.", 409);
                        validateNativeGraph(source);
                        const state = source.verify(),
                          manifest = source.verifySnapshot();
                        const copy = source.createVerifiedCopy(staging, {
                          snapshot: true,
                          expectedSnapshotHash: manifest.contentHash,
                        });
                        if (sourcePath && fileSha256(sourcePath) !== digest)
                          throw new AppError("O arquivo mudou durante a verificação.", 409);
                        return {
                          normalized: copy,
                          verified: state,
                          sourceSha256: digest,
                          sourceHolds: activeArchiveHolds(source),
                        };
                      } finally {
                        try {
                          source?.close();
                        } finally {
                          bytes?.fill(0);
                          rmSync(expanded, { force: true });
                        }
                      }
                    },
                    catch: (error) => error,
                  });
                yield* report({
                  current: 2,
                  total: 3,
                  message: "Conferindo histórico, vínculos, documentos e projeções.",
                });
                const result = yield* access(actor, (vault) => {
                  if (!isCurrent()) throw new AppError("Prévia cancelada.", 409);
                  requirePreservedArchiveHolds(vault, sourceHolds);
                  const expiresAt = Date.now() + 20 * 60000;
                  const preview: Preflight = {
                    id,
                    ownerId: actor.id,
                    epoch,
                    source: normalized.path,
                    normalizedSha256: normalized.sha256,
                    sourceSha256,
                    targetStamp: vault.stateStamp(criticalTypes),
                    targetVaultId: vault.vaultId,
                    sourceVaultId: verified.checkpoint.vaultId,
                    expiresAt,
                    consumedBy: null,
                  };
                  previews.set(id, preview);
                  if (data.uploadId) uploads.release(actor.id, data.uploadId);
                  return Schema.decodeUnknownSync(NativeJobResultSchema)({
                    type: "preflight",
                    preflightId: id,
                    sourceSha256,
                    vaultId: verified.checkpoint.vaultId,
                    targetVaultId: vault.vaultId,
                    sameVault: verified.checkpoint.vaultId === vault.vaultId,
                    olderSnapshot:
                      verified.checkpoint.vaultId === vault.vaultId &&
                      verified.facts < vault.verify().facts,
                    facts: verified.facts,
                    projections: verified.projections,
                    checkpoint: verified.checkpoint,
                    expiresAt: stampTime(expiresAt),
                  });
                });
                yield* report({
                  current: 3,
                  total: 3,
                  message: "Prévia concluída. Nenhum registro clínico foi substituído.",
                });
                return result;
              }),
          );
        });
      const apply = (actor: NativeActor, input: unknown) =>
        Effect.gen(function* () {
          const data = yield* Effect.try({
            try: () =>
              Schema.decodeUnknownSync(NativeRestoreApplyInputSchema, {
                onExcessProperty: "error",
              })(input),
            catch: (error) => error,
          });
          const preview = previews.get(data.preflightId);
          if (
            !preview ||
            preview.ownerId !== actor.id ||
            preview.expiresAt <= Date.now() ||
            preview.epoch !== epoch ||
            (preview.consumedBy && preview.consumedBy !== data.requestId)
          )
            return yield* Effect.fail(
              new AppError("Prévia expirada ou já utilizada. Faça uma nova conferência.", 409),
            );
          yield* access(actor, () => undefined);
          preview.consumedBy = data.requestId;
          return yield* jobs.enqueue(
            actor,
            "vault.restore.apply",
            data.requestId,
            { preflightId: preview.id, sourceSha256: preview.sourceSha256 },
            (report) =>
              Effect.gen(function* () {
                yield* report({
                  current: 1,
                  total: 3,
                  message: "Preparando restauração exclusiva e cópia de segurança local.",
                });
                let stagedCopy: SnapshotReceipt | undefined;
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    if (stagedCopy && !existsSync(path + ".restore-journal"))
                      rmSync(stagedCopy.path, { force: true });
                  }),
                );
                const result = yield* lifecycle.replace((held) =>
                  Effect.tryPromise({
                    try: async (signal) => {
                      const current = authorize(held, actor);
                      if (
                        epoch !== preview.epoch ||
                        previews.get(preview.id) !== preview ||
                        Date.now() >= preview.expiresAt ||
                        held.vaultId !== preview.targetVaultId ||
                        held.stateStamp(criticalTypes) !== preview.targetStamp ||
                        fileSha256(preview.source) !== preview.normalizedSha256
                      )
                        throw new AppError(
                          "O cofre mudou desde a prévia. Confira novamente antes de restaurar.",
                          409,
                        );
                      const staged = join(
                        dirname(path),
                        ".restore-next-" + newId() + ".plumavault",
                      );
                      stagedCopy = await restoreVerifiedSnapshot(
                        preview.source,
                        data.passphrase,
                        staged,
                        {
                          sha256: preview.normalizedSha256,
                        },
                      );
                      if (
                        signal.aborted ||
                        disposed ||
                        epoch !== preview.epoch ||
                        previews.get(preview.id) !== preview
                      )
                        throw new AppError("Restauração cancelada.", 409);
                      held.appendSystem(
                        prepareSystemAudit(
                          {
                            type: "RestoreStarted.v1",
                            actor: current,
                            data: {
                              jobId: data.requestId,
                              sourceVaultId: preview.sourceVaultId,
                              sourceSha256: preview.sourceSha256,
                            },
                          },
                          newId(),
                        ),
                        nativeSystemAuditReducer,
                      );
                      mkdirSync(privateRecovery, { recursive: true, mode: 0o700 });
                      const safety = await publishSnapshot(held, workDirectory, privateRecovery, {
                          signal,
                        }),
                        safetyArtifactId = newId();
                      recordArtifact(held, current, safetyArtifactId, safety);
                      const job = readNativeJob(held, data.requestId);
                      if (!job) throw new AppError("Job de restauração indisponível.", 409);
                      const value = Schema.decodeUnknownSync(NativeJobResultSchema)({
                        type: "restore",
                        vaultId: preview.sourceVaultId,
                        previousVaultId: held.vaultId,
                        safetyArtifactId,
                        safetyFileName: basename(safety.path),
                        safetySha256: safety.sha256,
                        sourceSha256: preview.sourceSha256,
                      });
                      return {
                        path: staged,
                        passphrase: data.passphrase,
                        jobId: data.requestId,
                        beforePublish: async (candidate: Vault) => {
                          validateNativeGraph(candidate);
                          requirePreservedArchiveHolds(held, activeArchiveHolds(candidate));
                          if (
                            candidate.readRequest(data.requestId) ||
                            readNativeJob(candidate, data.requestId)
                          )
                            throw new AppError(
                              "Identificador de operação já presente no arquivo selecionado.",
                              409,
                            );
                          const device = candidate.beginSnapshotImport();
                          await prepareImportedIdentity(candidate);
                          candidate.appendSystem(
                            prepareSystemAudit(
                              { type: "DeviceEnrolled.v1", actor: null, data: device },
                              newId(),
                            ),
                            nativeSystemAuditReducer,
                          );

                          candidate.appendSystem(
                            prepareNativeJobEvent(
                              null,
                              "JobContinuedAfterRestore.v1",
                              job.job,
                              job.intentHash,
                              null,
                              newId(),
                            ),
                            nativeVaultReducer,
                          );
                          recordArtifact(candidate, null, safetyArtifactId, safety);
                          candidate.appendSystem(
                            prepareSystemAudit(
                              {
                                type: "RestorePrepared.v1",
                                actor: null,
                                data: {
                                  jobId: data.requestId,
                                  previousVaultId: held.vaultId,
                                  safetyArtifactId,
                                  safetySha256: safety.sha256,
                                  sourceSha256: preview.sourceSha256,
                                },
                              },
                              newId(),
                            ),
                            nativeSystemAuditReducer,
                          );
                          candidate.appendSystem(
                            prepareSystemAudit(
                              {
                                type: "RestoreCompleted.v1",
                                actor: null,
                                data: {
                                  jobId: data.requestId,
                                  previousVaultId: preview.targetVaultId,
                                  safetyArtifactId,
                                  safetySha256: safety.sha256,
                                  sourceSha256: preview.sourceSha256,
                                },
                              },
                              newId(),
                            ),
                            nativeSystemAuditReducer,
                          );
                          return value;
                        },
                      };
                    },
                    catch: (error) => error,
                  }),
                );
                if (preview.sourceVaultId !== preview.targetVaultId)
                  yield* lifecycle
                    .withVault((vault) =>
                      Effect.try(() => {
                        if (vault.vaultId === preview.sourceVaultId) vault.purgeExpiredBlobs();
                      }),
                    )
                    .pipe(Effect.ignore);
                yield* connections.closeAll(1008, "Cofre restaurado. Autentique-se novamente.");
                yield* encounterAudio.clear;
                yield* encounterAi.clear;
                yield* encounterCollaboration.clear;
                yield* encounterFocus.clear;
                yield* Effect.sync(clear);
                yield* report({
                  current: 3,
                  total: 3,
                  message: "Restauração verificada. A cópia anterior permanece preservada.",
                });
                return result;
              }),
          );
        });
      const snapshotCache = new WeakMap<
        Vault,
        { sequence: number; snapshots: QueuedJobSummary[] }
      >();
      function snapshotJobs(vault: Vault) {
        const sequence = vault.lastFactSequence(NativeJobEventTypeSchema.literals);
        const cached = snapshotCache.get(vault);
        if (cached?.sequence === sequence) return cached.snapshots;
        // Reconcile interrupted jobs on the first read of each unlocked vault
        // and after job events. Unrelated clinical writes cannot invalidate this cache.
        const snapshots = jobs
          .recoverInterrupted(vault)
          .filter(
            (state) =>
              state.job.type === "vault.snapshot.create" &&
              vault.factDeviceId(state.revision.factId) === vault.deviceId,
          )
          .map((state) => state.job);
        snapshotCache.set(vault, {
          sequence: vault.lastFactSequence(NativeJobEventTypeSchema.literals),
          snapshots,
        });
        return snapshots;
      }
      const scheduleGate = yield* Semaphore.make(1);
      const schedule = (trigger: "tick" | "close" | "lock") =>
        scheduleGate.withPermits(1)(
          Effect.gen(function* () {
            const selected = yield* lifecycle.withVault((vault) =>
              Effect.try({
                try: () => {
                  const record = getClinicalRecord(vault, "backupPolicy", vault.vaultId);
                  if (!record) return null;
                  const actor = authorize(vault, {
                    id: record.entity.ownerUserId,
                    name: record.entity.ownerName,
                    role: "admin",
                  });
                  const configured = getPolicy(vault, actor);
                  const policies = [
                    configured,
                    ...(configured.clinicalArchive && recoveryPolicy(configured)
                      ? [recoveryPolicy(configured)!]
                      : []),
                  ];
                  const snapshots = snapshotJobs(vault);
                  if (
                    !policies.some(
                      (policy) =>
                        policy.enabled &&
                        (trigger === "tick" ||
                          (trigger === "close" ? policy.onClose : policy.onLock)),
                    )
                  )
                    return null;
                  const pending = snapshots.find(
                    (job) => job.status === "queued" || job.status === "running",
                  );
                  if (pending)
                    return trigger === "tick"
                      ? null
                      : { actor, pending, kind: "recovery" as const };
                  const consultationSequence = vault.lastFactSequence([
                    "ConsultationCompleted.v1",
                    "EncounterDocumentCertified.v1",
                    "EncounterDocumentAmended.v1",
                    "PatientDocumentArchived.v1",
                    "PatientDocumentHistoricalImported.v1",
                    "PatientDocumentHistoricalReassociated.v1",
                    "PatientDocumentRetentionReviewed.v1",
                    "PatientDocumentLegalHoldPlaced.v1",
                    "PatientDocumentLegalHoldReleased.v1",
                    "ArchiveTimestampVerified.v1",
                  ]);
                  const changeSequence = vault.lastFactSequence([
                    ...criticalTypes,
                    "ArchiveTimestampVerified.v1",
                    "UserCreated.v1",
                    "UserRoleChanged.v1",
                    "UserProfileChanged.v1",
                    "UserRemoved.v1",
                    "CredentialCreated.v1",
                    "CredentialChanged.v1",
                    "CredentialRemoved.v1",
                    "PasswordCredentialChanged.v1",
                    "VaultRecoveryChanged.v1",
                    "VaultRecoveryKeyRegenerated.v1",
                  ]);
                  const now = Date.now();
                  const policy = policies.find((candidate) =>
                    backupDue({
                      policy: candidate,
                      jobs: snapshots,
                      consultationSequence,
                      changeSequence,
                      now,
                      trigger,
                    }),
                  );
                  if (!policy) return null;
                  return {
                    actor,
                    pending: null,
                    kind: policy.clinicalArchive ? ("clinical" as const) : ("recovery" as const),
                  };
                },
                catch: (error) => error,
              }),
            );
            if (!selected) return null;
            return {
              actor: selected.actor,
              job:
                selected.pending ??
                (yield* create(selected.actor, { requestId: newId(), kind: selected.kind }, true)),
            };
          }),
        );
      const timestampGate = yield* Semaphore.make(1);
      let timestampRetryAt = 0;
      const timestamp = timestampGate
        .withPermits(1)(
          Effect.gen(function* () {
            if (Date.now() < timestampRetryAt) return;
            const work = yield* lifecycle.withVault((vault) =>
              Effect.try(() => {
                const record = getClinicalRecord(vault, "backupPolicy", vault.vaultId);
                if (!record?.entity.timestamp) return null;
                const actor = authorize(vault, {
                  id: record.entity.ownerUserId,
                  name: record.entity.ownerName,
                  role: "admin",
                });
                const policy = getPolicy(vault, actor);
                if (!policy.timestamp) return null;
                const selection = selectArchiveEvidence(
                  vault,
                  policy.timestamp,
                  policy.timezone ?? "America/Sao_Paulo",
                  Date.now(),
                );
                return (
                  selection && {
                    selection,
                    policy: policy.timestamp,
                    actor,
                    deviceId: vault.deviceId,
                  }
                );
              }),
            );
            if (!work) return;
            timestampRetryAt = Date.now() + 5 * 60_000;
            const evidence = yield* Effect.tryPromise({
              try: (signal) => acquireArchiveEvidence(work.selection, work.policy, signal),
              catch: () =>
                new AppError("Não foi possível verificar o carimbo de tempo configurado.", 503),
            });
            yield* access(work.actor, (vault, actor) => {
              if (
                vault.deviceId !== work.deviceId ||
                JSON.stringify(getPolicy(vault, actor).timestamp) !== JSON.stringify(work.policy)
              )
                return;
              saveArchiveEvidence(vault, actor, evidence);
            });
            timestampRetryAt = 0;
          }),
        )
        .pipe(
          Effect.catchCause(() =>
            Effect.logWarning("Carimbo de tempo pendente; será reavaliado em nova rotina."),
          ),
        );
      const scheduled = Effect.gen(function* () {
        const actor = yield* lifecycle.withVault((vault) =>
          Effect.try({
            try: () => {
              const record = getClinicalRecord(vault, "backupPolicy", vault.vaultId);
              if (!record) return null;
              return authorize(vault, {
                id: record.entity.ownerUserId,
                name: record.entity.ownerName,
                role: "admin",
              });
            },
            catch: (error) => error,
          }),
        );
        if (actor) yield* replicatePending(actor);
        const selected = yield* schedule("tick");
        return selected?.job ?? null;
      });
      const beforeBoundary = (trigger: "close" | "lock") =>
        Effect.gen(function* () {
          if ((yield* lifecycle.status).state !== "unlocked") return;
          // Await an already queued copy, then check whether newer clinical changes
          // still require a final recovery point.
          for (let attempt = 0; attempt < 4; attempt++) {
            const selected = yield* schedule(trigger);
            if (!selected) return;
            const job = yield* jobs.await(selected.actor, selected.job.id);
            if (job.status !== "succeeded")
              throw new AppError("Cópia de encerramento não concluída.", 503);
          }
        });
      const changes = yield* events.subscribe();
      yield* Effect.forkScoped(
        Stream.runForEach(changes, ({ event }) =>
          event.type === "record.changed" &&
          (event.entityType === "consultation" ||
            event.entityType === "patientDocument" ||
            event.entityType === "encounterDocument")
            ? schedule("tick").pipe(
                Effect.catchCause(() => Effect.succeed(null)),
                Effect.asVoid,
              )
            : Effect.void,
        ),
      );
      yield* Effect.forkScoped(
        scheduled.pipe(
          Effect.catchCause(() => Effect.succeed(null)),
          Effect.repeat(Schedule.spaced("1 minute")),
          Effect.delay("1 minute"),
        ),
      );
      yield* Effect.forkScoped(
        timestamp.pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.delay("1 minute")),
      );
      return {
        create,
        preflight,
        apply,
        scheduled,
        beforeShutdown: beforeBoundary("close"),
        beforeLock: beforeBoundary("lock"),
        replicationStatus: (actor) =>
          access(
            actor,
            (vault, current) => pendingReplicas(vault, getPolicy(vault, current)).length,
          ),
        verificationSummary: (actor) =>
          Effect.gen(function* () {
            const { summary, diskTarget } = yield* access(actor, (vault, current) => {
              const policy = getPolicy(vault, current);
              const allowedRoots = [
                directory,
                privateRecovery,
                resolve(policy.directory),
                ...(policy.recoveryRoutine ? [resolve(policy.recoveryRoutine.directory)] : []),
              ];
              return buildVerificationSummarySnapshot(
                vault,
                path,
                policy,
                allowedRoots,
                privateRecovery,
              );
            });
            if (!diskTarget || !summary.lastVerifiedBackup) return summary;
            let verifiedOnDisk = false;
            try {
              const info = statSync(diskTarget.path);
              if (info.isFile()) {
                const cached = diskHashCache.get(diskTarget.path);
                if (
                  cached &&
                  cached.sha256 === diskTarget.sha256 &&
                  cached.size === info.size &&
                  cached.mtimeMs === info.mtimeMs &&
                  cached.ctimeMs === info.ctimeMs
                ) {
                  verifiedOnDisk = cached.matched;
                } else {
                  verifiedOnDisk = fileSha256(diskTarget.path) === diskTarget.sha256;
                  diskHashCache.set(diskTarget.path, {
                    size: info.size,
                    mtimeMs: info.mtimeMs,
                    ctimeMs: info.ctimeMs,
                    sha256: diskTarget.sha256,
                    matched: verifiedOnDisk,
                  });
                }
              }
            } catch {
              diskHashCache.delete(diskTarget.path);
              verifiedOnDisk = false;
            }
            return {
              ...summary,
              lastVerifiedBackup: {
                ...summary.lastVerifiedBackup,
                verifiedOnDisk,
              },
            };
          }),
        upload: (actor, body) =>
          Effect.gen(function* () {
            const current = yield* access(actor, (_vault, authorized) => authorized);
            const uploaded = yield* Effect.tryPromise({
              try: () => uploads.receive(current.id, body),
              catch: (error) => error,
            });
            yield* access(current, () => undefined);
            return uploaded;
          }),
        artifact,
        policy: (actor) => access(actor, (vault, current) => getPolicy(vault, current)),
        setPolicy: (actor, input) =>
          access(actor, (vault, current) =>
            vault.transaction(() => {
              const data = Schema.decodeUnknownSync(NativeBackupPolicyInputSchema, {
                onExcessProperty: "error",
              })(input);
              const prior = getPolicy(vault, current);
              const timezone = data.timezone ?? prior.timezone ?? "America/Sao_Paulo";
              try {
                new Intl.DateTimeFormat("en-US", { timeZone: timezone }).resolvedOptions();
              } catch {
                throw new AppError("Fuso horário inválido.", 400);
              }
              const destinations = normalizeBackupDirectories(
                data.directory ?? prior.directory,
                data.mirrorDirectories ?? prior.mirrorDirectories ?? [],
                path,
              );
              const value = Schema.decodeUnknownSync(NativeBackupPolicySchema)({
                enabled: data.enabled,
                deduplicate: data.deduplicate ?? prior.deduplicate ?? false,
                recoveryRoutine:
                  data.recoveryRoutine === undefined
                    ? (prior.recoveryRoutine ?? null)
                    : data.recoveryRoutine,
                clinicalArchive:
                  data.clinicalArchive === undefined
                    ? (prior.clinicalArchive ?? null)
                    : data.clinicalArchive,
                compressionLevel: data.compressionLevel ?? prior.compressionLevel ?? 6,
                timestamp:
                  data.timestamp === undefined ? (prior.timestamp ?? null) : data.timestamp,
                onLock: data.onLock ?? prior.onLock ?? false,
                intervalEnabled: data.intervalEnabled ?? prior.intervalEnabled ?? true,
                afterConsultation: data.afterConsultation ?? prior.afterConsultation ?? false,
                onClose: data.onClose ?? prior.onClose ?? false,
                dailyAt: data.dailyAt === undefined ? (prior.dailyAt ?? null) : data.dailyAt,
                timezone,
                retention:
                  data.retention === undefined ? (prior.retention ?? null) : data.retention,
                ...destinations,
                intervalMinutes: data.intervalMinutes,
                ownerUserId: current.id,
                ownerName: current.name,
                updatedAt: stampTime(),
              });
              if (value.recoveryRoutine && !value.clinicalArchive)
                throw new AppError(
                  "A rotina operacional separada exige um perfil de prontuários.",
                  400,
                );
              if (value.recoveryRoutine) {
                normalizeBackupDirectories(
                  value.recoveryRoutine.directory,
                  value.recoveryRoutine.mirrorDirectories,
                  path,
                );
                if (
                  value.recoveryRoutine.enabled &&
                  !value.recoveryRoutine.intervalEnabled &&
                  !value.recoveryRoutine.dailyAt &&
                  !value.recoveryRoutine.onClose &&
                  !value.recoveryRoutine.onLock
                )
                  throw new AppError("Selecione uma rotina de recuperação operacional.", 400);
              }
              requireSelectiveDestinations(value);
              const changedDestinations =
                JSON.stringify([
                  prior.directory,
                  prior.mirrorDirectories,
                  prior.clinicalArchive,
                  prior.recoveryRoutine?.directory,
                  prior.recoveryRoutine?.mirrorDirectories,
                ]) !==
                JSON.stringify([
                  value.directory,
                  value.mirrorDirectories,
                  value.clinicalArchive,
                  value.recoveryRoutine?.directory,
                  value.recoveryRoutine?.mirrorDirectories,
                ]);
              if (
                changedDestinations &&
                (replicating.size ||
                  jobs
                    .recoverInterrupted(vault)
                    .some(
                      ({ job }) =>
                        job.type === "vault.snapshot.create" &&
                        (job.status === "queued" || job.status === "running"),
                    ))
              )
                throw new AppError(
                  "Aguarde a cópia em andamento antes de alterar os destinos ou conteúdo.",
                  409,
                );
              if (value.enabled)
                for (const destination of [value.directory, ...(value.mirrorDirectories ?? [])])
                  requireBackupPublicationSupport(destination);
              if (value.recoveryRoutine?.enabled)
                for (const destination of [
                  value.recoveryRoutine.directory,
                  ...value.recoveryRoutine.mirrorDirectories,
                ])
                  requireBackupPublicationSupport(destination);
              if (value.timestamp) validateTimestampPolicy(value.timestamp);
              if (
                value.enabled &&
                value.intervalEnabled === false &&
                !value.afterConsultation &&
                !value.onClose &&
                !value.onLock &&
                !value.dailyAt
              )
                throw new AppError("Selecione pelo menos uma rotina de backup.", 400);
              const saved = new ClinicalContext(vault, current).save(
                "backupPolicy",
                vault.vaultId,
                value,
                data,
                { reason: "Política de cópias de segurança atualizada" },
              );
              vault.setCompressionLevel(value.compressionLevel ?? 6);
              return saved;
            }),
          ),
        discard: (actor) =>
          access(actor, (_vault, current) => {
            ownerEpochs.set(current.id, (ownerEpochs.get(current.id) ?? 0) + 1);
            uploads.discard(current.id);
            for (const [id, preview] of previews)
              if (preview.ownerId === current.id) {
                rmSync(dirname(preview.source), { recursive: true, force: true });
                previews.delete(id);
              }
          }),
        clearTransient: Effect.sync(clear),
        delta,
      } satisfies NativeBackupServiceShape;
    }),
  );
}
