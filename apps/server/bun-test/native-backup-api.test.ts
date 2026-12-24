import { NativeActorSchema } from "@pluma/contracts/native-patient";
import { plumaEnvironmentResponseSchema } from "@pluma/contracts/environment";
import { VaultLifecycleError } from "@pluma/contracts/vault";
import { makeNativeRuntime } from "@pluma/server-runtime/native-runtime";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import {
  encounterDocumentSchema,
  type EncounterDocument,
} from "@pluma/contracts/clinical/encounter-documents";
import type { PrepareDocumentReview } from "@pluma/contracts/clinical/document-review";
import {
  prepareSyntheticDocument,
  requireReviewableDocument,
  confirmSyntheticDocument,
  readActiveSyntheticEditorScope,
  syntheticReviewWarnings,
} from "../../../quality/fixtures/document-review";
import { NativeBackupService } from "@pluma/server-runtime/native-backup";
import { readNativeJob } from "@pluma/projections/jobs";
import { nativeGraphPolicy } from "@pluma/projections/integrity";
import { openVault, verifyClinicalArchive } from "@pluma/vault-store";
import { prepareTranscriptFinal } from "@pluma/clinical-facts/record";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import { afterEach, expect, test } from "bun:test";
import { Effect, Schedule, Schema } from "effect";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readNativePatient } from "@pluma/projections/patient";
import { VaultManager, vaultMetaPath } from "@pluma/server-runtime/vault-manager";
import { restoreNativeCopy } from "../src/native-maintenance";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

