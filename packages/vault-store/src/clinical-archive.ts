import { createHash, createHmac } from "node:crypto";
import { dirname, join } from "node:path";
import { Schema } from "effect";
import { ClinicalArchiveProfileSchema, NativeCheckpointSchema } from "@pluma/contracts/vault-jobs";
import { UuidString } from "@pluma/contracts/schema";
import {
  canonicalBytes,
  deriveSubkey,
  open,
  seal,
  unlockRecovery,
  verifyBytes,
} from "@pluma/vault-crypto";
import { directory, publishBytes, readRegular } from "./backup-repository";
import { checkpointBytes, VaultError } from "./format";
import type { DecodedFact } from "./format";
import type { Vault } from "./vault";

const magic = Buffer.from("PLUMACLINICAL1\n");
const maximumManifest = 64 * 1024;
const indexFanout = 64;
const maximumIndex = 4 * 1024 * 1024;
const maximumObject = 768 * 1024;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const Hash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));
const Ref = Schema.Struct({ id: Hash, sha256: Hash });
type Ref = typeof Ref.Type;
const Group = Schema.Struct({
  kind: Schema.Literals(["fact", "blob"]),
  objects: Schema.Array(Ref).check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
});
type Group = typeof Group.Type;
const Index = Schema.Struct({
  root: Schema.NullOr(Hash),
  depth: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8 })),
  count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 })),
});
type Index = typeof Index.Type;
const IndexNode = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("leaf"),
    groups: Schema.Array(Group).check(Schema.isMinLength(1), Schema.isMaxLength(indexFanout)),
  }),
  Schema.Struct({
    kind: Schema.Literal("branch"),
    children: Schema.Array(Hash).check(Schema.isMinLength(1), Schema.isMaxLength(indexFanout)),
  }),
]);
type IndexNode = typeof IndexNode.Type;
const ManifestSchema = Schema.Struct({
  version: Schema.Literal(1),
  vaultId: UuidString,
  checkpoint: NativeCheckpointSchema,
  publicKey: Schema.String.check(Schema.isMaxLength(3000)),
  recovery: Schema.Unknown,
  profile: ClinicalArchiveProfileSchema,
  facts: Index,
  blobs: Index,
  parent: Schema.optionalKey(Hash),
});
type Manifest = typeof ManifestSchema.Type;
export type ClinicalArchiveProfile = Manifest["profile"];

function objectPath(root: string, vaultId: string, id: string, create: boolean) {
  if (!/^[a-f0-9-]{36}$/u.test(vaultId) || !/^[a-f0-9]{64}$/u.test(id))
    throw new VaultError("input");
  const base = directory(join(root, ".pluma-clinical-v1"), create);
  const vault = directory(join(base, vaultId), create);
  return join(directory(join(vault, id.slice(0, 2)), create), id);
}

function saveIndexNode(root: string, vaultId: string, node: IndexNode): string {
  const encoded = Buffer.from(JSON.stringify(node));
  if (encoded.length > maximumIndex) throw new VaultError("input");
  const id = sha(encoded);
  publishBytes(objectPath(root, vaultId, id, true), encoded);
  return id;
}

function readIndexNode(root: string, vaultId: string, id: string) {
  const data = readRegular(objectPath(root, vaultId, id, false), maximumIndex);
  if (sha(data) !== id) throw new VaultError("integrity");
  return {
    data,
    node: Schema.decodeUnknownSync(IndexNode, { onExcessProperty: "error" })(
      JSON.parse(data.toString("utf8")),
    ),
  };
}

