import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, ManagedRuntime, Schema } from "effect";
import { prepareNativeJobEvent } from "@pluma/clinical-facts/jobs";
import { preparePatientRegistration } from "@pluma/clinical-facts/patient";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { DateTimeString } from "@pluma/contracts/schema";
import { validateNativeGraph } from "@pluma/projections/integrity";
import { readNativeJob } from "@pluma/projections/jobs";
import { searchNativePatients } from "@pluma/projections/patient";
import { listClinicalRecords } from "@pluma/projections/record";
import { nativeSystemAuditReducer, nativeVaultReducer } from "@pluma/projections/system-audit";
import {
  openVault,
  publishSnapshot,
  repairProjections,
  restoreSnapshot,
  type Vault,
} from "@pluma/vault-store";
import { createInitialLocalAdmin } from "../src/auth/local-auth";
import { prepareImportedIdentity } from "../src/auth/import-policy";
import { makeNativeRuntime } from "../src/native-runtime";
import { ClinicalContext } from "../src/native-clinical/context";
import { NativeBackupService } from "../src/services/native-backup";
import { NativeClinicalRepository } from "../src/services/native-clinical";
import { NativeJobsService } from "../src/services/native-jobs";
import { fileSha256 } from "../src/services/native-vault-files";
import { VaultLifecycleService, makeVaultLifecycleLayer } from "../src/services/vault-lifecycle";

const passphrase = "SYNTHETIC_RECOVERY_DRILL_KEY_8a4c";
const dirs: string[] = [];
const vaults: Vault[] = [];
const runtimes: { dispose: () => Promise<void> }[] = [];