const body = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
afterEach(async () => {
  const results = await Promise.allSettled(fixtures.splice(0).map((entry) => entry.close()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
});
async function fixture() {
  const api = await createNativeHttpFixture();
  fixtures.push(api);
  const session = await (await api.send("/api/session")).json();
  const actor = Schema.decodeUnknownSync(NativeActorSchema)(session.user);
  return { ...api, actor };
}
async function completed(api: Awaited<ReturnType<typeof fixture>>, id: string) {
  return api.runtime.runPromise(
    Effect.gen(function* () {
      return yield* (yield* NativeJobsService).await(api.actor, id);
    }).pipe(
      Effect.retry({
        while: (error) => error instanceof VaultLifecycleError && error.code === "restoring",
        schedule: Schedule.spaced("10 millis"),
      }),
      Effect.timeout("20 seconds"),
    ),
  );
}
async function snapshot(api: Awaited<ReturnType<typeof fixture>>) {
  const response = await api.send("/api/vault/snapshots", "POST", {
    requestId: crypto.randomUUID(),
  });
  expect(response.status).toBe(202);
  const job = await completed(api, (await response.json()).jobId);
  expect(job.status).toBe("succeeded");
  if (job.result?.type !== "snapshot") throw new Error("Synthetic snapshot missing");
  const file = await api.send("/api/vault/snapshots/" + job.result.artifactId + "/file");
  expect(file.status).toBe(200);
  expect(file.headers.get("content-disposition")).toContain(".plumavault");
  expect(file.headers.get("cache-control")).toBe("no-store");
  return { result: job.result, bytes: new Uint8Array(await file.arrayBuffer()) };
}
async function upload(api: Awaited<ReturnType<typeof fixture>>, bytes: Uint8Array<ArrayBuffer>) {
  const response = await fetch(api.origin + "/api/vault/restore/uploads", {
    method: "POST",
    headers: {
      Origin: api.origin,
      Cookie: api.cookie,
      "Content-Type": "application/octet-stream",
    },
    body: bytes,
  });
  expect(response.status).toBe(201);
  return Schema.decodeUnknownSync(Schema.Struct({ uploadId: Schema.String }))(await response.json())
    .uploadId;
}
async function preview(
  api: Awaited<ReturnType<typeof fixture>>,
  source: { uploadId: string } | { artifactId: string },
) {
  const response = await api.send("/api/vault/restore/preflight", "POST", {
    requestId: crypto.randomUUID(),
    ...source,
    passphrase: nativeSyntheticPassphrase,
  });
  expect(response.status).toBe(202);
  const job = await completed(api, (await response.json()).jobId);
  expect(job.status).toBe("succeeded");
  if (job.result?.type !== "preflight") throw new Error("Synthetic preflight missing");
  return job.result;
}

test("native snapshot jobs restore only after bound preflight, safety publication and explicit confirmation", async () => {
  const api = await fixture(),
    first = await api.patient();
  const saved = await snapshot(api);
  const second = await api.patient("52998224725");
  const selected = await preview(api, { artifactId: saved.result.artifactId });
  expect(selected.sameVault).toBe(true);
  expect(selected.olderSnapshot).toBe(true);
  expect((await api.send("/api/patients/" + second.id)).status).toBe(200);
  expect(
    (
      await api.send("/api/vault/restore/apply", "POST", {
        requestId: crypto.randomUUID(),
        preflightId: selected.preflightId,
        passphrase: nativeSyntheticPassphrase,
        confirmation: "WRONG",
      })
    ).status,
  ).toBe(400);
  const applied = await api.send("/api/vault/restore/apply", "POST", {
    requestId: crypto.randomUUID(),
    preflightId: selected.preflightId,
    passphrase: nativeSyntheticPassphrase,
    confirmation: "RESTAURAR",
  });
  expect(applied.status).toBe(202);
  const job = await completed(api, (await applied.json()).jobId);
  expect(job.status).toBe("succeeded");
  if (job.result?.type !== "restore") throw new Error("Synthetic restore result missing");
  const publishedPath = join(api.directory, "published.plumavault");
  const copied = Bun.spawnSync([
    process.execPath,
    "-e",
    'require("node:fs").copyFileSync(process.argv[1], process.argv[2])',
    join(api.directory, "clinic.plumavault"),
    publishedPath,
  ]);
  expect(copied.exitCode).toBe(0);
  const published = await openVault(publishedPath, nativeSyntheticPassphrase);
  try {
    published.validateOnOpen(nativeGraphPolicy, () => {
      throw new Error("A cópia de trabalho restaurada foi publicada sem prova clínica.");
    });
    expect(readNativePatient(published, first.id)?.fullName).toBe(first.fullName);
  } finally {
    published.close();
  }
  expect((await (await api.send("/api/session")).json()).authenticated).toBe(false);
  const login = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { email: api.admin.email, password: api.admin.password },
    "",
  );
  expect(login.status).toBe(200);
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  expect((await api.send("/api/patients/" + first.id, "GET", undefined, cookie)).status).toBe(200);
  expect((await api.send("/api/patients/" + second.id, "GET", undefined, cookie)).status).toBe(404);
  const safety = await api.send(
    "/api/vault/snapshots/" + job.result.safetyArtifactId + "/file",
    "GET",
    undefined,
    cookie,
  );
  expect(safety.status).toBe(200);
  expect(Number(safety.headers.get("content-length"))).toBeGreaterThan(0);
  expect(
    (await (await api.send("/api/vault/backup-policy", "GET", undefined, cookie)).json()).policy
      .enabled,
  ).toBe(false);
  expect(readdirSync(api.directory).some((value) => value.startsWith(".restore-retired-"))).toBe(
    true,
  );
  expect(readdirSync(api.directory).some((value) => value.endsWith(".restore-journal"))).toBe(
    false,
  );
}, 30000);

test("a cross-vault restore removes unexpired audio from the replaced vault", async () => {
  const api = await fixture();
  const source = await fixture();
  const identify = async (app: typeof api) => {
    const response = await app.send("/api/environment");
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(plumaEnvironmentResponseSchema)(await response.json())
      .environment.environmentId;
  };
  const destinationIdentity = await identify(api);
  expect(await identify(source)).not.toBe(destinationIdentity);
  const patient = await api.patient();
  const saved = await snapshot(source);
  const selected = await preview(api, { uploadId: await upload(api, saved.bytes) });
  expect(selected.sameVault).toBe(false);
  const requestId = crypto.randomUUID();
  const audioPath = await api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (lifecycle) =>
      lifecycle.withVault((vault) =>
        Effect.sync(() => {
          const blobId = crypto.randomUUID();
          vault.writeBlob(patient.id, blobId, [Buffer.from("SYNTHETIC_RETIRED_AUDIO")], {
            retentionPolicy: "ephemeral_audio",
            ttlSeconds: 600,
          });
          return [vault.path, vault.vaultId, blobId, "audio"].join(".");
        }),
      ),
    ),
  );
  expect(existsSync(audioPath)).toBe(true);
  const applied = await api.send("/api/vault/restore/apply", "POST", {
    requestId,
    preflightId: selected.preflightId,
    passphrase: nativeSyntheticPassphrase,
    confirmation: "RESTAURAR",
  });
  expect(applied.status).toBe(202);
  const readJob = Effect.flatMap(VaultLifecycleService, (lifecycle) =>
    lifecycle.withVault((vault) => Effect.sync(() => readNativeJob(vault, requestId)?.job)),
  ).pipe(
    Effect.retry({
      while: (error) => error instanceof VaultLifecycleError && error.code === "restoring",
      schedule: Schedule.spaced("20 millis"),
    }),
  );
  const result = await api.runtime.runPromise(
    readJob.pipe(
      Effect.delay("20 millis"),
      Effect.repeat({ until: (job) => job?.status === "succeeded" || job?.status === "failed" }),
      Effect.timeout("15 seconds"),
    ),
  );
  expect(result).toMatchObject({
    status: "succeeded",
    result: { type: "restore", vaultId: selected.vaultId },
  });
  expect(await identify(api)).toBe(destinationIdentity);
  expect(existsSync(audioPath)).toBe(false);
}, 30_000);

