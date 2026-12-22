import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  deriveSubkey,
  generateDeviceKeys,
  open,
  parseEnvelope,
  signBytes,
} from "@pluma/vault-crypto";
import { decodeDelta, encodeDelta } from "../src/delta-format";
import type { DeltaBody, DeltaHeaderFields } from "../src/delta-format";
import { decodeCanonical, DescriptorSchema, decodeLocalDeviceRecord } from "../src/format";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyDelta,
  createVault,
  exportDelta,
  inspectDelta,
  openVault,
  StreamResolutionType,
  VaultError,
} from "../src";
import type { ProjectionReducer, Vault } from "../src";
import { command, passphrase, reducer, sentinels } from "./helpers";

const projection: ProjectionReducer = {
  version: 1,
  reduce(previous, fact) {
    if (fact.content.type === StreamResolutionType && previous) return previous;
    return fact.content.type === "DeltaImported.v1"
      ? { value: fact.content.payload, lookups: [] }
      : reducer.reduce(previous, fact);
  },
};

function apply(vault: Vault, file: string, directory: string) {
  const review = inspectDelta(vault, file);
  return applyDelta(
    vault,
    file,
    { projection },
    { ...review, confirmation: "APLICAR", safetyDirectory: directory },
  );
}

async function fixture(
  work: (directory: string, source: Vault, peer: Vault) => void | Promise<void>,
) {
  const directory = mkdtempSync(join(tmpdir(), "pluma-delta-test-"));
  const handles: Vault[] = [];
  try {
    const base = join(directory, "base.plumavault");
    const created = await createVault(base, passphrase);
    created.close();
    const first = join(directory, "first.plumavault");
    const second = join(directory, "second.plumavault");
    copyFileSync(base, first);
    copyFileSync(base, second);
    const source = await openVault(first, passphrase);
    handles.push(source);
    const peer = await openVault(second, passphrase);
    handles.push(peer);
    peer.enrollNewDevice();
    await work(directory, source, peer);
  } finally {
    for (const vault of handles) vault.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

const patientClaim = (cpf: string, note: string) => ({ fullName: sentinels[0], cpf, note });

test("synchronizes contiguous originals with an encrypted safety copy, rejects gaps and redelivery is inert", async () => {
  await fixture(async (directory, source, peer) => {
    const first = source.append(command(), projection);
    const second = source.append(
      command({
        type: "PatientDemographicsCorrected.v1",
        scopeId: first.scopeId,
        streamId: first.streamId,
        expectedHead: first.head,
      }),
      projection,
    );
    const later = exportDelta(source, { directory, fromDeviceSeq: 2 });
    const earlier = exportDelta(source, { directory, throughDeviceSeq: 1 });
    expect(exportDelta(source, { directory, throughDeviceSeq: 1 })).toEqual(earlier);
    const initial = peer.verify();
    expect(() => inspectDelta(peer, later.path)).toThrow(new VaultError("integrity"));
    expect(peer.verify()).toEqual(initial);
    const bytes = readFileSync(earlier.path);
    expect(bytes.subarray(0, 11)).toEqual(Buffer.from("PLUMADELTA\x03", "ascii"));
    for (const sentinel of sentinels)
      for (const encoding of ["utf8", "utf16le"] as const)
        expect(bytes.includes(Buffer.from(sentinel, encoding))).toBeFalse();
    const corrupted = join(directory, "corrupted.plumadelta");
    bytes[bytes.length - 1]! ^= 1;
    writeFileSync(corrupted, bytes, { mode: 0o600 });
    expect(() => inspectDelta(peer, corrupted)).toThrow(new VaultError("integrity"));
    expect(peer.verify()).toEqual(initial);
    const applied = await apply(peer, earlier.path, directory);
    expect(applied.imported).toBe(1);
    expect(applied.safety?.checkpoint).toEqual(initial.checkpoint);
    expect((await apply(peer, later.path, directory)).imported).toBe(1);
    expect(peer.readStream(first.streamId)).toEqual(source.readStream(first.streamId));
    expect(peer.readStream(second.streamId).at(-1)?.contentHash).toBe(second.head);
    const appliedState = peer.verify();
    const files = readdirSync(directory);
    expect(await apply(peer, earlier.path, directory)).toMatchObject({
      duplicates: 1,
      imported: 0,
      safety: null,
    });
    expect(peer.verify()).toEqual(appliedState);
    expect(readdirSync(directory)).toEqual(files);
  });
}, 20000);

test("preflight rejects independent registrations with a shared unique identifier before confirmation", async () => {
  await fixture(async (directory, source, peer) => {
    source.append(command(), projection);
    peer.append(command(), projection);
    const before = peer.verify();
    const original = exportDelta(source, { directory });
    expect(() => inspectDelta(peer, original.path, { projection })).toThrow(
      new VaultError("conflict"),
    );
    expect(peer.verify()).toEqual(before);
  });
}, 20000);

test("replays a valid transfer of a unique patient claim within the same signed batch", async () => {
  await fixture(async (directory, source, peer) => {
    const first = source.append(
      command({ payload: patientClaim("synthetic-a", "first") }),
      projection,
    );
    const second = source.append(
      command({ payload: patientClaim("synthetic-b", "second") }),
      projection,
    );
    await apply(peer, exportDelta(source, { directory }).path, directory);
    const revise = (head: typeof first, cpf: string) =>
      source.append(
        command({
          type: "PatientDemographicsCorrected.v1",
          scopeId: head.scopeId,
          streamId: head.streamId,
          expectedHead: head.head,
          payload: patientClaim(cpf, "revised"),
        }),
        projection,
      );
    const changed = revise(first, "synthetic-a");
    revise(second, "synthetic-c");
    revise(changed, "synthetic-b");
    const delta = exportDelta(source, { directory, fromDeviceSeq: 3 });
    expect(inspectDelta(peer, delta.path, { projection }).imported).toBe(3);
    expect((await apply(peer, delta.path, directory)).imported).toBe(3);
    expect(peer.findExact("cpf/v1", "synthetic-b")).toEqual([first.streamId]);
    expect(peer.findExact("cpf/v1", "synthetic-c")).toEqual([second.streamId]);
  });
}, 20000);

test("imports an enrolled peer and preserves both divergent clinical alternatives", async () => {
  await fixture(async (directory, source, peer) => {
    const first = source.append(command(), projection);
    await apply(peer, exportDelta(source, { directory }).path, directory);
    const revise = (vault: Vault, note: string) =>
      vault.append(
        command({
          type: "PatientDemographicsCorrected.v1",
          scopeId: first.scopeId,
          streamId: first.streamId,
          expectedHead: first.head,
          payload: { fullName: sentinels[0], cpf: sentinels[1], note },
        }),
        projection,
      );
    const a = revise(source, "Alternative from source");
    const b = revise(peer, "Alternative from enrolled peer");
    const fromA = exportDelta(source, { directory, fromDeviceSeq: 2 });
    const fromB = exportDelta(peer, { directory, fromDeviceSeq: 1 });
    const original = source.verify();
    const preview = inspectDelta(source, fromB.path);
    expect(preview.pendingReviewStreamIds).toEqual([first.streamId]);
    expect(source.verify()).toEqual(original);
    await apply(source, fromB.path, directory);
    await apply(peer, fromA.path, directory);
    const changed: unknown[] = [];
    source.verifyProjectionReplay(projection, original.facts, (streamId, previous, current) => {
      if (streamId === first.streamId) changed.push([previous?.value, current.value]);
    });
    expect(changed).toMatchObject([[{ note: "Alternative from source" }, { note: sentinels[2] }]]);
    const conflict = source.readStreamConflict(first.streamId);
    expect(conflict).toEqual(peer.readStreamConflict(first.streamId));
    expect(conflict?.alternatives.map(({ contentHash }) => contentHash)).toEqual(
      [a.head, b.head].toSorted(),
    );
    expect(conflict?.commonAncestor.contentHash).toBe(first.head);
    source.rebuildProjections(projection);
    peer.rebuildProjections(projection);
    expect(source.readProjection(first.streamId)).toEqual(peer.readProjection(first.streamId));
    expect(source.readProjection(first.streamId)?.value).toMatchObject({ note: sentinels[2] });
    expect(() => revise(source, "Silent overwrite")).toThrow(new VaultError("conflict"));

    const resolve = (vault: Vault, selected: string, other: string) =>
      vault.append(
        command({
          scopeId: first.scopeId,
          streamId: first.streamId,
          expectedHead: selected,
          mergeParents: [other],
          type: StreamResolutionType,
        }),
        projection,
      );
    const selectedA = resolve(source, a.head, b.head);
    const selectedB = resolve(peer, b.head, a.head);
    expect(source.readProjection(first.streamId)?.value).toMatchObject({
      note: "Alternative from source",
    });
    expect(peer.readProjection(first.streamId)?.value).toMatchObject({
      note: "Alternative from enrolled peer",
    });
    const concurrentA = exportDelta(source, { directory });
    const concurrentB = exportDelta(peer, { directory });
    await apply(source, concurrentB.path, directory);
    await apply(peer, concurrentA.path, directory);
    expect(
      source.readStreamConflict(first.streamId)?.alternatives.map(({ contentHash }) => contentHash),
    ).toEqual([selectedA.head, selectedB.head].toSorted());
    expect(peer.readStreamConflict(first.streamId)).toEqual(
      source.readStreamConflict(first.streamId),
    );
    expect(source.readProjection(first.streamId)?.value).toMatchObject({ note: sentinels[2] });

    const beforeFinal = source.verify().facts;
    const final = resolve(source, selectedB.head, selectedA.head);
    const merged: unknown[] = [];
    source.verifyProjectionReplay(projection, beforeFinal, (id, previous, current) => {
      if (id === first.streamId) merged.push([previous?.value, current.value]);
    });
    expect(merged).toMatchObject([
      [{ note: sentinels[2] }, { note: "Alternative from enrolled peer" }],
    ]);
    await apply(peer, exportDelta(source, { directory }).path, directory);
    expect(source.readStreamConflict(first.streamId)).toBeNull();
    expect(peer.readStreamConflict(first.streamId)).toBeNull();
    expect(peer.readStream(first.streamId).at(-1)?.contentHash).toBe(final.head);
    expect(peer.readProjection(first.streamId)?.value).toMatchObject({
      note: "Alternative from enrolled peer",
    });
    expect(peer.readProjection(first.streamId)).toEqual(source.readProjection(first.streamId));
  });
}, 20000);

test("rejects a wrong vault, a self-claimed signer, and a corrupted referenced blob without changing the target", async () => {
  await fixture(async (directory, source, peer) => {
    const first = source.append(command(), projection);
    const documentId = crypto.randomUUID();
    const document = Buffer.from("SYNTHETIC_DURABLE_DOCUMENT_çã");
    source.writeBlob(first.scopeId, documentId, [document]);
    const documentProjection: ProjectionReducer = {
      version: 1,
      reduce: (_previous, fact) => ({ value: fact.content.payload, lookups: [] }),
    };
    source.append(
      command({
        type: "PatientDocumentArchived.v1",
        scopeId: first.scopeId,
        payload: { entityId: documentId },
      }),
      documentProjection,
    );
    const { bytes: packed } = source.packDelta();
    const digest = createHash("sha256").update(document).digest("hex");
    for (const identifier of [source.vaultId, first.scopeId, documentId, digest])
      expect(packed.includes(Buffer.from(identifier))).toBeFalse();
    const foreign = await createVault(join(directory, "unrelated.plumavault"), passphrase);
    try {
      const before = foreign.verify();
      expect(() => inspectDelta(foreign, packed)).toThrow(new VaultError("integrity"));
      expect(foreign.verify()).toEqual(before);
    } finally {
      foreign.close();
    }
    const forged = await rewriteDelta(source, packed, (body, fields) => {
      const unrelated = generateDeviceKeys();
      return {
        body,
        fields: { ...fields, sourcePublicKey: unrelated.publicKey },
        signer: unrelated.privateKey,
      };
    });
    const corrupted = await rewriteDelta(source, packed, (body, fields, signer) => {
      const blob = body.blobs[0]!;
      const firstChunk = blob.chunks[0]!;
      return {
        fields,
        signer,
        body: {
          ...body,
          blobs: [
            {
              ...blob,
              chunks: [{ ...firstChunk, contentHash: "A".repeat(43) }, ...blob.chunks.slice(1)],
            },
          ],
        },
      };
    });
    const before = peer.verify();
    expect(() => inspectDelta(peer, forged)).toThrow(new VaultError("integrity"));
    expect(() => inspectDelta(peer, corrupted)).toThrow(new VaultError("integrity"));
    expect(peer.verify()).toEqual(before);
    expect(inspectDelta(peer, packed).header.referencedBlobs).toEqual([
      {
        id: documentId,
        sha256: createHash("sha256").update(document).digest("hex"),
      },
    ]);
    expect(() => peer.blobInfo(documentId)).toThrow();
  });
}, 20000);

test("rejects same-device equivocation and rolls back an interrupted apply including its safety artifact", async () => {
  await fixture(async (directory, source, peer) => {
    const clone = await openVault(source.createVerifiedCopy(directory).path, passphrase);
    try {
      source.append(command(), projection);
      clone.append(command(), projection);
      const first = exportDelta(source, { directory });
      const equivocation = exportDelta(clone, { directory });
      const ready = inspectDelta(peer, first.path);
      const initial = peer.verify();
      const files = readdirSync(directory);
      await expect(
        applyDelta(
          peer,
          first.path,
          {
            projection,
            validate: () => {
              throw new Error("Synthetic transaction failure");
            },
          },
          { ...ready, confirmation: "APLICAR", safetyDirectory: directory },
        ),
      ).rejects.toThrow("Synthetic transaction failure");
      expect(peer.verify()).toEqual(initial);
      expect(readdirSync(directory)).toEqual(files);
      await apply(peer, first.path, directory);
      const acknowledged = peer.verify();
      expect(() => inspectDelta(peer, equivocation.path)).toThrow(new VaultError("integrity"));
      expect(peer.verify()).toEqual(acknowledged);
      await expect(
        applyDelta(
          peer,
          first.path,
          { projection },
          {
            ...ready,
            confirmation: "APLICAR",
            safetyDirectory: directory,
          },
        ),
      ).rejects.toThrow(new VaultError("conflict"));
      expect(peer.verify()).toEqual(acknowledged);
    } finally {
      clone.close();
    }
  });
}, 20000);

function rewriteDelta(
  vault: Vault,
  bytes: Buffer,
  rewrite: (
    body: DeltaBody,
    fields: DeltaHeaderFields,
    signer: string,
  ) => { body: DeltaBody; fields: DeltaHeaderFields; signer: string },
) {
  return vault.withMasterKey((master) => {
    using sqlite = new Database(vault.path, { readonly: true, strict: true });
    const local = sqlite
      .query<{ record: Uint8Array }, [string]>(
        "SELECT record FROM device_identities WHERE device_id=?",
      )
      .get(vault.deviceId)!;
    const descriptor = decodeCanonical(
      DescriptorSchema,
      sqlite.query<{ record: Uint8Array }, []>("SELECT record FROM vault_metadata").get()!.record,
    );
    const device = decodeLocalDeviceRecord(local.record);
    const deviceKey = deriveSubkey(master, vault.vaultId, "device-key-wrap/v1");
    const deltaKey = deriveSubkey(master, vault.vaultId, "plumadelta/v1");
    let secret: Buffer | undefined;
    try {
      secret = open(deviceKey, parseEnvelope(device.privateKey), {
        purpose: "device-key/v2",
        version: descriptor.version,
        vaultId: vault.vaultId,
        deviceId: vault.deviceId,
        schemaHash: descriptor.schemaHash,
        publicKey: device.publicKey,
        activationState: device.activationState,
        previousDeviceId: device.previousDeviceId,
        importContentHash: device.importContentHash,
      });
      const {
        body,
        header: { signature: _signature, bodySha256: _digest, ...fields },
      } = decodeDelta(bytes, deltaKey);
      const rewritten = rewrite(body, fields, secret.toString("utf8"));
      return encodeDelta(rewritten.fields, rewritten.body, deltaKey, (value) =>
        signBytes(rewritten.signer, value),
      ).bytes;
    } finally {
      deviceKey.fill(0);
      deltaKey.fill(0);
      secret?.fill(0);
    }
  });
}