class IndexBuilder {
  private readonly levels: string[][] = [];
  private pending: Group[] = [];
  private count = 0;
  constructor(
    private readonly root: string,
    private readonly vaultId: string,
    previous?: Index,
  ) {
    if (previous) {
      this.count = previous.count;
      if (previous.root) this.seed(previous.root, previous.depth, previous.count);
      else if (previous.count || previous.depth) throw new VaultError("integrity");
    }
  }
  // Recover the append frontier from the previous authenticated root. Complete
  // subtrees are shared unchanged, only the rightmost partial path is reopened.
  private seed(id: string, depth: number, count: number): void {
    const capacity = indexFanout ** (depth + 1);
    if (count < 1 || count > capacity) throw new VaultError("integrity");
    const { node } = readIndexNode(this.root, this.vaultId, id);
    if (depth === 0) {
      if (node.kind !== "leaf" || node.groups.length !== count) throw new VaultError("integrity");
      if (count === capacity) this.push(0, id);
      else this.pending = [...node.groups];
      return;
    }
    const childCapacity = indexFanout ** depth;
    if (node.kind !== "branch" || node.children.length !== Math.ceil(count / childCapacity))
      throw new VaultError("integrity");
    if (count === capacity) {
      this.push(depth, id);
      return;
    }
    for (const [i, child] of node.children.entries()) {
      const size = Math.min(childCapacity, count - i * childCapacity);
      if (size === childCapacity) this.push(depth - 1, child);
      else this.seed(child, depth - 1, size);
    }
  }
  private push(level: number, id: string): void {
    if (level > 8) throw new VaultError("input");
    const entries = this.levels[level] ?? (this.levels[level] = []);
    entries.push(id);
    if (entries.length === indexFanout) {
      const parent = saveIndexNode(this.root, this.vaultId, { kind: "branch", children: entries });
      entries.length = 0;
      this.push(level + 1, parent);
    }
  }
  private flush(): void {
    if (!this.pending.length) return;
    this.push(0, saveIndexNode(this.root, this.vaultId, { kind: "leaf", groups: this.pending }));
    this.pending = [];
  }
  add(group: Group): void {
    this.pending.push(group);
    this.count++;
    if (this.pending.length === indexFanout) this.flush();
  }
  finish(): Index {
    this.flush();
    if (!this.count) return { root: null, count: 0, depth: 0 };
    for (let level = 0; level <= 8; level++) {
      const entries = this.levels[level] ?? [];
      if (!entries.length) continue;
      if (entries.length === 1 && !this.levels.slice(level + 1).some((list) => list.length))
        return { root: entries[0]!, count: this.count, depth: level };
      const parent = saveIndexNode(this.root, this.vaultId, { kind: "branch", children: entries });
      entries.length = 0;
      this.push(level + 1, parent);
    }
    throw new VaultError("input");
  }
}

function* indexGroups(
  root: string,
  manifest: Manifest,
  index: Index,
  kind: Group["kind"],
  copyNode?: (id: string, data: Buffer) => void,
): Generator<Group> {
  if (!index.root) {
    if (index.count || index.depth) throw new VaultError("integrity");
    return;
  }
  let count = 0,
    visits = 0;
  function* walk(id: string, depth: number): Generator<Group> {
    if (++visits > index.count * (index.depth + 1)) throw new VaultError("integrity");
    const { data, node } = readIndexNode(root, manifest.vaultId, id);
    copyNode?.(id, data);
    if (depth) {
      if (node.kind !== "branch") throw new VaultError("integrity");
      for (const child of node.children) yield* walk(child, depth - 1);
    } else {
      if (node.kind !== "leaf") throw new VaultError("integrity");
      for (const group of node.groups) {
        if (group.kind !== kind || ++count > index.count) throw new VaultError("integrity");
        yield group;
      }
    }
  }
  yield* walk(index.root, index.depth);
  if (count !== index.count) throw new VaultError("integrity");
}

function* groups(root: string, manifest: Manifest, copyNode?: (id: string, data: Buffer) => void) {
  yield* indexGroups(root, manifest, manifest.facts, "fact", copyNode);
  yield* indexGroups(root, manifest, manifest.blobs, "blob", copyNode);
}

function encodeObject(
  key: Buffer,
  data: Buffer,
  vaultId: string,
  id: string,
  level: number,
): Buffer {
  const envelope = seal(key, data, context(vaultId, id), 1, level);
  return Buffer.concat([
    Buffer.from([envelope.version]),
    Buffer.from(envelope.nonce, "base64url"),
    Buffer.from(envelope.tag, "base64url"),
    Buffer.from(envelope.ciphertext, "base64url"),
  ]);
}

function openObject(key: Buffer, encoded: Buffer, vaultId: string, id: string): Buffer {
  if (encoded.length < 30 || encoded.length > maximumObject + 29) throw new VaultError("integrity");
  return open(
    key,
    {
      version: encoded[0],
      keyVersion: 1,
      nonce: encoded.subarray(1, 13).toString("base64url"),
      tag: encoded.subarray(13, 29).toString("base64url"),
      ciphertext: encoded.subarray(29).toString("base64url"),
    },
    context(vaultId, id),
  );
}