test("automatic snapshots, untrusted input rejection and stale preflight invalidation protect active records", async () => {
  const api = await fixture(),
    patient = await api.patient();
  const policy = await api.send("/api/vault/backup-policy", "PATCH", {
    enabled: true,
    intervalMinutes: 5,
  });
  expect(policy.status).toBe(200);
  const scheduled = await api.runtime.runPromise(
    Effect.gen(function* () {
      return yield* (yield* NativeBackupService).scheduled;
    }),
  );
  expect(scheduled).not.toBe(null);
  if (!scheduled) throw new Error("Synthetic scheduled job missing");
  expect((await completed(api, scheduled.id)).status).toBe("succeeded");
  expect(
    await api.runtime.runPromise(
      Effect.gen(function* () {
        return yield* (yield* NativeBackupService).scheduled;
      }),
    ),
  ).toBe(null);

  const bad = await upload(api, Buffer.from("SYNTHETIC_UNTRUSTED_PLAINTEXT_RESTORE_INPUT"));
  const badPreflight = await api.send("/api/vault/restore/preflight", "POST", {
    requestId: crypto.randomUUID(),
    uploadId: bad,
    passphrase: nativeSyntheticPassphrase,
  });
  expect(badPreflight.status).toBe(202);
  expect((await completed(api, (await badPreflight.json()).jobId)).status).toBe("failed");
  expect((await api.send("/api/patients/" + patient.id)).status).toBe(200);
  for (const name of readdirSync(api.directory, { withFileTypes: true }))
    if (name.isFile())
      expect(
        readFileSync(join(api.directory, name.name)).includes(
          Buffer.from("SYNTHETIC_UNTRUSTED_PLAINTEXT_RESTORE_INPUT"),
        ),
      ).toBe(false);

  const saved = await snapshot(api),
    uploadId = await upload(api, saved.bytes),
    selected = await preview(api, { uploadId });
  expect(
    (
      await api.send("/api/appointments", "POST", {
        patientId: patient.id,
        patientName: patient.fullName,
        startsAt: "2026-11-01T12:00:00.000Z",
      })
    ).status,
  ).toBe(201);
  const response = await api.send("/api/vault/restore/apply", "POST", {
    requestId: crypto.randomUUID(),
    preflightId: selected.preflightId,
    passphrase: nativeSyntheticPassphrase,
    confirmation: "RESTAURAR",
  });
  expect(response.status).toBe(202);
  const job = await completed(api, (await response.json()).jobId);
  expect(job.status).toBe("failed");
  expect((await (await api.send("/api/appointments")).json()).appointments).toHaveLength(1);
  expect((await api.send("/api/patients/" + patient.id)).status).toBe(200);
  expect(readdirSync(api.directory).some((value) => value.startsWith(".restore-retired-"))).toBe(
    false,
  );
}, 30000);

