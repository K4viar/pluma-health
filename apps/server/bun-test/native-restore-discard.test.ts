import { expect, spyOn, test } from "bun:test";
import { Deferred, Effect, Schedule, Schema } from "effect";
import { appendFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { NativeActorSchema } from "@pluma/contracts/native-patient";
import { VaultLifecycleError } from "@pluma/contracts/vault";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import type { Vault } from "@pluma/vault-store";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import {
  readJson,
  createNativeHttpFixture,
  nativeSyntheticPassphrase,
} from "./native-http-helpers";

async function fixture() {
  const api = await createNativeHttpFixture();
  try {
    const actor = Schema.decodeUnknownSync(NativeActorSchema)(
      (await (await api.send("/api/session")).json()).user,
    );
    const { cookie: otherCookie } = await api.createUserSession("admin", {
      name: "Second Synthetic Administrator",
      email: "discard-admin@example.invalid",
      password: "SYNTHETIC_DISCARD_ADMIN_PASSWORD",
    });
    return { ...api, actor, ownCookie: api.cookie, otherCookie };
  } catch (error) {
    await api.close();
    throw error;
  }
}

type Api = Awaited<ReturnType<typeof fixture>>;

async function completed(api: Api, id: string) {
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

async function queue(
  api: Api,
  path: string,
  data: Record<string, unknown>,
  session = api.ownCookie,
) {
  return (
    await api.read(
      Schema.Struct({ jobId: Schema.String }),
      202,
      path,
      "POST",
      { requestId: crypto.randomUUID(), ...data },
      session,
    )
  ).jobId;
}

async function snapshot(api: Api) {
  const job = await completed(api, await queue(api, "/api/vault/snapshots", {}));
  expect(job.status).toBe("succeeded");
  if (job.result?.type !== "snapshot") throw new Error("Missing synthetic snapshot");
  const response = await api.send("/api/vault/snapshots/" + job.result.artifactId + "/file");
  expect(response.status).toBe(200);
  return { result: job.result, bytes: new Uint8Array(await response.arrayBuffer()) };
}

async function upload(api: Api, bytes: Uint8Array<ArrayBuffer>, session: string) {
  return (
    await readJson(
      Schema.Struct({ uploadId: Schema.String }),
      fetch(api.origin + "/api/vault/restore/uploads", {
        method: "POST",
        headers: {
          Origin: api.origin,
          Cookie: session,
          "Content-Type": "application/octet-stream",
        },
        body: bytes,
      }),
      201,
    )
  ).uploadId;
}

async function preflight(api: Api, uploadId: string, session: string) {
  return completed(
    api,
    await queue(
      api,
      "/api/vault/restore/preflight",
      { uploadId, passphrase: nativeSyntheticPassphrase },
      session,
    ),
  );
}

test("discard enforces permissions and isolates completed uploads, queued preflights and active restores per admin", async () => {
  const api = await fixture();
  const release = Effect.runSync(Deferred.make<void>());
  try {
    await api.expectStatus(401, "/api/vault/restore/transient", "DELETE", undefined, "");
    const viewer = {
      name: "Synthetic Viewer",
      email: "discard-viewer@example.invalid",
      password: "SYNTHETIC_DISCARD_VIEWER_PASSWORD",
      role: "viewer",
    };
    await api.expectStatus(201, "/api/users", "POST", viewer);
    const viewerCookie = await api.signIn(viewer.email, viewer.password);
    await api.expectStatus(403, "/api/vault/restore/transient", "DELETE", undefined, viewerCookie);

    const saved = await snapshot(api),
      ownUpload = await upload(api, saved.bytes, api.ownCookie),
      otherUpload = await upload(api, saved.bytes, api.otherCookie);
    await api.expectStatus(
      200,
      "/api/vault/restore/transient",
      "DELETE",
      undefined,
      api.otherCookie,
    );
    expect((await preflight(api, otherUpload, api.otherCookie)).status).toBe("failed");
    expect((await preflight(api, ownUpload, api.ownCookie)).status).toBe("succeeded");
    const fresh = await upload(api, saved.bytes, api.otherCookie);
    expect((await preflight(api, fresh, api.otherCookie)).status).toBe("succeeded");

    const sourcePath = join(api.directory, "snapshots", saved.result.fileName);
    await api.runtime.runPromise(
      Effect.gen(function* () {
        return yield* (yield* NativeJobsService).enqueue(
          api.actor,
          "vault.snapshot.create",
          crypto.randomUUID(),
          { purpose: "queue-control" },
          () => Deferred.await(release).pipe(Effect.as(saved.result)),
        );
      }),
    );
    const ownId = await queue(api, "/api/vault/restore/preflight", {
        sourcePath,
        passphrase: nativeSyntheticPassphrase,
      }),
      otherId = await queue(
        api,
        "/api/vault/restore/preflight",
        { sourcePath, passphrase: nativeSyntheticPassphrase },
        api.otherCookie,
      );
    await api.expectStatus(200, "/api/vault/restore/transient", "DELETE", undefined, api.ownCookie);
    Effect.runSync(Deferred.succeed(release, undefined));
    expect((await completed(api, ownId)).status).toBe("failed");
    expect((await completed(api, otherId)).status).toBe("succeeded");

    await api.patient();
    const withPatient = await snapshot(api);
    const own = await preflight(
        api,
        await upload(api, withPatient.bytes, api.ownCookie),
        api.ownCookie,
      ),
      other = await preflight(
        api,
        await upload(api, withPatient.bytes, api.otherCookie),
        api.otherCookie,
      );
    expect(own.status).toBe("succeeded");
    expect(other.status).toBe("succeeded");
    if (own.result?.type !== "preflight" || other.result?.type !== "preflight")
      throw new Error("Missing synthetic preflight");
    await api.expectStatus(
      200,
      "/api/vault/restore/transient",
      "DELETE",
      undefined,
      api.otherCookie,
    );
    await api.expectStatus(
      409,
      "/api/vault/restore/apply",
      "POST",
      {
        requestId: crypto.randomUUID(),
        preflightId: other.result.preflightId,
        passphrase: nativeSyntheticPassphrase,
        confirmation: "RESTAURAR",
      },
      api.otherCookie,
    );
    const restored = await completed(
      api,
      await queue(api, "/api/vault/restore/apply", {
        preflightId: own.result.preflightId,
        passphrase: nativeSyntheticPassphrase,
        confirmation: "RESTAURAR",
      }),
    );
    expect(restored.status).toBe("succeeded");
    expect(restored.result?.type).toBe("restore");
  } finally {
    Effect.runSync(Deferred.succeed(release, undefined));
    await api.close();
  }
}, 40000);

test("locking the vault still clears every administrator's uploads and preflights", async () => {
  const api = await fixture();
  try {
    const saved = await snapshot(api);
    const ownUpload = await upload(api, saved.bytes, api.ownCookie);
    const otherPreview = await preflight(
      api,
      await upload(api, saved.bytes, api.otherCookie),
      api.otherCookie,
    );
    expect(otherPreview.status).toBe("succeeded");
    if (otherPreview.result?.type !== "preflight") throw new Error("Missing synthetic preflight");
    await api.expectStatus(200, "/api/vault/lock", "POST", {}, api.ownCookie);
    await api.expectStatus(200, "/api/vault/unlock", "POST", {
      passphrase: nativeSyntheticPassphrase,
    });
    expect((await preflight(api, ownUpload, api.ownCookie)).status).toBe("failed");
    await api.expectStatus(
      409,
      "/api/vault/restore/apply",
      "POST",
      {
        requestId: crypto.randomUUID(),
        preflightId: otherPreview.result.preflightId,
        passphrase: nativeSyntheticPassphrase,
        confirmation: "RESTAURAR",
      },
      api.otherCookie,
    );
    expect(
      (await preflight(api, await upload(api, saved.bytes, api.otherCookie), api.otherCookie))
        .status,
    ).toBe("succeeded");
  } finally {
    await api.close();
  }
}, 30000);

test("preflight removes its normalized copy if the reviewed source changes during verification", async () => {
  const api = await fixture();
  try {
    const saved = await snapshot(api);
    const sourcePath = join(api.directory, "changing-snapshot.plumavault");
    writeFileSync(sourcePath, saved.bytes);
    const prototype: Vault = await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (service) =>
        service.withVault((vault) => Effect.sync(() => Object.getPrototypeOf(vault))),
      ),
    );
    using observer = spyOn(prototype, "createVerifiedCopy");
    const copy = observer.getMockImplementation()!;
    let normalized: string | undefined;
    observer.mockImplementation(function (this: Vault, ...args) {
      const receipt = copy.call(this, ...args);
      if (basename(this.path) === "source.plumavault") {
        normalized = receipt.path;
        appendFileSync(sourcePath, "SYNTHETIC_SOURCE_CHANGED");
      }
      return receipt;
    });
    const job = await completed(
      api,
      await queue(api, "/api/vault/restore/preflight", {
        sourcePath,
        passphrase: nativeSyntheticPassphrase,
      }),
    );
    expect(job.status).toBe("failed");
    expect(normalized).toBeDefined();
    expect(existsSync(normalized!)).toBe(false);
  } finally {
    await api.close();
  }
}, 15000);