const objectId = (key: Buffer, data: Uint8Array) =>
  createHmac("sha256", key).update("pluma/clinical-object-id/v1\0").update(data).digest("hex");
const context = (vaultId: string, id: string) => ({
  purpose: "pluma/clinical-object/v1",
  vaultId,
  id,
});

function put(root: string, vaultId: string, key: Buffer, data: Buffer, level: number): Ref {
  if (!data.length || data.length > maximumObject) throw new VaultError("input");
  const id = objectId(key, data);
  const path = objectPath(root, vaultId, id, true);
  let encoded: Buffer;
  try {
    encoded = readRegular(path, maximumObject + 29);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    const candidate = encodeObject(key, data, vaultId, id, level);
    try {
      publishBytes(path, candidate);
    } catch (failure) {
      // Another publisher may have produced a different nonce for the same object.
      if (!(failure instanceof VaultError)) throw failure;
    }
    encoded = readRegular(path, maximumObject + 29);
  }
  const plain = openObject(key, encoded, vaultId, id);
  try {
    if (!plain.equals(data)) throw new VaultError("integrity");
  } finally {
    plain.fill(0);
  }
  return { id, sha256: sha(encoded) };
}

function readManifest(path: string) {
  const encoded = readRegular(path, maximumManifest);
  if (!encoded.subarray(0, magic.length).equals(magic)) throw new VaultError("integrity");
  const delimiter = encoded.lastIndexOf(10);
  if (delimiter <= magic.length) throw new VaultError("integrity");
  const body = encoded.subarray(magic.length, delimiter);
  const signature = encoded.subarray(delimiter + 1).toString("ascii");
  const manifest = Schema.decodeUnknownSync(ManifestSchema, { onExcessProperty: "error" })(
    JSON.parse(body.toString("utf8")),
  );
  const commitment = Buffer.concat([
    Buffer.from("pluma/clinical-archive/v1\0"),
    createHash("sha256").update(body).digest(),
  ]);
  const { signature: checkpointSignature, ...checkpoint } = manifest.checkpoint;
  if (
    manifest.vaultId !== checkpoint.vaultId ||
    !verifyBytes(manifest.publicKey, commitment, signature) ||
    !verifyBytes(manifest.publicKey, checkpointBytes(checkpoint), checkpointSignature)
  )
    throw new VaultError("integrity");
  return { manifest, encoded };
}

function readObject(root: string, manifest: Manifest, ref: Ref) {
  const encoded = readRegular(
    objectPath(root, manifest.vaultId, ref.id, false),
    maximumObject + 29,
  );
  if (sha(encoded) !== ref.sha256) throw new VaultError("integrity");
  return encoded;
}

function decryptObject(root: string, manifest: Manifest, ref: Ref, key: Buffer) {
  const encoded = readObject(root, manifest, ref);
  const data = openObject(key, encoded, manifest.vaultId, ref.id);
  if (data.length > maximumObject || objectId(key, data) !== ref.id) {
    data.fill(0);
    throw new VaultError("integrity");
  }
  return data;
}

export function isClinicalArchive(path: string): boolean {
  // Filename is not proof of format; verify the authenticated manifest before use.
  return path.endsWith(".plumaclinical");
}