test("exported backup after master password rotation and recovery key regeneration restores cleanly into a fresh directory", async () => {
  const api = await fixture();
  const patient = await api.patient("52998224725");
  const rotatedMaster = "SYNTHETIC_ROTATED_HTTP_MASTER_94f1";
  const postRecoveryMaster = "SYNTHETIC_POST_RECOVERY_HTTP_MASTER_82a3";

  const initialRegen = await api.send("/api/vault/recovery-key/regenerate", "POST", {
    currentPassword: nativeSyntheticPassphrase,
  });
  expect(initialRegen.status).toBe(200);
  const oldRecoveryKey = Schema.decodeUnknownSync(Schema.Struct({ recoveryKey: Schema.String }))(
    await initialRegen.json(),
  ).recoveryKey;

  const rotate = await api.send("/api/vault/recovery", "POST", {
    currentPassword: nativeSyntheticPassphrase,
    newPassword: rotatedMaster,
  });
  expect(rotate.status).toBe(200);

  const regen = await api.send("/api/vault/recovery-key/regenerate", "POST", {
    currentPassword: rotatedMaster,
  });
  expect(regen.status).toBe(200);
  const newRecoveryKey = Schema.decodeUnknownSync(Schema.Struct({ recoveryKey: Schema.String }))(
    await regen.json(),
  ).recoveryKey;
  expect(newRecoveryKey).not.toBe(oldRecoveryKey);

  const exported = await snapshot(api);
  const sameDirectory = join(api.directory, "same-directory.plumavault");
  const originalMeta = vaultMetaPath(sameDirectory);
  const originalMetaBefore = readFileSync(originalMeta);
  const sameDirectorySource = join(api.directory, exported.result.fileName);
  writeFileSync(sameDirectorySource, exported.bytes);
  await expect(
    restoreNativeCopy(sameDirectorySource, sameDirectory, { passphrase: rotatedMaster }),
  ).rejects.toThrow("pasta nova");
  expect(existsSync(sameDirectory)).toBe(false);
  expect(readFileSync(originalMeta)).toEqual(originalMetaBefore);
  const cleanDir = mkdtempSync(join(tmpdir(), "pluma-clean-restore-http-"));
  const exportedFile = join(cleanDir, "exported.plumavault");
  const restoredVaultPath = join(cleanDir, "restored.plumavault");
  const restoredManager = new VaultManager(restoredVaultPath);
  try {
    writeFileSync(exportedFile, exported.bytes);
    await expect(
      restoreNativeCopy(exportedFile, restoredVaultPath, { passphrase: nativeSyntheticPassphrase }),
    ).rejects.toThrow();
    const restored = await restoreNativeCopy(exportedFile, restoredVaultPath, {
      passphrase: rotatedMaster,
    });
    expect(restored.ok).toBe(true);
    expect(restored.recoveryKeyPreserved).toBe(true);
    expect(
      readdirSync(cleanDir).some((name) => name.includes(".bak") || name.includes(".tmp")),
    ).toBe(false);

    await expect(
      restoredManager.unlockWithMasterPassword(nativeSyntheticPassphrase),
    ).rejects.toThrow();
    await expect(
      restoredManager.unlockWithRecoveryKey(oldRecoveryKey, postRecoveryMaster),
    ).rejects.toThrow();

    const byNewMaster = await restoredManager.unlockWithMasterPassword(rotatedMaster);
    expect(readNativePatient(byNewMaster.vault, patient.id)?.fullName).toBe(patient.fullName);
    restoredManager.lock();

    const byNewRecovery = await restoredManager.unlockWithRecoveryKey(
      newRecoveryKey,
      postRecoveryMaster,
    );
    expect(readNativePatient(byNewRecovery.vault, patient.id)?.fullName).toBe(patient.fullName);
    restoredManager.lock();
  } finally {
    restoredManager.lock();
    rmSync(cleanDir, { recursive: true, force: true });
  }
}, 40000);

test("offline replica is retried from its original encrypted artifact after reopening", async () => {
  const api = await fixture();
  const destination = join(api.directory, "external");
  const policy = await api.send("/api/vault/backup-policy", "PATCH", {
    enabled: true,
    intervalMinutes: 60,
    intervalEnabled: false,
    onClose: true,
    mirrorDirectories: [destination],
  });
  expect(policy.status).toBe(200);
  await api.patient();
  const saved = await snapshot(api);
  expect(saved.result.pendingReplicas).toBe(1);
  expect(existsSync(destination)).toBe(false);
  const primary = join(api.directory, "snapshots", saved.result.fileName);
  expect(existsSync(primary)).toBe(true);
  await api.runtime.dispose();
  mkdirSync(destination);
  const reopened = makeNativeRuntime(join(api.directory, "clinic.plumavault"));
  try {
    await reopened.runPromise(
      Effect.gen(function* () {
        yield* (yield* VaultLifecycleService).unlock(nativeSyntheticPassphrase);
        const backup = yield* NativeBackupService;
        expect(yield* backup.replicationStatus(api.actor)).toBe(1);
        expect(yield* backup.scheduled).toBe(null);
        expect(yield* backup.replicationStatus(api.actor)).toBe(0);
        const list = yield* (yield* NativeJobsService).list(api.actor, "vault");
        expect(list.filter((job) => job.type === "vault.snapshot.create")).toHaveLength(1);
      }),
    );
    expect(readFileSync(join(destination, saved.result.fileName))).toEqual(readFileSync(primary));
  } finally {
    await reopened.dispose();
  }
}, 30000);