test("failed safety publication releases the staged restore database", async () => {
  const api = await fixture();
  try {
    const saved = await snapshot(api);
    const retained = await api.patient();
    const ready = await preflight(
      api,
      await upload(api, saved.bytes, api.ownCookie),
      api.ownCookie,
    );
    if (ready.result?.type !== "preflight") throw new Error("Missing synthetic preflight");
    // The restore safety copy uses the private recovery root, independently
    // of the configured snapshot destination.
    const recovery = join(api.directory, "full-recovery");
    expect(existsSync(recovery)).toBe(false);
    writeFileSync(recovery, "SYNTHETIC_DESTINATION_BUSY", { flag: "wx" });
    const failed = await completed(
      api,
      await queue(api, "/api/vault/restore/apply", {
        preflightId: ready.result.preflightId,
        passphrase: nativeSyntheticPassphrase,
        confirmation: "RESTAURAR",
      }),
    );
    expect(failed.status).toBe("failed");
    expect(failed.result).toBeNull();
    expect(readdirSync(api.directory).filter((name) => name.startsWith(".restore-next-"))).toEqual(
      [],
    );
    expect(existsSync(join(api.directory, "clinic.plumavault.restore-journal"))).toBe(false);
    expect((await (await api.send("/api/session")).json()).authenticated).toBe(true);
    await api.expectStatus(200, "/api/patients/" + retained.id);
    const original = await api.send("/api/vault/snapshots/" + saved.result.artifactId + "/file");
    expect(original.status).toBe(200);
    expect(new Uint8Array(await original.arrayBuffer())).toEqual(saved.bytes);
  } finally {
    await api.close();
  }
}, 15000);