export function publishClinicalArchive(
  vault: Vault,
  root: string,
  profile: ClinicalArchiveProfile,
  select: (fact: DecodedFact, earlierFacts: () => readonly DecodedFact[]) => boolean,
  level: number,
  signal?: AbortSignal,
  previous?: { path: string; sha256: string },
) {
  return vault.readConsistently(() => {
    const identity = vault.clinicalArchiveIdentity();
    return vault.withClinicalArchiveKey((key) => {
      const prior = previous ? readManifest(previous.path) : undefined;
      if (prior && previous) {
        if (
          dirname(previous.path) !== root ||
          sha(prior.encoded) !== previous.sha256 ||
          prior.manifest.vaultId !== identity.vaultId ||
          prior.manifest.publicKey !== identity.publicKey ||
          !canonicalBytes(prior.manifest.profile).equals(canonicalBytes(profile))
        )
          throw new VaultError("integrity");
        // Verify that the signed prior checkpoint belongs to this source history,
        // rather than merely trusting an earlier sequence number.
        vault.verifyCheckpoint(prior.manifest.checkpoint);
        // Integrity verification is a ciphertext-only pass, separate from
        // extraction. Do not re-decrypt or re-compress historical clinical data.
        for (const group of groups(root, prior.manifest))
          for (const ref of group.objects) {
            signal?.throwIfAborted();
            readObject(root, prior.manifest, ref);
          }
      }
      const after = prior?.manifest.checkpoint.throughGlobalSeq ?? 0;
      const factIndex = new IndexBuilder(root, identity.vaultId, prior?.manifest.facts);
      const blobIndex = new IndexBuilder(root, identity.vaultId, prior?.manifest.blobs);
      const blobs = new Set<string>();
      const add = (data: Buffer) => put(root, identity.vaultId, key, data, level);
      vault.visitFacts(
        (fact, evidence) => {
          signal?.throwIfAborted();
          const earlierFacts = () => vault.readStream(fact.header.streamId, evidence.globalSeq);
          if (!select(fact, earlierFacts)) return;
          // This is an export-time attestation of the verified fact, not a new medical signature.
          const bytes = canonicalBytes({
            fact,
            sourceSignature: evidence.signature,
            sourcePublicKey: evidence.publicKey,
          });
          try {
            const objects: Ref[] = [];
            for (let offset = 0; offset < bytes.length; offset += maximumObject)
              objects.push(add(bytes.subarray(offset, offset + maximumObject)));
            factIndex.add({ kind: "fact", objects });
          } finally {
            bytes.fill(0);
          }
          if (
            fact.content.type === "PatientDocumentArchived.v1" ||
            fact.content.type === "PatientDocumentHistoricalImported.v1"
          ) {
            const payload = fact.content.payload;
            if (
              !payload ||
              typeof payload !== "object" ||
              !("entityId" in payload) ||
              typeof payload.entityId !== "string"
            )
              throw new VaultError("integrity");
            const id = payload.entityId;
            if (
              !prior ||
              !vault
                .readStream(fact.header.streamId, after + 1)
                .some(
                  (earlier) =>
                    (earlier.content.type === "PatientDocumentArchived.v1" ||
                      earlier.content.type === "PatientDocumentHistoricalImported.v1") &&
                    earlier.content.payload &&
                    typeof earlier.content.payload === "object" &&
                    "entityId" in earlier.content.payload &&
                    earlier.content.payload.entityId === id,
                )
            )
              blobs.add(id);
          }
        },
        "oldest",
        after,
      );
      for (const id of blobs) {
        signal?.throwIfAborted();
        const info = vault.blobInfo(id);
        if (info.retentionPolicy !== "durable") throw new VaultError("integrity");
        const metadata = canonicalBytes({ id, bytes: info.bytes, digest: info.digest });
        const objects = [add(metadata)];
        metadata.fill(0);
        const hash = createHash("sha256");
        let size = 0;
        const buffer = Buffer.alloc(maximumObject);
        let used = 0;
        try {
          for (const chunk of vault.readBlobChunks(id)) {
            try {
              signal?.throwIfAborted();
              hash.update(chunk);
              size += chunk.length;
              let offset = 0;
              while (offset < chunk.length) {
                const count = Math.min(buffer.length - used, chunk.length - offset);
                chunk.copy(buffer, used, offset, offset + count);
                used += count;
                offset += count;
                if (used === buffer.length) {
                  objects.push(add(buffer));
                  used = 0;
                }
              }
            } finally {
              chunk.fill(0);
            }
          }
          if (used) objects.push(add(buffer.subarray(0, used)));
        } finally {
          buffer.fill(0);
        }
        if (size !== info.bytes || hash.digest("base64url") !== info.digest)
          throw new VaultError("integrity");
        blobIndex.add({ kind: "blob", objects });
      }
      const facts = factIndex.finish(),
        blobRoots = blobIndex.finish();
      const parent = previous?.sha256;
      if (
        prior &&
        previous &&
        canonicalBytes(prior.manifest.facts).equals(canonicalBytes(facts)) &&
        canonicalBytes(prior.manifest.blobs).equals(canonicalBytes(blobRoots)) &&
        canonicalBytes(prior.manifest.recovery).equals(canonicalBytes(identity.recovery))
      )
        return {
          path: previous.path,
          sha256: previous.sha256,
          checkpoint: prior.manifest.checkpoint,
          clinicalArchive: true as const,
          clinicalProfile: profile,
          observedThroughGlobalSeq: identity.checkpoint.throughGlobalSeq,
          unchanged: true,
        };
      const body = Buffer.from(
        JSON.stringify({
          version: 1,
          ...identity,
          profile,
          facts,
          blobs: blobRoots,
          ...(parent && { parent }),
        }),
      );
      if (body.length > maximumManifest - 5000) throw new VaultError("input");
      const signature = vault.signClinicalArchiveDigest(createHash("sha256").update(body).digest());
      const encoded = Buffer.concat([magic, body, Buffer.from("\n" + signature)]);
      const sha256 = sha(encoded);
      const path = join(
        root,
        identity.vaultId +
          "-g" +
          identity.checkpoint.throughGlobalSeq +
          "-" +
          sha256 +
          ".plumaclinical",
      );
      signal?.throwIfAborted();
      publishBytes(path, encoded);
      const verified = readManifest(path);
      if (sha(verified.encoded) !== sha256) throw new VaultError("integrity");
      return {
        path,
        sha256,
        checkpoint: identity.checkpoint,
        clinicalArchive: true as const,
        clinicalProfile: profile,
        observedThroughGlobalSeq: identity.checkpoint.throughGlobalSeq,
        unchanged: false,
      };
    });
  });
}