afterEach(async () => {
  for (const vault of vaults.splice(0)) {
    try {
      vault.close();
    } catch {
      /* already closed */
    }
  }
  await Promise.all(runtimes.splice(0).map((rt) => rt.dispose()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function seedSyntheticRecordSet(
  vault: Vault,
  actor: NativeActor,
  patientCount: number,
  tag: string,
) {
  const patientIds: string[] = [];
  const docBlobIds: string[] = [];
  const docBytesByBlobId = new Map<string, Buffer>();

  vault.transaction(() => {
    const context = new ClinicalContext(vault, actor);
    const repo = new NativeClinicalRepository(context);
    for (let i = 0; i < patientCount; i += 1) {
      const reg = vault.append(
        preparePatientRegistration(actor, {
          requestId: crypto.randomUUID(),
          demographics: {
            fullName: `Paciente Drill ${tag} ${i + 1}`,
            documentId: i === 0 ? "93541134780" : i === 1 ? "52998224725" : "11144477735",
            dateOfBirth: "1990-03-15",
            sexGender: "not_disclosed",
          },
        }),
        nativeVaultReducer,
      );
      const patientId = reg.streamId;
      patientIds.push(patientId);

      const encounter = repo.encounters.start({ patientId });
      const labId = crypto.randomUUID();
      context.save(
        "labResult",
        labId,
        {
          id: labId,
          patientId,
          consultationId: encounter.id,
          analyte: "creatinine",
          value: 0.9 + i * 0.1,
          unit: "mg/dL",
          measuredAt: "2026-12-01T10:00:00.000Z",
        },
        null,
        { reason: "Exame sintético do drill" },
      );

      const rxId = crypto.randomUUID();
      const now = context.now();
      context.save(
        "prescription",
        rxId,
        {
          id: rxId,
          patientId,
          consultationId: encounter.id,
          outsideEncounterReason: null,
          medications: [
            {
              medicationName: "Dipirona",
              dosage: "500 mg",
              route: "oral",
              frequency: "6/6h se dor",
              duration: "3 dias",
              quantity: "1 caixa",
              instructions: "Uso oral",
            },
          ],
          notes: `Prescrição sintética ${tag} ${i + 1}`,
          signatureDigital: "symbolic-signature",
          interactionWarnings: [],
          warningAcknowledgementReason: null,
          warningAcknowledgedAt: null,
          createdByUserId: actor.id,
          createdAt: now,
          updatedAt: now,
        },
        null,
        { reason: "Prescrição sintética do drill" },
      );

      const blobId = crypto.randomUUID();
      const payload = Buffer.from(`SYNTHETIC_PDF_BLOB_${tag}_${i + 1}_CONTENT`, "utf8");
      vault.writeBlob(patientId, blobId, [payload]);
      docBlobIds.push(blobId);
      docBytesByBlobId.set(blobId, payload);
      context.save(
        "patientDocument",
        blobId,
        {
          id: blobId,
          patientId,
          consultationId: encounter.id,
          documentType: "other",
          title: `Documento sintético ${tag} ${i + 1}`,
          fileName: `doc-${i + 1}.pdf`,
          mimeType: "application/pdf",
          sizeBytes: payload.byteLength,
          contentBase64: "",
          resultText: "",
          notes: "",
          createdByUserId: actor.id,
          createdAt: now,
          updatedAt: now,
        },
        null,
        { reason: "Anexo durável sintético" },
      );
    }
  });

  return { patientIds, docBlobIds, docBytesByBlobId };
}

test("drill 1: interrupted write mid-transaction and torn WAL leave zero corrupted facts", async () => {
  const dir = tempDir("pluma-drill-wal-");
  const vaultPath = join(dir, "clinic.plumavault");
  const rt = ManagedRuntime.make(makeVaultLifecycleLayer(vaultPath));
  runtimes.push(rt);
  const service = await rt.runPromise(VaultLifecycleService);
  await rt.runPromise(service.create(passphrase));

  const admin = await rt.runPromise(
    service.withVault((vault) =>
      Effect.tryPromise(() =>
        createInitialLocalAdmin(vault, {
          name: "Admin Drill",
          email: "drill1@example.invalid",
          password: "SYNTHETIC_DRILL1_PASSWORD",
        }),
      ),
    ),
  );
  const actor: NativeActor = { id: admin.id, name: admin.name, role: admin.role };

  const baseline = await rt.runPromise(
    service.withVault((vault) =>
      Effect.sync(() => {
        const reg = vault.append(
          preparePatientRegistration(actor, {
            requestId: crypto.randomUUID(),
            demographics: {
              fullName: "Paciente Persistido",
              documentId: "93541134780",
              dateOfBirth: "1991-01-01",
              sexGender: "not_disclosed",
            },
          }),
          nativeVaultReducer,
        );
        expect(() =>
          vault.transaction(() => {
            vault.append(
              preparePatientRegistration(actor, {
                requestId: crypto.randomUUID(),
                demographics: {
                  fullName: "Paciente Abortado",
                  documentId: "52998224725",
                  dateOfBirth: "1992-02-02",
                  sexGender: "not_disclosed",
                },
              }),
              nativeVaultReducer,
            );
            throw new Error("Simulated mid-transaction crash");
          }),
        ).toThrow("Simulated mid-transaction crash");
        return {
          patientId: reg.streamId,
          factHash: reg.head,
          facts: vault.verify().facts,
        };
      }),
    ),
  );
  await rt.dispose();
  const committed = await openVault(vaultPath, passphrase, { readonly: true });
  const expectedFactsAfterLock = committed.verify().facts;
  committed.close();
  expect(expectedFactsAfterLock).toBe(baseline.facts + 1);

  const cloneDir = tempDir("pluma-drill-wal-clone-");
  const clonePath = join(cloneDir, "clinic.plumavault");
  copyFileSync(vaultPath, clonePath);
  // Build a realistic SQLite WAL header (32 bytes, little-endian magic 0x377f0682, pageSize 4096)
  // followed by a truncated partial WAL frame simulating power loss mid-commit.
  const walHeader = Buffer.alloc(32);
  walHeader.writeUInt32BE(0x377f0682, 0);
  walHeader.writeUInt32BE(3007000, 4);
  walHeader.writeUInt32BE(4096, 8);
  walHeader.writeUInt32BE(1, 12);
  walHeader.writeUInt32BE(0x11223344, 16);
  walHeader.writeUInt32BE(0x55667788, 20);
  let s0 = 0;
  let s1 = 0;
  for (let i = 0; i < 24; i += 8) {
    s0 = (s0 + walHeader.readUInt32LE(i) + s1) >>> 0;
    s1 = (s1 + walHeader.readUInt32LE(i + 4) + s0) >>> 0;
  }
  walHeader.writeUInt32BE(s0, 24);
  walHeader.writeUInt32BE(s1, 28);
  const partialFrame = Buffer.alloc(1024, 0xab);
  writeFileSync(clonePath + "-wal", Buffer.concat([walHeader, partialFrame]));

  const reopened = await openVault(clonePath, passphrase, { readonly: true });
  vaults.push(reopened);
  const verified = reopened.verify();
  expect(verified.facts).toBe(expectedFactsAfterLock);
  const patients = searchNativePatients(reopened, { limit: 50, offset: 0 }).patients;
  expect(patients).toHaveLength(1);
  expect(patients[0]?.id).toBe(baseline.patientId);
  expect(patients[0]?.revision.head).toBe(baseline.factHash);
  expect(fileSha256(vaultPath)).toBe(sha256Bytes(readFileSync(vaultPath)));
}, 20000);

test("drill 2: simulated ENOSPC during backup replication leaves active vault and prior snapshot intact", async () => {
  const dir = tempDir("pluma-drill-enospc-");
  const sourceDir = join(dir, "snapshots");
  const mirrorDir = join(dir, "mirror");
  const workDir = join(dir, "work");
  mkdirSync(sourceDir);
  mkdirSync(mirrorDir);
  mkdirSync(workDir);
  const vaultPath = join(dir, "clinic.plumavault");
  const rt = ManagedRuntime.make(makeVaultLifecycleLayer(vaultPath));
  runtimes.push(rt);
  const service = await rt.runPromise(VaultLifecycleService);
  await rt.runPromise(service.create(passphrase));

  const admin = await rt.runPromise(
    service.withVault((vault) =>
      Effect.tryPromise(() =>
        createInitialLocalAdmin(vault, {
          name: "Admin ENOSPC",
          email: "drill2@example.invalid",
          password: "SYNTHETIC_DRILL2_PASSWORD",
        }),
      ),
    ),
  );
  const actor: NativeActor = { id: admin.id, name: admin.name, role: admin.role };

  const snap1 = await rt.runPromise(
    service.withVault((vault) =>
      Effect.tryPromise(() => publishSnapshot(vault, workDir, sourceDir)),
    ),
  );
  const snap1ShaBefore = fileSha256(snap1.path);
  await rt.runPromise(
    service.withVault((vault) =>
      Effect.sync(() => {
        vault.append(
          preparePatientRegistration(actor, {
            requestId: crypto.randomUUID(),
            demographics: {
              fullName: "Paciente Pós Snapshot",
              documentId: "93541134780",
              dateOfBirth: "1993-04-04",
              sexGender: "not_disclosed",
            },
          }),
          nativeVaultReducer,
        );
      }),
    ),
  );
  const snap2 = await rt.runPromise(
    service.withVault((vault) =>
      Effect.tryPromise(() => publishSnapshot(vault, workDir, sourceDir)),
    ),
  );
  await rt.dispose();
  const activeVaultShaBefore = fileSha256(vaultPath);

  // Run the ENOSPC module mock in an isolated subprocess so parallel tests stay unaffected.
  const backupRoutinesPath = join(import.meta.dir, "../src/services/backup-routines.ts");
  const script = `
    import { mock } from "bun:test";
    import * as fsPromises from "node:fs/promises";
    mock.module("node:fs/promises", () => ({
      ...fsPromises,
      copyFile: async (_src: string, dest: string) => {
        await fsPromises.writeFile(dest, Buffer.alloc(4096, 0xfe));
        const err = new Error("No space left on device");
        err.code = "ENOSPC";
        throw err;
      },
    }));
    const { replicateBackup } = await import(${JSON.stringify(backupRoutinesPath)});
    try {
      await replicateBackup(${JSON.stringify(snap2.path)}, ${JSON.stringify(mirrorDir)}, ${JSON.stringify(snap2.sha256)});
      process.exit(2);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOSPC") {
        process.exit(0);
      }
      console.error(error);
      process.exit(3);
    }
  `;
  const proc = Bun.spawnSync([process.execPath, "-e", script], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(proc.exitCode).toBe(0);

  expect(readdirSync(mirrorDir)).toEqual([]);
  expect(fileSha256(vaultPath)).toBe(activeVaultShaBefore);
  expect(fileSha256(snap1.path)).toBe(snap1ShaBefore);
}, 20000);

test("drill 3: durable and ephemeral blob loss fail closed and snapshot restore recovers exact bytes", async () => {
  const dir = tempDir("pluma-drill-blob-");
  const workDir = join(dir, "work");
  const snapDir = join(dir, "snapshots");
  const restoreDir = join(dir, "restored");
  mkdirSync(workDir);
  mkdirSync(snapDir);
  mkdirSync(restoreDir);
  const vaultPath = join(dir, "clinic.plumavault");
  const rt = ManagedRuntime.make(makeVaultLifecycleLayer(vaultPath));
  runtimes.push(rt);
  const service = await rt.runPromise(VaultLifecycleService);
  await rt.runPromise(service.create(passphrase));
  const admin = await rt.runPromise(
    service.withVault((vault) =>
      Effect.tryPromise(() =>
        createInitialLocalAdmin(vault, {
          name: "Admin Blob",
          email: "drill3@example.invalid",
          password: "SYNTHETIC_DRILL3_PASSWORD",
        }),
      ),
    ),
  );
  const actor: NativeActor = { id: admin.id, name: admin.name, role: admin.role };

  const seeded = await rt.runPromise(
    service.withVault((vault) =>
      Effect.sync(() => {
        const result = seedSyntheticRecordSet(vault, actor, 1, "BLOB");
        const audioBlobId = crypto.randomUUID();
        const audioBytes = Buffer.from("SYNTHETIC_EPHEMERAL_PCM_AUDIO_PAYLOAD");
        vault.writeBlob(result.patientIds[0]!, audioBlobId, [audioBytes], {
          retentionPolicy: "ephemeral_audio",
          ttlSeconds: 3600,
        });
        return {
          ...result,
          vaultId: vault.vaultId,
          audioBlobId,
        };
      }),
    ),
  );
  const snap = await rt.runPromise(
    service.withVault((vault) => Effect.tryPromise(() => publishSnapshot(vault, workDir, snapDir))),
  );
  await rt.dispose();

  const corruptedDir = tempDir("pluma-drill-blob-corrupt-");
  const corruptedVaultPath = join(corruptedDir, "clinic.plumavault");
  copyFileSync(vaultPath, corruptedVaultPath);
  const audioSidecarName = `clinic.plumavault.${seeded.vaultId}.${seeded.audioBlobId}.audio`;
  const sourceAudioPath = join(dir, audioSidecarName);
  const corruptAudioPath = join(corruptedDir, audioSidecarName);
  expect(existsSync(sourceAudioPath)).toBe(true);
  copyFileSync(sourceAudioPath, corruptAudioPath);

  // Case A: Ephemeral audio sidecar file deleted on disk -> readBlob fails closed.
  const audioMissingDir = tempDir("pluma-drill-audio-missing-");
  const audioMissingVaultPath = join(audioMissingDir, "clinic.plumavault");
  copyFileSync(vaultPath, audioMissingVaultPath);
  const audioMissingVault = await openVault(audioMissingVaultPath, passphrase, { readonly: true });
  vaults.push(audioMissingVault);
  expect(() => audioMissingVault.readBlob(seeded.audioBlobId)).toThrow();
  audioMissingVault.close();

  // Case B: Durable blob chunk missing from encrypted_blobs -> openVault/verify fails closed with integrity error.
  // Drop and recreate the exact immutability trigger ONLY on the disposable corrupted clone
  // so the schema fingerprint stays identical while simulating missing durable blob chunks.
  const docBlobId = seeded.docBlobIds[0]!;
  const db = new Database(corruptedVaultPath);
  const triggerRow = db
    .query<{ sql: string }, []>(
      "SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='encrypted_blobs_no_delete'",
    )
    .get();
  if (!triggerRow) throw new Error("Missing encrypted_blobs_no_delete trigger");
  db.exec("DROP TRIGGER encrypted_blobs_no_delete");
  db.query("DELETE FROM encrypted_blobs WHERE blob_id = ?").run(docBlobId);
  db.exec(triggerRow.sql);
  db.close();
  // Delete the ephemeral audio sidecar file on disk as well.
  rmSync(corruptAudioPath);

  await expect(openVault(corruptedVaultPath, passphrase, { readonly: true })).rejects.toThrow(
    "integrity",
  );

  const restoredPath = join(restoreDir, "clinic.plumavault");
  await restoreSnapshot(snap.path, passphrase, restoredPath, { sha256: snap.sha256 });
  const restored = await openVault(restoredPath, passphrase, { readonly: true });
  vaults.push(restored);
  restored.verify();
  const restoredBytes = restored.readBlob(docBlobId);
  const expectedBytes = seeded.docBytesByBlobId.get(docBlobId)!;
  expect(new Uint8Array(restoredBytes)).toEqual(new Uint8Array(expectedBytes));
  expect(sha256Bytes(restoredBytes)).toBe(sha256Bytes(expectedBytes));
}, 20000);

test("drill 4 & 5: full snapshot restore measures RPO/RTO and preserves continuity across device re-enrollment", async () => {
  const dir = tempDir("pluma-drill-full-");
  const workDir = join(dir, "work");
  const snapDir = join(dir, "snapshots");
  const targetDir = tempDir("pluma-drill-target-");
  mkdirSync(workDir);
  mkdirSync(snapDir);
  const vaultPath = join(dir, "clinic.plumavault");
  const rt = ManagedRuntime.make(makeVaultLifecycleLayer(vaultPath));
  runtimes.push(rt);
  const service = await rt.runPromise(VaultLifecycleService);
  await rt.runPromise(service.create(passphrase));
  const admin = await rt.runPromise(
    service.withVault((vault) =>
      Effect.tryPromise(() =>
        createInitialLocalAdmin(vault, {
          name: "Admin Full Drill",
          email: "drill4@example.invalid",
          password: "SYNTHETIC_DRILL4_PASSWORD",
        }),
      ),
    ),
  );
  const actor: NativeActor = { id: admin.id, name: admin.name, role: admin.role };

  const seeded = await rt.runPromise(
    service.withVault((vault) =>
      Effect.sync(() => seedSyntheticRecordSet(vault, actor, 2, "FULL")),
    ),
  );
  const snap = await rt.runPromise(
    service.withVault((vault) => Effect.tryPromise(() => publishSnapshot(vault, workDir, snapDir))),
  );
  const postFacts = await rt.runPromise(
    service.withVault((vault) =>
      Effect.sync(() => {
        vault.append(
          preparePatientRegistration(actor, {
            requestId: crypto.randomUUID(),
            demographics: {
              fullName: "Paciente Depois Do Snapshot",
              documentId: "11144477735",
              dateOfBirth: "1995-07-07",
              sexGender: "not_disclosed",
            },
          }),
          nativeVaultReducer,
        );
        return vault.verify().facts;
      }),
    ),
  );
  await rt.dispose();

  const restoredPath = join(targetDir, "clinic.plumavault");
  const start = performance.now();
  await restoreSnapshot(snap.path, passphrase, restoredPath, { sha256: snap.sha256 });
  const restored = await openVault(restoredPath, passphrase);
  vaults.push(restored);
  const verifiedBeforeUpgrade = restored.verify();
  const rtoMs = Math.round((performance.now() - start) * 100) / 100;

  const patients = searchNativePatients(restored, { limit: 50, offset: 0 }).patients;
  const consultations = listClinicalRecords(restored, "consultation");
  const prescriptions = listClinicalRecords(restored, "prescription");
  const labResults = listClinicalRecords(restored, "labResult");
  const patientDocuments = listClinicalRecords(restored, "patientDocument");
  const recordCounts = {
    patients: patients.length,
    consultations: consultations.length,
    prescriptions: prescriptions.length,
    labResults: labResults.length,
    patientDocuments: patientDocuments.length,
  };
  expect(recordCounts).toEqual({
    patients: 2,
    consultations: 2,
    prescriptions: 2,
    labResults: 2,
    patientDocuments: 2,
  });
  for (const blobId of seeded.docBlobIds) {
    const expected = seeded.docBytesByBlobId.get(blobId)!;
    const actual = restored.readBlob(blobId);
    expect(sha256Bytes(actual)).toBe(sha256Bytes(expected));
  }
  const rpoFactsAfterCheckpoint = postFacts - verifiedBeforeUpgrade.facts;
  expect(rpoFactsAfterCheckpoint).toBe(1);

  console.log(
    JSON.stringify({
      scenario: "full_snapshot_restore",
      rpoFactsAfterCheckpoint,
      rtoMs,
      recordCounts,
      blobSha256Match: true,
    }),
  );

  // Drill 5: reopen / device re-enrollment upgrade continuity preserves all facts, projections, and hashes.
  const device = restored.beginSnapshotImport();
  await prepareImportedIdentity(restored);
  restored.appendSystem(
    prepareSystemAudit(
      { type: "DeviceEnrolled.v1", actor: null, data: device },
      crypto.randomUUID(),
    ),
    nativeSystemAuditReducer,
  );
  validateNativeGraph(restored);
  const verifiedAfterUpgrade = restored.verify();
  expect(verifiedAfterUpgrade.facts).toBeGreaterThan(verifiedBeforeUpgrade.facts);
  expect(verifiedAfterUpgrade.checkpoint.signerDeviceId).toBe(device.deviceId);
  restored.close();
  await repairProjections(restoredPath, passphrase, nativeVaultReducer);

  const reopened = await openVault(restoredPath, passphrase, { readonly: true });
  vaults.push(reopened);
  validateNativeGraph(reopened);
  expect(reopened.verify().checkpoint.signerDeviceId).toBe(device.deviceId);
  expect(searchNativePatients(reopened, { limit: 50, offset: 0 }).patients).toHaveLength(2);
  expect(listClinicalRecords(reopened, "prescription")).toHaveLength(2);
  expect(listClinicalRecords(reopened, "labResult")).toHaveLength(2);
  for (const blobId of seeded.docBlobIds) {
    const expected = seeded.docBytesByBlobId.get(blobId)!;
    expect(sha256Bytes(reopened.readBlob(blobId))).toBe(sha256Bytes(expected));
  }
}, 25000);

test("verificationSummary reads full history past 100 jobs, distinguishes preflight from live restore, and reports storage locality honestly", async () => {
  const dir = tempDir("pluma-drill-summary-");
  const backupDir = join(dir, "backups");
  const mirrorDir = join(dir, "mirror");
  const vaultPath = join(dir, "clinic.plumavault");
  mkdirSync(backupDir);
  mkdirSync(mirrorDir);
  const runtime = makeNativeRuntime(vaultPath, { snapshotDirectory: backupDir });
  runtimes.push(runtime);

  const lifecycle = await runtime.runPromise(VaultLifecycleService);
  await runtime.runPromise(lifecycle.create(passphrase));
  const admin = await runtime.runPromise(
    lifecycle.withVault((vault) =>
      Effect.tryPromise(() =>
        createInitialLocalAdmin(vault, {
          name: "Admin Summary",
          email: "summary@example.invalid",
          password: "SYNTHETIC_SUMMARY_PASSWORD",
        }),
      ),
    ),
  );
  const actor: NativeActor = { id: admin.id, name: admin.name, role: admin.role };

  const backupService = await runtime.runPromise(NativeBackupService);
  const jobsService = await runtime.runPromise(NativeJobsService);

  await runtime.runPromise(
    backupService.setPolicy(actor, {
      enabled: false,
      intervalMinutes: 1440,
      directory: backupDir,
      mirrorDirectories: [mirrorDir],
    }),
  );

  // Create one real verified recovery snapshot.
  const snapJob = await runtime.runPromise(
    backupService.create(actor, { requestId: crypto.randomUUID(), kind: "recovery" }),
  );
  const doneSnap = await runtime.runPromise(jobsService.await(actor, snapJob.id));
  expect(doneSnap.status).toBe("succeeded");
  if (doneSnap.result?.type !== "snapshot") throw new Error("Expected snapshot result");

  // Seed 105 newer synthetic non-snapshot job records so the real snapshot falls past the 100-item UI slice.
  await runtime.runPromise(
    lifecycle.withVault((vault) =>
      Effect.sync(() => {
        const futureBase = Date.now() + 60_000;
        for (let i = 0; i < 105; i += 1) {
          const id = crypto.randomUUID();
          const at = Schema.decodeUnknownSync(DateTimeString)(
            new Date(futureBase + i * 1000).toISOString(),
          );
          vault.appendSystem(
            prepareNativeJobEvent(
              actor,
              "JobQueued.v1",
              {
                id,
                type: "encounter.proposals",
                status: "queued",
                createdAt: at,
                startedAt: null,
                completedAt: null,
                progress: null,
                result: null,
              },
              "A".repeat(43),
              null,
              id,
            ),
            nativeVaultReducer,
          );
          const queued = readNativeJob(vault, id)!;
          vault.append(
            prepareNativeJobEvent(
              null,
              "JobStarted.v1",
              {
                ...queued.job,
                status: "running",
                startedAt: at,
              },
              "A".repeat(43),
              queued,
              crypto.randomUUID(),
            ),
            nativeVaultReducer,
          );
          const running = readNativeJob(vault, id)!;
          vault.append(
            prepareNativeJobEvent(
              null,
              "JobSucceeded.v1",
              {
                ...running.job,
                status: "succeeded",
                completedAt: at,
                result: { type: "proposals" },
              },
              "A".repeat(43),
              running,
              crypto.randomUUID(),
            ),
            nativeVaultReducer,
          );
        }
      }),
    ),
  );

  // Run a preflight (isolated, must NOT set lastProvenRestore).
  const preflightJob = await runtime.runPromise(
    backupService.preflight(actor, {
      requestId: crypto.randomUUID(),
      artifactId: doneSnap.result.artifactId,
      passphrase,
    }),
  );
  const donePreflight = await runtime.runPromise(jobsService.await(actor, preflightJob.id));
  expect(donePreflight.status).toBe("succeeded");
  if (donePreflight.result?.type !== "preflight") throw new Error("Expected preflight result");

  const afterPreflight = await runtime.runPromise(backupService.verificationSummary(actor));
  expect(afterPreflight.lastVerifiedBackup).not.toBeNull();
  expect(afterPreflight.lastVerifiedBackup?.artifactId).toBe(doneSnap.result.artifactId);
  expect(afterPreflight.lastVerifiedBackup?.verifiedOnDisk).toBe(true);
  expect(afterPreflight.lastVerifiedBackup?.mirrorDirectoriesCount).toBe(1);
  expect(afterPreflight.lastVerifiedPreflight?.jobId).toBe(donePreflight.id);
  expect(afterPreflight.lastProvenRestore).toBeNull();
  expect(afterPreflight.storageLocality).toEqual({
    sameFilesystemAsVault: true,
    mirrorsOnSameFilesystemAsVault: 1,
    checkedDestinations: 2,
    physicalDiskSeparationGuaranteed: false,
  });

  // Delete the snapshot file from disk and confirm verifiedOnDisk flips to false.
  const snapFilePath = join(backupDir, doneSnap.result.fileName);
  const savedSnapBytes = readFileSync(snapFilePath);
  rmSync(snapFilePath);
  const missingFileSummary = await runtime.runPromise(backupService.verificationSummary(actor));
  expect(missingFileSummary.lastVerifiedBackup?.verifiedOnDisk).toBe(false);
  writeFileSync(snapFilePath, savedSnapBytes);

  // Now apply the verified preflight and verify lastProvenRestore is recorded with kind "live_restore".
  const applyJob = await runtime.runPromise(
    backupService.apply(actor, {
      requestId: crypto.randomUUID(),
      preflightId: donePreflight.result.preflightId,
      passphrase,
      confirmation: "RESTAURAR",
    }),
  );
  const doneApply = await runtime.runPromise(jobsService.await(actor, applyJob.id));
  expect(doneApply.status).toBe("succeeded");
  if (doneApply.result?.type !== "restore") throw new Error("Expected restore result");

  const afterRestore = await runtime.runPromise(backupService.verificationSummary(actor));
  expect(afterRestore.lastProvenRestore).toEqual({
    kind: "live_restore",
    jobId: doneApply.id,
    completedAt: doneApply.completedAt ?? doneApply.createdAt,
    sourceSha256: doneApply.result.sourceSha256,
    vaultId: doneApply.result.vaultId,
    previousVaultId: doneApply.result.previousVaultId,
    safetyFileName: doneApply.result.safetyFileName,
  });
  expect(afterRestore.storageLocality.physicalDiskSeparationGuaranteed).toBe(false);
}, 30000);
