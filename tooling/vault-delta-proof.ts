import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { NativeActorSchema } from "@medsuite/contracts/native-patient";
import { consultationOutputSchema } from "@medsuite/contracts/consultation";
import { clinicalRevisionListOutputSchema } from "@medsuite/contracts/revision";
import {
  DeltaApplyResultSchema,
  DeltaConflictReviewSchema,
  DeltaPreflightResultSchema,
  DeltaResolveResultSchema,
} from "@medsuite/contracts/vault-delta";
import { auditEventListOutputSchema } from "@medsuite/contracts/audit";
import { YjsSnapshotCommit } from "@medsuite/contracts/realtime/yjs-sync";
import { verifyApiKey } from "../packages/server-runtime/src/native-clinical/workspace-ops";
import { NativeJobsService } from "../packages/server-runtime/src/services/native-jobs";
import { VaultLifecycleService } from "../packages/server-runtime/src/services/vault-lifecycle";
import {
  createNativeHttpFixture,
  readEncounterSocketStateSize,
  openSyntheticNote,
  nativeSyntheticPassphrase,
} from "../apps/server/bun-test/native-http-helpers";
import {
  inspectDelta,
  openVault,
  publishSnapshot,
  restoreSnapshot,
  VaultError,
} from "../packages/vault-store/src/index";
import type { Vault } from "../packages/vault-store/src/index";
import {
  readNativeSystemAudit,
  nativeVaultReducer,
} from "../packages/projections/src/system-audit";

type Host = Awaited<ReturnType<typeof createNativeHttpFixture>>;
const deltaPath = "/api/vault/deltas";
const decode = Schema.decodeUnknownSync;
const Id = Schema.Struct({ jobId: Schema.String });
const masterNote = "SYNTHETIC_BASE_NOTE_çã";
const marks = ["SYNTHETIC_DELTA_ALPHA_çã", "SYNTHETIC_DELTA_BETA_çã", "SYNTHETIC_DELTA_GAMMA_çã"];
const snapshotFiller = "x".repeat(1100 * 1024);
const authorities = (api: Host) =>
  api
    .send("/api/session")
    .then(
      async (response) =>
        decode(Schema.Struct({ user: NativeActorSchema }))(await response.json()).user,
    );

function withVault<T>(api: Host, read: (vault: Vault) => T | Promise<T>) {
  return api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (service) =>
      service.withVault((vault) => Effect.promise(async () => read(vault))),
    ),
  );
}

function deviceSeq(vault: Vault): number {
  let seq = 0;
  vault.visitFacts((fact) => {
    if (fact.header.deviceId !== vault.deviceId) return undefined;
    seq = fact.header.deviceSeq;
    return false;
  }, "newest");
  return seq;
}

async function json<T>(response: Response, status: number, schema: Schema.Decoder<T>) {
  assert.equal(response.status, status, new URL(response.url).pathname);
  return decode(schema)(await response.json());
}

async function receive(api: Host, bytes: Uint8Array<ArrayBuffer>) {
  const response = await fetch(api.origin + deltaPath + "/uploads", {
    method: "POST",
    headers: { Origin: api.origin, Cookie: api.cookie, "Content-Type": "application/octet-stream" },
    body: bytes,
  });
  return json(response, 201, Schema.Struct({ uploadId: Schema.String }));
}

async function completed(api: Host, queued: Response) {
  const { jobId } = await json(queued, 202, Id);
  const actor = await authorities(api);
  const job = await api.runtime.runPromise(
    Effect.flatMap(NativeJobsService, (jobs) => jobs.await(actor, jobId)).pipe(
      Effect.timeout("15 seconds"),
    ),
  );
  const fetched = await api.send(deltaPath + "/jobs/" + jobId);
  assert.equal(fetched.status, 200);
  assert.deepEqual(await fetched.json(), { job });
  return job;
}