test("consultation completion creates a recovery point and shutdown avoids duplicates", async () => {
  const api = await fixture();
  const patient = await api.patient();
  expect(
    (
      await api.send("/api/vault/backup-policy", "PATCH", {
        enabled: true,
        intervalMinutes: 60,
        intervalEnabled: false,
        afterConsultation: true,
        onClose: true,
      })
    ).status,
  ).toBe(200);
  const runSchedule = () =>
    api.runtime.runPromise(Effect.flatMap(NativeBackupService, (service) => service.scheduled));
  expect(await runSchedule()).toBe(null);
  const started = await api.send("/api/consultations/start", "POST", { patientId: patient.id });
  expect(started.status).toBe(201);
  const encounter = Schema.decodeUnknownSync(consultationOutputSchema)(
    await started.json(),
  ).consultation;
  const updated = await api.send("/api/consultations/" + encounter.id, "PATCH", {
    expectedUpdatedAt: encounter.updatedAt,
    reasonForEncounter: "Sintético",
    assessment: "Sintético",
    plan: "Sintético",
  });
  expect(updated.status).toBe(200);
  const saved = Schema.decodeUnknownSync(consultationOutputSchema)(
    await updated.json(),
  ).consultation;
  expect(
    (
      await api.send("/api/consultations/" + encounter.id + "/complete", "POST", {
        expectedUpdatedAt: saved.updatedAt,
      })
    ).status,
  ).toBe(200);
  const snapshots = () =>
    api.runtime.runPromise(
      Effect.flatMap(NativeJobsService, (jobs) => jobs.list(api.actor, "vault")),
    );
  let job = (await snapshots()).find((item) => item.type === "vault.snapshot.create");
  for (let attempt = 0; !job && attempt < 50; attempt++) {
    await Bun.sleep(100);
    job = (await snapshots()).find((item) => item.type === "vault.snapshot.create");
  }
  if (!job) throw new Error("No backup queued on consultation completion");
  const done = await completed(api, job.id);
  expect(done.status).toBe("succeeded");
  expect(done.result).toMatchObject({ type: "snapshot", automatic: true });
  expect(await runSchedule()).toBe(null);
  const closeBackup = () =>
    api.runtime.runPromise(
      Effect.flatMap(NativeBackupService, (service) => service.beforeShutdown),
    );
  await closeBackup();
  expect((await snapshots()).filter((item) => item.type === "vault.snapshot.create")).toHaveLength(
    1,
  );
  const reopen = await api.send("/api/consultations/" + encounter.id + "/reopen", "POST", {
    expectedUpdatedAt: Schema.decodeUnknownSync(consultationOutputSchema)(
      await (await api.send("/api/consultations/" + encounter.id)).json(),
    ).consultation.updatedAt,
    reason: "Revisão sintética para teste",
  });
  expect(reopen.status).toBe(200);
  await closeBackup();
  expect(
    (await snapshots()).filter(
      (item) => item.type === "vault.snapshot.create" && item.status === "succeeded",
    ),
  ).toHaveLength(2);
  await closeBackup();
  expect((await snapshots()).filter((item) => item.type === "vault.snapshot.create")).toHaveLength(
    2,
  );
}, 30000);

