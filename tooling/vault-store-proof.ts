import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  mkdirSync,
} from "node:fs";
import { availableParallelism, cpus, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { canonicalBytes } from "../packages/vault-crypto/src/index";
import {
  createVault,
  openVault,
  publishCheckpoint,
  readCheckpoint,
  publishSnapshot,
  restoreSnapshot,
} from "../packages/vault-store/src/index";
import type { AppendCommand, Vault } from "../packages/vault-store/src/index";
import {
  preparePatientRegistration,
  preparePatientCorrection,
  prepareRecordAccess,
} from "../packages/clinical-facts/src/patient";
import {
  nativePatientReducer,
  readNativePatient,
  readNativeRecordAccess,
  patientIdsByCpf,
  searchNativePatients,
} from "../packages/projections/src/patient";

function leaks(paths: readonly string[], sentinels: readonly string[]): number {
  return paths.reduce((count, path) => {
    const bytes = readFileSync(path);
    return (
      count +
      Number(
        sentinels.some(
          (value) =>
            bytes.includes(Buffer.from(value, "utf8")) ||
            bytes.includes(Buffer.from(value, "utf16le")),
        ),
      )
    );
  }, 0);
}
function files(directory: string): string[] {
  return readdirSync(directory)
    .map((name) => join(directory, name))
    .filter((path) => statSync(path).isFile());
}
function hash(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((value) => value !== "--inject-plaintext"))
    throw new Error("Unsupported proof argument");
  const directory = mkdtempSync(join(tmpdir(), "pluma-health-native-vault-proof-"));
  const path = join(directory, "clinic.plumavault");
  const passphrase = `SYNTHETIC_RECOVERY_${randomUUID()}`;
  const actor = { id: `opaque_actor_${randomUUID()}`, name: "Médica Sintética", role: "clinician" };
  const viewer = { id: `opaque_viewer_${randomUUID()}`, name: "Leitora Sintética", role: "viewer" };
  const demographics = {
    fullName: `SYNTHETIC_PATIENT_João_${randomUUID()}`,
    documentId: "935.411.347-80",
    dateOfBirth: "1990-02-01",
    sexGender: "not_disclosed",
    phone: "+55 11 555-0100",
    email: "synthetic@example.invalid",
    address: "Endereço sintético",
    notes: `SYNTHETIC_NOTE_çã_${randomUUID()}`,
  };
  const searchSentinel = `SYNTHETIC_QUERY_${randomUUID()}`;
  const sentinels = [
    searchSentinel,
    passphrase,
    demographics.fullName,
    demographics.documentId,
    "93541134780",
    demographics.notes,
    actor.id,
    actor.name,
    viewer.id,
    viewer.name,
  ];
  const handles: Vault[] = [];
  let report;
  try {
    const createStart = performance.now();
    const vault = await createVault(path, passphrase);
    handles.push(vault);
    const createMs = performance.now() - createStart;
    const input = { requestId: randomUUID(), demographics };
    const command: AppendCommand = preparePatientRegistration(actor, input);
    assert.throws(() => preparePatientRegistration(viewer, input));
    const commitStart = performance.now();
    const first = vault.append(command, nativePatientReducer);
    const commitMs = performance.now() - commitStart;
    const original = readNativePatient(vault, first.scopeId);
    assert.ok(original);
    assert.equal(original.documentId, "93541134780");
    for (const search of ["JOAO", "935.411.347-80", "555-0100"]) {
      assert.deepEqual(searchNativePatients(vault, { search }), { patients: [original], total: 1 });
    }
    assert.deepEqual(searchNativePatients(vault, { search: searchSentinel }), {
      patients: [],
      total: 0,
    });
    assert.deepEqual(vault.append(command, nativePatientReducer), first);
    assert.throws(() =>
      vault.append(
        preparePatientRegistration(actor, { ...input, requestId: randomUUID() }),
        nativePatientReducer,
      ),
    );
    const rollbackCopy = vault.createVerifiedCopy(directory);
    const prefixAnchor = publishCheckpoint(vault, directory);
    const corrected = { ...demographics, fullName: demographics.fullName + " corrigido" };
    const correction = preparePatientCorrection(actor, original.id, {
      requestId: randomUUID(),
      demographics: corrected,
      expectedRevision: original.revision,
      reason: "Cadastro confirmado pelo paciente",
    });
    vault.append(correction, nativePatientReducer);
    assert.equal(vault.readStream(first.streamId).length, 2);
    assert.deepEqual(patientIdsByCpf(vault, demographics.documentId), [first.streamId]);
    assert.throws(() =>
      vault.append({ ...correction, requestId: randomUUID() }, nativePatientReducer),
    );
    const current = readNativePatient(vault, original.id);
    assert.ok(current);
    const searchResult = searchNativePatients(vault, { search: "corrigido" });
    assert.deepEqual(searchResult, { patients: [current], total: 1 });
    assert.deepEqual(searchNativePatients(vault, { limit: 1, offset: 1 }), {
      patients: [],
      total: 1,
    });
    const noop = preparePatientCorrection(actor, current.id, {
      requestId: randomUUID(),
      demographics: corrected,
      expectedRevision: current.revision,
      reason: "Tentativa sem alteração",
    });
    assert.throws(() => vault.append(noop, nativePatientReducer));
    const forkPath = join(directory, "fork.plumavault");
    copyFileSync(rollbackCopy.path, forkPath, constants.COPYFILE_EXCL);
    const fork = await openVault(forkPath, passphrase);
    handles.push(fork);
    fork.append(
      preparePatientCorrection(actor, original.id, {
        requestId: randomUUID(),
        demographics: { ...corrected, fullName: corrected.fullName + " divergente" },
        expectedRevision: original.revision,
        reason: "Correção concorrente sintética",
      }),
      nativePatientReducer,
    );
    assert.equal(fork.verify().facts, vault.verify().facts);
    assert.throws(() => vault.verifyCheckpoint(fork.verify().checkpoint), /integrity/u);
    fork.close();
    const beforeAccess = canonicalBytes(current);
    const access = vault.append(
      prepareRecordAccess(viewer, {
        requestId: randomUUID(),
        patientId: current.id,
        purpose: "history",
      }),
      nativePatientReducer,
    );
    assert.notEqual(access.streamId, current.id);
    assert.deepEqual(canonicalBytes(readNativePatient(vault, current.id)), beforeAccess);
    assert.equal(readNativeRecordAccess(vault, access.streamId)?.actor.role, "viewer");
    const beforeRebuild = canonicalBytes(vault.readProjection(first.streamId));
    const rebuildStart = performance.now();
    vault.rebuildProjections(nativePatientReducer);
    const rebuildMs = performance.now() - rebuildStart;
    assert.deepEqual(canonicalBytes(vault.readProjection(first.streamId)), beforeRebuild);
    assert.deepEqual(searchNativePatients(vault, { search: "corrigido" }), searchResult);
    await assert.rejects(openVault(path, "WRONG_SYNTHETIC_RECOVERY_PASSPHRASE"));
    let immutableRefusals = 0;
    {
      using raw = new Database(path);
      for (const sql of [
        "UPDATE clinical_facts SET stream_seq=999",
        "DELETE FROM clinical_facts",
        "INSERT OR REPLACE INTO clinical_facts SELECT * FROM clinical_facts",
      ]) {
        assert.throws(() => raw.exec(sql));
        immutableRefusals++;
      }
      assert.throws(() =>
        raw
          .query(
            "INSERT OR REPLACE INTO clinical_facts(global_seq,fact_id,stream_id,stream_seq,scope_id,key_id,device_id,device_seq,content_hash,record) SELECT global_seq,?,?,1,scope_id,key_id,device_id,device_seq+100,content_hash,record FROM clinical_facts LIMIT 1",
          )
          .run(randomUUID(), randomUUID()),
      );
      immutableRefusals++;
      if (args.includes("--inject-plaintext")) {
        raw.exec("CREATE TABLE plaintext_control(value TEXT)");
        raw.query("INSERT INTO plaintext_control VALUES (?)").run(demographics.fullName);
      }
    }
    const beforeCopy = files(directory);
    const walObserved = beforeCopy.includes(path + "-wal");
    const shmObserved = beforeCopy.includes(path + "-shm");
    assert.ok(walObserved && shmObserved);
    const plaintextLeaks = leaks(beforeCopy, sentinels);
    assert.equal(plaintextLeaks, 0, "Plaintext sentinel detected");
    const copyStart = performance.now();
    const copy = vault.createVerifiedCopy(directory);
    const copyMs = performance.now() - copyStart;
    const unlockStart = performance.now();
    const restored = await openVault(copy.path, passphrase, { readonly: true });
    handles.push(restored);
    const unlockMs = performance.now() - unlockStart;
    assert.deepEqual(restored.readStream(first.streamId), vault.readStream(first.streamId));
    assert.deepEqual(restored.readProjection(first.streamId), vault.readProjection(first.streamId));
    assert.equal(hash(copy.path), copy.sha256);
    assert.deepEqual(searchNativePatients(restored, { search: "corrigido" }), searchResult);
    restored.close();
    assert.throws(() => searchNativePatients(restored, { search: "corrigido" }), /closed/u);
    assert.ok(!existsSync(copy.path + "-wal") && !existsSync(copy.path + "-shm"));
    const corrupt = join(directory, "tampered.plumavault");
    copyFileSync(copy.path, corrupt, constants.COPYFILE_EXCL);
    {
      using raw = new Database(corrupt);
      raw.exec("UPDATE encrypted_projections SET record=zeroblob(length(record))");
    }
    await assert.rejects(openVault(corrupt, passphrase));
    assert.equal(hash(copy.path), copy.sha256);
    const brokenIndex = join(directory, "missing-index.plumavault");
    copyFileSync(copy.path, brokenIndex, constants.COPYFILE_EXCL);
    {
      using raw = new Database(brokenIndex);
      raw.exec("DELETE FROM lookup_tokens");
    }
    await assert.rejects(openVault(brokenIndex, passphrase));
    const control = join(directory, "unencrypted-control.sqlite");
    {
      using raw = new Database(control);
      raw.exec("CREATE TABLE control(value TEXT)");
      raw.query("INSERT INTO control VALUES (?)").run(demographics.fullName);
    }
    assert.equal(leaks([control], sentinels), 1);
    rmSync(control);
    const artifacts = files(directory).map((file) => ({
      suffix: file.endsWith("-wal") ? "wal" : file.endsWith("-shm") ? "shm" : "db",
      bytes: statSync(file).size,
    }));
    assert.equal(leaks(files(directory), sentinels), 0);
    const verification = vault.verify();
    const externalAnchor = publishCheckpoint(vault, directory);
    assert.equal(hash(externalAnchor.path), externalAnchor.sha256);
    const prefix = vault.verifyCheckpoint(readCheckpoint(prefixAnchor.path));
    assert.equal(prefix.throughGlobalSeq, 1);
    assert.equal(prefix.currentGlobalSeq, 3);
    const old = await openVault(rollbackCopy.path, passphrase, { readonly: true });
    handles.push(old);
    assert.equal(old.verify().facts, 1);
    old.close();
    await assert.rejects(
      openVault(rollbackCopy.path, passphrase, {
        readonly: true,
        checkpoint: readCheckpoint(externalAnchor.path),
      }),
      /integrity/u,
    );
    assert.equal(hash(rollbackCopy.path), rollbackCopy.sha256);
    assert.throws(
      () => vault.verifyCheckpoint({ ...verification.checkpoint, signature: "A".repeat(86) }),
      /integrity/u,
    );
    assert.equal(leaks([externalAnchor.path, prefixAnchor.path], sentinels), 0);
    await verifySnapshotTransport(vault, directory, passphrase, first.streamId, sentinels);
    report = {
      nativeSnapshotPublished: true,
      nativeSnapshotRestoreEquivalent: true,
      nativeSnapshotOverwriteRefused: true,
      nativeSnapshotWrongKeyRefused: true,
      nativeSnapshotPlaintextAbsent: true,
      nativeSnapshotSourcePreserved: true,
      version: 1,
      scope: "native-vault-foundation-not-clinical-cutover",
      runtime: Bun.version,
      platform: process.platform,
      facts: verification.facts,
      scopes: verification.scopes,
      checkpoint: verification.checkpoint,
      idempotency: true,
      uniqueRefused: true,
      wrongKeyRefused: true,
      immutableRefusals,
      walObserved,
      shmObserved,
      plaintextLeaks: 0,
      plaintextNegativeDetected: true,
      projectionRebuildEquivalent: true,
      snapshotEquivalent: true,
      snapshotSha256: copy.sha256,
      snapshotIndependent: true,
      tamperedRefused: true,
      missingIndexRefused: true,
      patientPermissionRefused: true,
      noOpRefused: true,
      staleCorrectionRefused: true,
      auditSeparate: true,
      patientSearchMatched: true,
      patientSearchFresh: true,
      patientSearchCopyEquivalent: true,
      patientSearchClosedRefused: true,
      externalAnchorPublished: true,
      anchorPrefixAccepted: true,
      rollbackWithoutAnchorAccepted: true,
      rollbackWithAnchorRefused: true,
      checkpointTamperRefused: true,
      checkpointForkRefused: true,
      checkpointArtifactPublic: true,
      externalAnchorSha256: externalAnchor.sha256,
      artifacts,
      observationsMs: {
        create: createMs,
        commit: commitMs,
        rebuild: rebuildMs,
        verifiedCopy: copyMs,
        unlockCopy: unlockMs,
      },
      machine: {
        architecture: process.arch,
        logicalCpus: availableParallelism(),
        cpu: cpus()[0]?.model ?? "unknown",
        memoryBytes: totalmem(),
      },
    };
  } finally {
    for (const handle of handles) handle.close();
    rmSync(directory, { recursive: true, force: true });
  }
  assert.ok(!existsSync(directory));
  console.log(JSON.stringify({ ...report, ownedDirectoryRemoved: true }));
}