export function replicateClinicalArchive(
  source: string,
  target: string,
  expectedSha256: string,
  signal?: AbortSignal,
) {
  const { manifest, encoded } = readManifest(source);
  if (sha(encoded) !== expectedSha256) throw new VaultError("integrity");
  for (const group of groups(dirname(source), manifest, (id, data) => {
    publishBytes(objectPath(dirname(target), manifest.vaultId, id, true), data);
  })) {
    for (const ref of group.objects) {
      signal?.throwIfAborted();
      const bytes = readObject(dirname(source), manifest, ref);
      publishBytes(objectPath(dirname(target), manifest.vaultId, ref.id, true), bytes);
    }
  }
  for (const group of groups(dirname(target), manifest))
    for (const ref of group.objects) {
      signal?.throwIfAborted();
      readObject(dirname(target), manifest, ref);
    }
  publishBytes(target, encoded);
}

export async function verifyClinicalArchive(
  source: string,
  passphrase: string,
  options: {
    expectedPublicKey?: string;
    fact?: (bytes: Buffer) => void;
    blob?: (id: string, chunk: Buffer, index: number) => void;
  } = {},
) {
  const { manifest, encoded } = readManifest(source);
  if (options.expectedPublicKey && manifest.publicKey !== options.expectedPublicKey)
    throw new VaultError("integrity");
  const master = await unlockRecovery(manifest.recovery, passphrase);
  const key = deriveSubkey(master, manifest.vaultId, "clinical-archive/v1");
  master.fill(0);
  let facts = 0,
    blobs = 0;
  try {
    for (const group of groups(dirname(source), manifest)) {
      if (group.kind === "fact") {
        // A fact is bounded by the vault's canonical encoding limits.
        if (group.objects.length > 4) throw new VaultError("integrity");
        const parts = group.objects.map((ref) =>
          decryptObject(dirname(source), manifest, ref, key),
        );
        const data = Buffer.concat(parts);
        try {
          options.fact?.(data);
          facts++;
        } finally {
          data.fill(0);
          parts.forEach((part) => part.fill(0));
        }
      } else {
        const first = group.objects[0]!;
        const metadata = decryptObject(dirname(source), manifest, first, key);
        const info = Schema.decodeUnknownSync(
          Schema.Struct({
            id: UuidString,
            bytes: Schema.Int.check(Schema.isGreaterThan(0)),
            digest: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
          }),
          { onExcessProperty: "error" },
        )(JSON.parse(metadata.toString("utf8")));
        metadata.fill(0);
        const digest = createHash("sha256");
        let size = 0;
        for (const [index, ref] of group.objects.slice(1).entries()) {
          const chunk = decryptObject(dirname(source), manifest, ref, key);
          try {
            digest.update(chunk);
            size += chunk.length;
            options.blob?.(info.id, chunk, index);
          } finally {
            chunk.fill(0);
          }
        }
        if (size !== info.bytes || digest.digest("base64url") !== info.digest)
          throw new VaultError("integrity");
        blobs++;
      }
    }
    return {
      vaultId: manifest.vaultId,
      publicKey: manifest.publicKey,
      checkpoint: manifest.checkpoint,
      profile: manifest.profile,
      parent: manifest.parent ?? null,
      facts,
      blobs,
      sha256: sha(encoded),
    };
  } finally {
    key.fill(0);
  }
}