test("selective automatic archive preserves approved versions and amendments, excludes raw transcripts and drafts, and mirrors verifiable objects", async () => {
  const api = await fixture();
  const patient = await api.patient();
  const started = await api.send("/api/consultations/start", "POST", { patientId: patient.id });
  expect(started.status).toBe(201);
  const consultation = Schema.decodeUnknownSync(consultationOutputSchema)(
    await started.json(),
  ).consultation;
  const endpoint = "/api/encounters/" + consultation.id + "/documents";

  const create = await api.send(endpoint, "POST", {
    title: "Relatório",
    contentJson: body("DRAFT_PRIVATE_SENTINEL"),
  });
  expect(create.status).toBe(201);
  const readDocument = Schema.decodeUnknownSync(
    Schema.Struct({ document: encounterDocumentSchema }),
  );
  const draft = readDocument(await create.json()).document;
  const patch = (input: unknown) => api.send(endpoint + "/" + draft.id, "PATCH", input);
  const reviewInput = async (
    record: EncounterDocument,
    operation: "certify" | "amend",
    text: string,
  ): Promise<PrepareDocumentReview> => {
    if (!record.sourceHead) throw new Error("Documento sintético sem revisão de origem.");
    return {
      target: {
        operation,
        id: record.id,
        expectedUpdatedAt: record.updatedAt,
        expectedSourceHead: record.sourceHead,
      },
      editorScope: await readActiveSyntheticEditorScope(
        (path, method, data) => api.send(path, method, data),
        patient.id,
        consultation.id,
      ),
      mode: "clinical_record",
      content: {
        kind: "encounterDocument",
        purpose: { kind: "internal_record" },
        documentKind: record.kind,
        title: record.title,
        templateId: record.templateId,
        contentJson: body(text),
      },
    };
  };
  const approve = async (
    record: EncounterDocument,
    operation: "certify" | "amend",
    text: string,
    reason: string,
  ) => {
    const review = requireReviewableDocument(
      await prepareSyntheticDocument(api.send, await reviewInput(record, operation, text)),
    );
    const warnings = syntheticReviewWarnings(review);
    const result = await confirmSyntheticDocument(api.send, review, {
      requestId: crypto.randomUUID(),
      amendmentReason: reason,
      ...(warnings.length && {
        warningOverride: { acknowledged: true, reviewedWarnings: warnings, reason },
      }),
    });
    if (result.kind !== "encounterDocument")
      throw new Error("Revisão não corresponde ao documento sintético.");
    return result.entity;
  };
  // Direct legacy certification is no longer accepted; use the exact same review as the clients.
  expect(
    (
      await patch({
        expectedUpdatedAt: draft.updatedAt,
        contentJson: body("BYPASS_SENTINEL"),
        approval: { action: "certify", reason: "Revisão clínica final" },
      })
    ).status,
  ).toBe(409);
  const original = await approve(
    draft,
    "certify",
    "APPROVED_ORIGINAL_SENTINEL",
    "Revisão clínica final",
  );
  expect(original.certification?.version).toBe(1);
  expect(
    (await patch({ expectedUpdatedAt: original.updatedAt, contentJson: body("NOT_APPROVED") }))
      .status,
  ).toBe(409);
  expect((await api.send(endpoint + "/" + draft.id, "DELETE", { reason: "Teste" })).status).toBe(
    409,
  );
  const corrected = await approve(
    original,
    "amend",
    "APPROVED_AMENDMENT_SENTINEL",
    "Correção clínica registrada",
  );
  expect(corrected.certification?.version).toBe(2);
  expect(
    (
      await api.send(
        "/api/document-reviews/prepare",
        "POST",
        await reviewInput(original, "amend", "STALE"),
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await api.send(endpoint, "POST", {
        title: "Rascunho não aprovado",
        contentJson: body("UNAPPROVED_SENTINEL"),
      })
    ).status,
  ).toBe(201);
  await api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (lifecycle) =>
      lifecycle.withVault((vault) =>
        Effect.sync(() => {
          vault.append(
            prepareTranscriptFinal(
              api.actor,
              {
                factType: "transcript_final",
                patientId: patient.id,
                encounterId: consultation.id,
                turnId: Schema.decodeUnknownSync(TranscriptTurnId)(crypto.randomUUID()),
                streamId: crypto.randomUUID(),
                sequence: 0,
                text: "RAW_TRANSCRIPT_SENTINEL",
                speaker: "unknown",
                startedAtMs: 0,
                endedAtMs: 1000,
                recordedAt: new Date().toISOString(),
                diarizationReconciled: false,
              },
              crypto.randomUUID(),
            ),
            nativeVaultReducer,
          );
        }),
      ),
    ),
  );
  const attachment = Buffer.from("SYNTHETIC_CLINICAL_ATTACHMENT_çã".repeat(1000));
  const attached = await api.send("/api/patient-documents", "POST", {
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "report",
    title: "Relatório sintético",
    fileName: "synthetic.txt",
    mimeType: "text/plain",
    sizeBytes: attachment.length,
    contentBase64: attachment.toString("base64"),
  });
  expect(attached.status).toBe(201);
  const primary = join(api.directory, "clinical-selective");
  const mirror = join(api.directory, "clinical-mirror");
  mkdirSync(mirror);
  expect(
    (
      await api.send("/api/vault/backup-policy", "PATCH", {
        enabled: true,
        intervalMinutes: 60,
        intervalEnabled: false,
        afterConsultation: true,
        directory: primary,
        mirrorDirectories: [mirror],
        clinicalArchive: { transcripts: false, drafts: false, scheduling: false },
      })
    ).status,
  ).toBe(200);
  const queued = await api.runtime.runPromise(
    Effect.flatMap(NativeBackupService, (service) => service.scheduled),
  );
  if (!queued) throw new Error("Selective archive not queued");
  const done = await completed(api, queued.id);
  expect(done.status).toBe("succeeded");
  if (done.result?.type !== "snapshot") throw new Error("Missing archive");
  expect(done.result.clinicalArchive).toBe(true);
  expect(done.result.pendingReplicas).toBe(0);
  const source = join(primary, done.result.fileName);
  const replica = join(mirror, done.result.fileName);
  expect(readFileSync(replica)).toEqual(readFileSync(source));
  const extracted: string[] = [];
  const chunks: Buffer[] = [];
  const info = await verifyClinicalArchive(replica, nativeSyntheticPassphrase, {
    fact: (data) => extracted.push(data.toString("utf8")),
    blob: (_id, chunk) => chunks.push(Buffer.from(chunk)),
  });
  expect(info.blobs).toBe(1);
  expect(Buffer.concat(chunks).equals(attachment)).toBe(true);
  expect(info.facts).toBeGreaterThan(1);
  const combined = extracted.join("\n");
  expect(combined).toContain("APPROVED_ORIGINAL_SENTINEL");
  expect(combined).toContain("APPROVED_AMENDMENT_SENTINEL");
  expect(combined).not.toContain("DRAFT_PRIVATE_SENTINEL");
  expect(combined).not.toContain("UNAPPROVED_SENTINEL");
  expect(combined).not.toContain("RAW_TRANSCRIPT_SENTINEL");
  expect(combined).not.toContain("NOT_APPROVED");
  expect(combined).not.toContain("BYPASS_SENTINEL");
  expect(combined).not.toContain("STALE");
  const repeatResponse = await api.send("/api/vault/snapshots", "POST", {
    requestId: crypto.randomUUID(),
    kind: "clinical",
  });
  expect(repeatResponse.status).toBe(202);
  const repeat = await completed(api, (await repeatResponse.json()).jobId);
  expect(repeat).toMatchObject({
    status: "succeeded",
    result: {
      type: "snapshot",
      unchanged: true,
      sha256: info.sha256,
      fileName: done.result.fileName,
    },
  });
  expect(readdirSync(primary).filter((name) => name.endsWith(".plumaclinical"))).toHaveLength(1);
  expect(readdirSync(mirror).filter((name) => name.endsWith(".plumaclinical"))).toHaveLength(1);
  await expect(verifyClinicalArchive(replica, "WRONG_SYNTHETIC_PASSPHRASE")).rejects.toThrow();
  const repository = join(mirror, ".pluma-clinical-v1", info.vaultId);
  const object = readdirSync(repository, { recursive: true, withFileTypes: true }).find((entry) =>
    entry.isFile(),
  );
  if (!object) throw new Error("Missing clinical archive object");
  const objectFile = join(object.parentPath, object.name);
  const damaged = readFileSync(objectFile);
  damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
  writeFileSync(objectFile, damaged);
  await expect(verifyClinicalArchive(replica, nativeSyntheticPassphrase)).rejects.toThrow();
  expect((await verifyClinicalArchive(source, nativeSyntheticPassphrase)).sha256).toBe(info.sha256);
  expect((await api.send("/api/vault/snapshots/" + done.result.artifactId + "/file")).status).toBe(
    409,
  );
  const full = await snapshot(api);
  expect(full.result.fileName.endsWith(".plumavault")).toBe(true);
  expect(full.result.pendingReplicas).toBe(0);
  expect(existsSync(join(api.directory, "full-recovery", full.result.fileName))).toBe(true);
  expect(existsSync(join(primary, full.result.fileName))).toBe(false);
  expect(existsSync(join(mirror, full.result.fileName))).toBe(false);
  const preflight = await api.send("/api/vault/restore/preflight", "POST", {
    requestId: crypto.randomUUID(),
    artifactId: done.result.artifactId,
    passphrase: nativeSyntheticPassphrase,
  });
  expect(preflight.status).toBe(202);
  expect((await completed(api, (await preflight.json()).jobId)).status).toBe("failed");
}, 30000);