async function download(api: Host, fromDeviceSeq?: number, throughDeviceSeq?: number) {
  const response = await api.send(deltaPath + "/export", "POST", {
    fromDeviceSeq,
    throughDeviceSeq,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  assert.equal(response.headers.get("x-content-sha256"), sha256);
  assert.equal(
    response.headers.get("content-disposition"),
    `attachment; filename="${sha256}.pepdelta"`,
  );
  return bytes;
}

async function preview(api: Host, bytes: Uint8Array<ArrayBuffer>) {
  const upload = await receive(api, bytes);
  const queued = await api.send(deltaPath + "/preflight", "POST", {
    requestId: crypto.randomUUID(),
    ...upload,
  });
  const job = await completed(api, queued);
  assert.equal(job.status, "succeeded");
  return decode(DeltaPreflightResultSchema)(job.result);
}

async function apply(api: Host, ready: Schema.Schema.Type<typeof DeltaPreflightResultSchema>) {
  const body = {
    requestId: crypto.randomUUID(),
    preflightId: ready.preflightId,
    sourceSha256: ready.sourceSha256,
    confirmation: "APLICAR",
  };
  const result = await completed(api, await api.send(deltaPath + "/apply", "POST", body));
  assert.equal(result.status, "succeeded");
  const retry = await json(await api.send(deltaPath + "/apply", "POST", body), 202, Id);
  assert.equal(retry.jobId, body.requestId);
  return decode(DeltaApplyResultSchema)(result.result);
}

async function commitNote(
  api: Host,
  encounterId: string,
  revisionTime: string,
  text: string,
  payloadKey?: string,
) {
  const actor = await authorities(api);
  const note = await openSyntheticNote(api.runtime, actor, encounterId);
  try {
    await note.append(text, payloadKey ? { key: payloadKey, value: snapshotFiller } : undefined);
    return await json(
      await api.send("/api/encounters/" + encounterId + "/yjs/snapshot", "POST", {
        expectedUpdatedAt: revisionTime,
      }),
      201,
      YjsSnapshotCommit,
    );
  } finally {
    await note.close();
  }
}

async function readNote(api: Host, encounterId: string) {
  const note = await openSyntheticNote(api.runtime, await authorities(api), encounterId);
  try {
    return note.text();
  } finally {
    await note.close();
  }
}

async function assertLargeMergedNote(api: Host, encounterId: string, expectedText: string) {
  const note = await openSyntheticNote(api.runtime, await authorities(api), encounterId);
  try {
    assert.equal(note.text(), expectedText);
    assert.ok(note.stateBytes > 2 * 1024 * 1024);
    assert.equal(note.payload("alpha"), snapshotFiller);
    assert.equal(note.payload("beta"), snapshotFiller);
  } finally {
    await note.close();
  }
}

function cli<T>(passphrase: string, schema: Schema.Decoder<T>, ...args: string[]) {
  const stdin = Buffer.from(JSON.stringify({ passphrase }));
  try {
    const run = Bun.spawnSync([process.execPath, "run", "vault:delta", ...args], { stdin });
    assert.equal(run.exitCode, 0, run.stderr.toString());
    return decode(schema)(JSON.parse(run.stdout.toString()));
  } finally {
    stdin.fill(0);
  }
}

async function reviewCli<T>(
  api: Host,
  schema: Schema.Decoder<T>,
  operation: string,
  streamId: string,
  resolution?: unknown,
) {
  const stdin = Buffer.from(
    JSON.stringify({ email: api.admin.email, password: api.admin.password, resolution }),
  );
  try {
    const run = Bun.spawn(
      [
        process.execPath,
        "run",
        "vault:delta",
        operation,
        "--server",
        api.origin,
        "--stream",
        streamId,
      ],
      { stdin, stdout: "pipe", stderr: "pipe" },
    );
    const [exit, stdout, stderr] = await Promise.all([
      run.exited,
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    assert.equal(exit, 0, stderr);
    return decode(schema)(JSON.parse(stdout));
  } finally {
    stdin.fill(0);
  }
}

async function verifyConflictResolution(
  hosts: readonly [Host, Host, Host],
  streamId: string,
  encounterId: string,
  encounterPath: string,
  priorRevision: string,
  note: string,
  fromDeviceSeq: number,
  directory: string,
) {
  const [a, b, c] = hosts;
  const reviewPath = `${deltaPath}/conflicts/${streamId}`;
  const resolvePath = reviewPath + "/resolve";
  assert.equal((await a.send(reviewPath, "GET", undefined, "")).status, 401);
  const review = await reviewCli(a, DeltaConflictReviewSchema, "review", streamId);
  const alternatives = review.alternatives.map(({ value, revision }) => ({
    assessment: decode(Schema.Struct({ assessment: Schema.String }))(value).assessment,
    head: revision.head,
  }));
  assert.deepEqual(alternatives.map(({ assessment }) => assessment).toSorted(), marks.toSorted());
  const selected = alternatives.find(({ assessment }) => assessment === marks[1])!;
  const resolution = {
    requestId: crypto.randomUUID(),
    selectedHead: selected.head,
    reviewedHeads: alternatives.map(({ head }) => head),
    reason: "Alternativas conferidas no cofre sintético",
    confirmation: "RESOLVER",
  };
  assert.equal(
    (
      await a.send(resolvePath, "POST", {
        ...resolution,
        reviewedHeads: [selected.head, "Z".repeat(43)],
      })
    ).status,
    409,
  );
  assert.equal(
    (await a.send(resolvePath, "POST", { ...resolution, confirmation: "APLICAR" })).status,
    400,
  );
  const resolved = await reviewCli(a, DeltaResolveResultSchema, "resolve", streamId, resolution);
  const retry = await json(
    await a.send(resolvePath, "POST", resolution),
    200,
    DeltaResolveResultSchema,
  );
  assert.deepEqual(retry, resolved);
  assert.equal(
    (await a.send(resolvePath, "POST", { ...resolution, reason: "Outra justificativa" })).status,
    409,
  );
  const { auditEvents } = await json(
    await a.send("/api/audit-events"),
    200,
    auditEventListOutputSchema,
  );
  assert.equal(auditEvents.filter(({ id }) => id === resolved.revision.factId).length, 1);

  const bytes = await download(a, fromDeviceSeq);
  await Promise.all(
    [b, c].map(async (peer) => {
      const ready = await preview(peer, bytes);
      assert.ok(!ready.pendingReviewStreamIds.includes(streamId));
      await apply(peer, ready);
    }),
  );
  await Promise.all(
    hosts.map(async (hub) => {
      const { consultation } = await json(
        await hub.send(encounterPath),
        200,
        consultationOutputSchema,
      );
      assert.equal(consultation.assessment, selected.assessment);
      await assertLargeMergedNote(hub, encounterId, note);
      assert.equal((await hub.send(reviewPath)).status, 404);
      const { revisions } = await json(
        await hub.send("/api/revisions?entityType=consultation&entityId=" + encounterId),
        200,
        clinicalRevisionListOutputSchema,
      );
      assert.ok(
        revisions.some(
          ({ id, reason }) => id === resolved.revision.factId && reason === resolution.reason,
        ),
      );
      assert.ok(revisions.every(({ conflictStatus }) => conflictStatus === undefined));
    }),
  );
  const current = (await json(await a.send(encounterPath), 200, consultationOutputSchema))
    .consultation;
  assert.equal(
    (
      await a.send(encounterPath, "PATCH", {
        expectedUpdatedAt: priorRevision,
        assessment: "Edição obsoleta",
      })
    ).status,
    409,
  );
  const edited = await json(
    await a.send(encounterPath, "PATCH", {
      expectedUpdatedAt: current.updatedAt,
      assessment: "Edição após a resolução",
    }),
    200,
    consultationOutputSchema,
  );
  assert.equal(edited.consultation.assessment, "Edição após a resolução");
  const published = await withVault(a, (vault) => publishSnapshot(vault, directory, directory));
  const reopened = await createNativeHttpFixture(undefined, {
    snapshot: published.path,
    passphrase: nativeSyntheticPassphrase,
  });
  try {
    assert.ok(
      (await readEncounterSocketStateSize(reopened.origin, reopened.cookie, encounterId)) >
        2 * 1024 * 1024,
    );
    await assertLargeMergedNote(reopened, encounterId, note);
    assert.equal(
      (await json(await reopened.send(encounterPath), 200, consultationOutputSchema)).consultation
        .assessment,
      edited.consultation.assessment,
    );
  } finally {
    await reopened.close();
  }
}

async function verifyPrivateConflict(a: Host, b: Host, fromDeviceSeq: number) {
  const responseSchema = Schema.Struct({ prompt: Schema.Struct({ id: Schema.String }) });
  const promptPath = "/api/library/prompts";
  const { prompt } = await json(
    await a.send(promptPath, "POST", {
      name: "Modelo pessoal sintético",
      body: "Texto comum",
      scope: "personal",
    }),
    201,
    responseSchema,
  );
  await apply(b, await preview(b, await download(a, fromDeviceSeq)));
  const sentinel = "Alternative personal prompt value";
  const [first, second] = await Promise.all([
    a.send(`${promptPath}/${prompt.id}`, "PATCH", { body: sentinel }),
    b.send(`${promptPath}/${prompt.id}`, "PATCH", { body: "Second private value" }),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  await apply(a, await preview(a, await download(b)));
  const streamId = await withVault(
    a,
    (vault) =>
      vault.readProjections("clinical-record-id/v1", `savedPrompt:${prompt.id}`)[0]!.streamId,
  );
  const conflictPath = `${deltaPath}/conflicts/${streamId}`;
  const review = await json(await a.send(conflictPath), 200, DeltaConflictReviewSchema);
  assert.ok(
    review.alternatives.some(
      ({ value }) => decode(Schema.Struct({ body: Schema.String }))(value).body === sentinel,
    ),
  );
  const outsider = {
    name: "Profissional sintético sem acesso",
    email: "nonowner-delta@example.invalid",
    password: "SYNTHETIC_ONLY_DELTA_NONOWNER_f5c2",
    role: "clinician",
  };
  assert.equal((await a.send("/api/users", "POST", outsider)).status, 201);
  const login = await a.send(
    "/api/auth/sign-in/password",
    "POST",
    {
      email: outsider.email,
      password: outsider.password,
    },
    "",
  );
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0]!.split(";")[0]!;
  const denied = await a.send(conflictPath, "GET", undefined, cookie);
  assert.equal(denied.status, 403);
  assert.ok(!(await denied.text()).includes(sentinel));
  const reviewedHeads = review.alternatives.map(({ revision }) => revision.head);
  assert.equal(
    (
      await a.send(
        conflictPath + "/resolve",
        "POST",
        {
          requestId: crypto.randomUUID(),
          selectedHead: reviewedHeads[0],
          reviewedHeads,
          reason: "Escolha sintética sem acesso",
          confirmation: "RESOLVER",
        },
        cookie,
      )
    ).status,
    403,
  );
  assert.deepEqual(await json(await a.send(conflictPath), 200, DeltaConflictReviewSchema), review);
}

async function verifyConcurrentStarts(target: Host, source: Host, patientId: string) {
  const start = async (peer: Host) =>
    (
      await json(
        await peer.send("/api/consultations/start", "POST", { patientId }),
        201,
        consultationOutputSchema,
      )
    ).consultation;
  const [local, incoming] = await Promise.all([start(target), start(source)]);
  assert.notEqual(local.id, incoming.id);
  const bytes = await download(source);
  const artifact = join(target.directory, "concurrent-starts.pepdelta");
  await Bun.write(artifact, bytes);
  assert.throws(
    () =>
      cli(
        nativeSyntheticPassphrase,
        Schema.Unknown,
        "inspect",
        "--vault",
        join(target.directory, "clinic.pepvault"),
        "--delta",
        artifact,
      ),
    /Conclua um deles e repita a prévia/,
  );
  const upload = await receive(target, bytes);
  const rejected = await completed(
    target,
    await target.send(deltaPath + "/preflight", "POST", {
      requestId: crypto.randomUUID(),
      ...upload,
    }),
  );
  assert.equal(rejected.status, "failed");
  assert.match(rejected.error ?? "", /Conclua um deles e repita a prévia/);
  const localPath = "/api/consultations/" + local.id;
  const incomingPath = "/api/consultations/" + incoming.id;
  assert.equal((await target.send(incomingPath)).status, 404);
  const edited = await json(
    await target.send(localPath, "PATCH", {
      expectedUpdatedAt: local.updatedAt,
      reasonForEncounter: "Motivo sintético",
      assessment: "Avaliação sintética",
      plan: "Conduta sintética",
    }),
    200,
    consultationOutputSchema,
  );
  await json(
    await target.send(localPath + "/complete", "POST", {
      expectedUpdatedAt: edited.consultation.updatedAt,
    }),
    200,
    consultationOutputSchema,
  );
  await apply(target, await preview(target, bytes));
  assert.equal(
    (await json(await target.send(localPath), 200, consultationOutputSchema)).consultation.status,
    "completed",
  );
  assert.deepEqual(
    (await json(await target.send(incomingPath), 200, consultationOutputSchema)).consultation,
    incoming,
  );
}

async function main() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-delta-proof-"));
  const hosts: Host[] = [];
  try {
    const a = await createNativeHttpFixture();
    hosts.push(a);
    const patient = await a.patient();
    const secondPatient = await a.patient("52998224725");
    const { consultation: started } = await json(
      await a.send("/api/consultations/start", "POST", { patientId: patient.id }),
      201,
      consultationOutputSchema,
    );
    const path = "/api/consultations/" + started.id;
    await commitNote(a, started.id, started.updatedAt, masterNote);
    const { consultation: shared } = await json(await a.send(path), 200, consultationOutputSchema);
    const snapshot = await withVault(a, async (vault) => ({
      ...(await publishSnapshot(vault, directory, directory)),
      baseSeq: deviceSeq(vault),
      deviceId: vault.deviceId,
    }));
    const seed = { snapshot: snapshot.path, passphrase: nativeSyntheticPassphrase };
    assert.ok(a.recoveryKey);
    const b = await createNativeHttpFixture(undefined, seed);
    hosts.push(b);
    const c = await createNativeHttpFixture(undefined, seed);
    hosts.push(c);
    const deviceIds = await Promise.all(
      hosts.map((api) => withVault(api, (vault) => vault.deviceId)),
    );
    assert.equal(new Set(deviceIds).size, 3);
    assert.equal(deviceIds[0], snapshot.deviceId);

    const { token: apiToken } = await json(
      await a.send("/api/integrations/api-keys", "POST", {
        name: "Synthetic delta API key",
        keyType: "system",
        scopes: ["patients:read"],
      }),
      201,
      Schema.Struct({ token: Schema.String }),
    );
    const { token: pairingToken } = await json(
      await a.send("/api/pairing-tokens", "POST", {
        label: "Synthetic delta pairing",
        ttlMinutes: 20,
      }),
      201,
      Schema.Struct({ token: Schema.String }),
    );
    assert.ok(await withVault(a, (vault) => verifyApiKey(vault, apiToken)));
    const audioId = crypto.randomUUID();
    await withVault(a, (vault) =>
      vault.writeBlob(patient.id, audioId, [Buffer.from("SYNTHETIC_LOCAL_PCM_AUDIO")], {
        retentionPolicy: "ephemeral_audio",
        ttlSeconds: 600,
      }),
    );

    const branches = await Promise.all(
      hosts.map(async (api, index) => {
        const { consultation } = await json(
          await api.send(path, "PATCH", {
            expectedUpdatedAt: shared.updatedAt,
            assessment: marks[index],
          }),
          200,
          consultationOutputSchema,
        );
        const afterAssessment = await withVault(api, deviceSeq);
        const commit = await commitNote(
          api,
          started.id,
          consultation.updatedAt,
          " " + marks[index],
          ["alpha", "beta"][index],
        );
        return { afterAssessment, commit };
      }),
    );
    const aStart = snapshot.baseSeq + 1;
    const [aFirst, aTail, bBytes, cBytes, retriedB] = await Promise.all([
      download(a, aStart, branches[0]!.afterAssessment),
      download(a, branches[0]!.afterAssessment + 1),
      download(b),
      download(c),
      download(b),
    ]);
    assert.deepEqual(retriedB, bBytes);
    for (const packageBytes of [aFirst, aTail, bBytes, cBytes])
      for (const label of [
        masterNote,
        ...marks,
        patient.fullName,
        a.admin.password,
        a.recoveryKey,
        apiToken,
        pairingToken,
      ])
        for (const encoding of ["utf8", "utf16le"] as const)
          assert.equal(Buffer.from(packageBytes).includes(Buffer.from(label, encoding)), false);

    await withVault(b, (vault) => {
      const before = vault.verify();
      assert.throws(() => inspectDelta(vault, Buffer.from(aTail)), new VaultError("integrity"));
      assert.deepEqual(vault.verify(), before);
    });
    const secondary = await a.send(
      "/api/auth/sign-in/password",
      "POST",
      {
        email: a.admin.email,
        password: a.admin.password,
      },
      "",
    );
    assert.equal(secondary.status, 200);
    const otherCookie = secondary.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    assert.equal((await a.send(deltaPath + "/export", "POST", {}, "")).status, 401);
    const cliPeerPath = await withVault(a, (vault) => vault.createVerifiedCopy(directory).path);
    const cliPeer = await openVault(cliPeerPath, nativeSyntheticPassphrase);
    try {
      cliPeer.enrollNewDevice();
    } finally {
      cliPeer.close();
    }
    const receivedB = await preview(a, bBytes);
    const applyRequest = {
      requestId: crypto.randomUUID(),
      preflightId: receivedB.preflightId,
      sourceSha256: receivedB.sourceSha256,
      confirmation: "APLICAR",
    };
    assert.equal(
      (await a.send(deltaPath + "/jobs/" + receivedB.preflightId, "GET", undefined, otherCookie))
        .status,
      409,
    );
    assert.equal(
      (await a.send(deltaPath + "/apply", "POST", applyRequest, otherCookie)).status,
      409,
    );
    assert.equal(
      (await a.send(deltaPath + "/apply", "POST", { ...applyRequest, confirmation: "WRONG" }))
        .status,
      400,
    );
    assert.equal(
      (
        await a.send(deltaPath + "/apply", "POST", {
          ...applyRequest,
          sourceSha256: "0".repeat(64),
        })
      ).status,
      409,
    );
    const mergedB = await apply(a, receivedB);
    assert.ok(mergedB.safetyFileName && mergedB.safetySha256);
    const safetyPath = join(a.directory, "snapshots", "delta-safety", mergedB.safetyFileName);
    assert.ok(readFileSync(safetyPath).length);
    const safetySqlite = join(directory, "unpacked-delta-safety.pepvault");
    await restoreSnapshot(safetyPath, nativeSyntheticPassphrase, safetySqlite, {
      sha256: mergedB.safetySha256,
    });
    const safety = await openVault(safetySqlite, nativeSyntheticPassphrase, { readonly: true });
    try {
      assert.equal(safety.verifySnapshot().vaultId, snapshot.checkpoint.vaultId);
      const audit = readNativeSystemAudit(safety);
      assert.ok(!audit.some(({ event }) => event.type === "DeltaImported.v1"));
    } finally {
      safety.close();
    }
    const firstMerge = await readNote(a, started.id);
    assert.ok(firstMerge.includes(marks[0]!) && firstMerge.includes(marks[1]!));
    assert.ok(!firstMerge.includes(marks[2]!));
    const duplicate = await apply(a, await preview(a, bBytes));
    assert.equal(duplicate.imported, 0);
    assert.equal(duplicate.safetyFileName, null);

    await apply(a, await preview(a, cBytes));
    await apply(b, await preview(b, cBytes));
    await apply(b, await preview(b, aFirst));
    await withVault(b, (vault) => {
      assert.equal(verifyApiKey(vault, apiToken), null);
      assert.throws(() => vault.blobInfo(audioId));
    });
    assert.equal(
      (await b.send("/api/pairing-tokens/consume", "POST", { token: pairingToken })).status,
      400,
    );
    assert.equal(
      (await a.send("/api/pairing-tokens/consume", "POST", { token: pairingToken })).status,
      200,
    );
    await apply(b, await preview(b, aTail));
    await apply(c, await preview(c, aFirst));
    await apply(c, await preview(c, aTail));
    await apply(c, await preview(c, bBytes));

    const notes = await Promise.all(hosts.map((api) => readNote(api, started.id)));
    assert.ok(notes.every((note) => note === notes[0]));
    assert.equal(notes[0]!.split(masterNote).length, 2);
    for (const text of marks) assert.equal(notes[0]!.split(text).length, 2);
    const revisions = await Promise.all(
      hosts.map(async (api) => {
        const active = await json(await api.send(path), 200, consultationOutputSchema);
        assert.equal(active.consultation.assessment, shared.assessment);
        return json(
          await api.send("/api/revisions?entityType=consultation&entityId=" + started.id),
          200,
          clinicalRevisionListOutputSchema,
        );
      }),
    );
    assert.deepEqual(revisions[0], revisions[1]);
    assert.deepEqual(revisions[1], revisions[2]);
    assert.equal(
      revisions[0]?.revisions.filter((value) => value.conflictStatus === "pending-review").length,
      3,
    );
    const branchBlobIds = branches.map(({ commit }) => commit.snapshotBlobId);
    const { rebuiltPath, mergedSnapshot } = await withVault(a, async (vault) => {
      const imports = readNativeSystemAudit(vault).filter(
        ({ event }) => event.type === "DeltaImported.v1",
      );
      assert.equal(imports.length, 2);
      for (const id of branchBlobIds) assert.equal(vault.blobInfo(id).retentionPolicy, "durable");
      return {
        rebuiltPath: vault.createVerifiedCopy(directory).path,
        mergedSnapshot: await publishSnapshot(vault, directory, directory),
      };
    });
    const rebuilt = await openVault(rebuiltPath, nativeSyntheticPassphrase);
    try {
      const pre = rebuilt.readStreamConflict(receivedB.pendingReviewStreamIds[0]!);
      assert.equal(pre?.alternatives.length, 3);
      rebuilt.rebuildProjections(nativeVaultReducer);
      assert.deepEqual(rebuilt.readStreamConflict(receivedB.pendingReviewStreamIds[0]!), pre);
      rebuilt.verifyProjectionReplay(nativeVaultReducer);
    } finally {
      rebuilt.close();
    }
    const restartedRoom = await createNativeHttpFixture(undefined, {
      snapshot: mergedSnapshot.path,
      passphrase: nativeSyntheticPassphrase,
    });
    hosts.push(restartedRoom);
    assert.equal(await readNote(restartedRoom, started.id), notes[0]);
    const exported = cli(
      nativeSyntheticPassphrase,
      Schema.Struct({ path: Schema.String }),
      "export",
      "--vault",
      join(b.directory, "clinic.pepvault"),
      "--directory",
      directory,
      "--through",
      String(receivedB.throughDeviceSeq),
    );
    await withVault(b, (vault) =>
      assert.equal(
        vault.deltaPublicationId(readFileSync(exported.path)),
        vault.deltaPublicationId(Buffer.from(bBytes)),
      ),
    );
    const reviewSchema = Schema.Struct({
      sourceSha256: Schema.String,
      targetStamp: Schema.String,
      duplicates: Schema.Number,
    });
    const review = cli(
      nativeSyntheticPassphrase,
      reviewSchema,
      "inspect",
      "--vault",
      cliPeerPath,
      "--delta",
      exported.path,
    );
    assert.equal(review.duplicates, 0);
    const applyCli = (ready: typeof review) =>
      cli(
        nativeSyntheticPassphrase,
        Schema.Struct({ imported: Schema.Number }),
        "apply",
        "--vault",
        cliPeerPath,
        "--delta",
        exported.path,
        "--directory",
        directory,
        "--sha256",
        ready.sourceSha256,
        "--target-stamp",
        ready.targetStamp,
        "--confirmation",
        "APLICAR",
      );
    assert.equal(applyCli(review).imported, receivedB.throughDeviceSeq);
    const retry = cli(
      nativeSyntheticPassphrase,
      reviewSchema,
      "inspect",
      "--vault",
      cliPeerPath,
      "--delta",
      exported.path,
    );
    assert.equal(retry.duplicates, receivedB.throughDeviceSeq);
    assert.equal(applyCli(retry).imported, 0);
    await verifyConflictResolution(
      [a, b, c],
      receivedB.pendingReviewStreamIds[0]!,
      started.id,
      path,
      shared.updatedAt,
      notes[0]!,
      aStart,
      directory,
    );
    await verifyPrivateConflict(a, b, aStart);
    await verifyConcurrentStarts(a, b, secondPatient.id);
    assert.ok(readdirSync(directory).some((name) => name.endsWith(".pepdelta")));
    console.log(
      "Verified binary HTTP transfer, session ownership, isolated credentials, CLI apply and retry, signed originals, Yjs convergence, signed conflict resolution, concurrent encounter starts, and subsequent clinical writes.",
    );
  } finally {
    try {
      await Promise.all(hosts.map((host) => host.close()));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
}

await main();
const negatives = Bun.spawnSync(
  [process.execPath, "test", "packages/vault-store/bun-test/delta.test.ts"],
  {
    stdout: "inherit",
    stderr: "inherit",
  },
);
assert.equal(negatives.exitCode, 0);