void main().catch(() => {
  console.error("Native vault proof refused");
  process.exitCode = 1;
});
async function verifySnapshotTransport(
  vault: Vault,
  directory: string,
  passphrase: string,
  streamId: string,
  sentinels: readonly string[],
): Promise<void> {
  const staging = join(directory, "snapshot-local");
  const destination = join(directory, "snapshot-transport");
  mkdirSync(staging);
  mkdirSync(destination);
  const snapshot = await publishSnapshot(vault, staging, destination);
  assert.equal(hash(snapshot.path), snapshot.sha256);
  assert.deepEqual(readdirSync(staging), []);
  assert.equal(files(destination).length, 1);
  assert.equal(leaks(files(destination), sentinels), 0);
  const target = join(directory, "snapshot-restored.plumavault");
  const receipt = await restoreSnapshot(snapshot.path, passphrase, target, {
    sha256: snapshot.sha256,
    checkpoint: vault.verify().checkpoint,
  });
  assert.equal(receipt.sourceSha256, snapshot.sha256);
  assert.equal(hash(target), receipt.sha256);
  const restored = await openVault(target, passphrase, { readonly: true });
  try {
    assert.deepEqual(restored.verify(), vault.verify());
    assert.deepEqual(restored.readStream(streamId), vault.readStream(streamId));
    assert.deepEqual(restored.readProjection(streamId), vault.readProjection(streamId));
    assert.deepEqual(restored.readSystemState(), vault.readSystemState());
  } finally {
    restored.close();
  }
  await assert.rejects(restoreSnapshot(snapshot.path, passphrase, target));
  assert.equal(hash(target), receipt.sha256);
  const refused = join(directory, "snapshot-refused.plumavault");
  await assert.rejects(restoreSnapshot(snapshot.path, "WRONG_SYNTHETIC_RECOVERY", refused));
  assert.equal(existsSync(refused), false);
  assert.equal(hash(snapshot.path), snapshot.sha256);
  assert.equal(leaks([snapshot.path, target], sentinels), 0);
}