test("clinical history and full recovery run independently at disjoint destinations", async () => {
  const api = await fixture();
  await api.patient();
  const clinical = join(api.directory, "history");
  const recovery = join(api.directory, "recovery");
  const clinicalMirror = join(api.directory, "history-mirror");
  const recoveryMirror = join(api.directory, "recovery-mirror");
  mkdirSync(clinicalMirror);
  mkdirSync(recoveryMirror);
  const routine = {
    enabled: true,
    intervalMinutes: 60,
    intervalEnabled: true,
    dailyAt: null,
    onClose: false,
    onLock: false,
    directory: recovery,
    mirrorDirectories: [recoveryMirror],
    deduplicate: false,
    retention: null,
  };
  const policy = {
    enabled: true,
    intervalMinutes: 5,
    intervalEnabled: true,
    directory: clinical,
    mirrorDirectories: [clinicalMirror],
    clinicalArchive: { transcripts: false, drafts: false, scheduling: false },
    recoveryRoutine: routine,
  };
  expect(
    (
      await api.send("/api/vault/backup-policy", "PATCH", {
        ...policy,
        recoveryRoutine: { ...routine, directory: clinicalMirror },
      })
    ).status,
  ).toBe(400);
  expect((await api.send("/api/vault/backup-policy", "PATCH", policy)).status).toBe(200);
  const tick = () =>
    api.runtime.runPromise(Effect.flatMap(NativeBackupService, (service) => service.scheduled));
  const first = await tick();
  if (!first) throw new Error("Missing clinical job");
  const saved = await completed(api, first.id);
  if (saved.result?.type !== "snapshot") throw new Error("Missing clinical archive");
  expect(saved.result.clinicalArchive).toBe(true);
  const second = await tick();
  if (!second) throw new Error("Missing recovery job");
  const full = await completed(api, second.id);
  if (full.result?.type !== "snapshot") throw new Error("Missing recovery snapshot");
  expect(full.result.clinicalArchive).toBe(false);
  expect(existsSync(join(recovery, full.result.fileName))).toBe(true);
  expect(existsSync(join(recoveryMirror, full.result.fileName))).toBe(true);
  expect(existsSync(join(clinical, full.result.fileName))).toBe(false);
  expect(existsSync(join(clinicalMirror, saved.result.fileName))).toBe(true);
  expect(await tick()).toBeNull();
  await api.patient("52998224725");
  const response = await api.send("/api/vault/snapshots", "POST", {
    requestId: crypto.randomUUID(),
    kind: "clinical",
  });
  expect(response.status).toBe(202);
  const changed = await completed(api, (await response.json()).jobId);
  if (changed.result?.type !== "snapshot") throw new Error("Missing second clinical archive");
  expect(changed.result.unchanged).toBe(false);
  expect(changed.result.sha256).not.toBe(saved.result.sha256);
  const info = await verifyClinicalArchive(
    join(clinical, changed.result.fileName),
    nativeSyntheticPassphrase,
  );
  expect(info.parent).toBe(saved.result.sha256);
  expect(readdirSync(clinical).filter((name) => name.endsWith(".plumaclinical"))).toHaveLength(2);
  rmSync(join(clinical, changed.result.fileName));
  const missing = await api.send("/api/vault/snapshots", "POST", {
    requestId: crypto.randomUUID(),
    kind: "clinical",
  });
  expect(missing.status).toBe(202);
  expect((await completed(api, (await missing.json()).jobId)).status).toBe("failed");
  expect(readdirSync(clinical).filter((name) => name.endsWith(".plumaclinical"))).toHaveLength(1);
}, 30000);
