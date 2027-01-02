import { AudioReviewTelemetry } from "@pluma/contracts/realtime/audio-stream";
import { UuidString } from "@pluma/contracts/schema";
import { NativeJobEventTypeSchema } from "@pluma/contracts/vault-jobs";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { Database, constants } from "bun:sqlite";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Schema } from "effect";
import { newId } from "@pluma/shared/ids";
import {
  blindIndex,
  canonicalBytes,
  createRecovery,
  deriveSubkey,
  createDeviceSigner,
  createDeviceVerifier,
  deviceSignatureBytes,
  generateDeviceKeys,
  hashEnvelope,
  newKey,
  open,
  parseEnvelope,
  seal,
  unlockRecovery,
  unwrapPatientKey,
  unwrapPatientKeyWithKey,
  verifyBytes,
  wrapPatientKey,
  rewrapRecovery,
} from "@pluma/vault-crypto";
import type { EncryptedEnvelope, KeyPurpose, RecoveryEnvelope } from "@pluma/vault-crypto";
import {
  CheckpointBodySchema,
  CheckpointSchema,
  CommandSchema,
  ContentSchema,
  DescriptorSchema,
  decodeDeviceRecord,
  decodeLocalDeviceRecord,
  encodeDeviceRecord,
  PatientKeySchema,
  ProjectionRecordSchema,
  ProjectionSchema,
  RequestContentSchema,
  StreamResolutionType,
  VaultError,
  checkpointBytes,
  decode,
  decodeCanonical,
  decodeFact,
  decodeSignedRecord,
  decodeWireFact,
  encodeSignedRecord,
  factContext,
} from "./format";
import type {
  AppendCommand,
  AppendResult,
  CheckpointBody,
  DecodedFact,
  DeviceAuthorization,
  Descriptor,
  FactHeader,
  Projection,
  ProjectionReducer,
  SignedCheckpoint,
  StoredFact,
} from "./format";
import {
  decodeDelta,
  deltaFormatVersion,
  encodeDelta,
  sha256 as deltaDigest,
} from "./delta-format";
import type { DeltaBody, DeltaHeader } from "./delta-format";
import {
  assertDeltaList,
  assertPortableFact,
  blobReferencingFactTypes,
  factBlob,
  insertDurableBlob,
  readDurableBlob,
} from "./delta-storage";
import { DeviceLocalRecords } from "./device-credentials";
import type { DeviceCredentialKind } from "./device-credentials";
import { authorizeDevice, verifyDeviceAuthorization } from "./device-authorization";
import { StreamHistory } from "./stream-history";
import type { StreamFact } from "./stream-history";
import { FactMerkleTree } from "./merkle";
import { LogicalWitness } from "./logical-witness";
import { VerifiedImage } from "./verified-image";
import { decodeVerificationSeal, encodeVerificationSeal } from "./verification-seal";
import { readImageProof, writeImageProof } from "./image-proof";
import * as tables from "./schema";
import { configure, migrate, verifySchema } from "./schema";
import { SystemStateStore } from "./system-state";
import type { SystemSnapshot } from "./system-state";
import { sealSnapshotManifest, verifySnapshotManifest } from "./snapshot-manifest";
import type { SnapshotManifest } from "./snapshot-manifest";
import { BlobStore } from "./blobs";
import type { BlobInfo, BlobPurgeOptions, BlobPurgeReport, BlobWriteOptions } from "./blobs";
type VerificationStamp = { dataVersion: number; changes: number };
type VerificationCache = VerificationStamp & { value: VaultVerification };

type FactRow = typeof tables.facts.$inferSelect;
type KeyRow = typeof tables.keys.$inferSelect;
export interface VaultVerification {
  facts: number;
  scopes: number;
  projections: number;
  checkpoint: SignedCheckpoint;
}
type ProjectionHead = {
  readonly contentHash: string;
  readonly streamSeq: number;
  readonly header: Pick<FactHeader, "scopeId" | "keyId">;
};
// A verified stream head plus whether the stream is known to be conflicted
// (null = unknown, e.g. restored from the clean-open image proof) and the
// SQLite data_version it was verified under. data_version only moves when
// another connection commits, so a matching stamp means no external write
// can have changed the stream since verification; our own writes maintain
// or clear entries, and any failed write clears the whole cache. Never
// retain a decoded fact or its clinical payload here.
type VerifiedHead = {
  readonly head: ProjectionHead | null;
  readonly conflict: boolean | null;
  readonly dataVersion: number;
};
function projectionHead(fact: {
  contentHash: string;
  header: Pick<FactHeader, "scopeId" | "keyId" | "streamSeq">;
}): ProjectionHead {
  return {
    contentHash: fact.contentHash,
    streamSeq: fact.header.streamSeq,
    header: { scopeId: fact.header.scopeId, keyId: fact.header.keyId },
  };
}

export type Vault = UnlockedVault;
export interface DeltaReducers {
  projection: ProjectionReducer;
  validate?: (vault: Vault) => void;
}

function prepareProjectionReads(db: ReturnType<typeof drizzle>) {
  return {
    projection: db
      .select()
      .from(tables.projections)
      .where(eq(tables.projections.streamId, sql.placeholder("streamId")))
      .prepare(),
    key: db
      .select()
      .from(tables.keys)
      .where(eq(tables.keys.keyId, sql.placeholder("keyId")))
      .prepare(),
    tokens: db
      .select()
      .from(tables.tokens)
      .where(eq(tables.tokens.targetId, sql.placeholder("streamId")))
      .prepare(),
    claims: db
      .select()
      .from(tables.claims)
      .where(eq(tables.claims.targetId, sql.placeholder("streamId")))
      .prepare(),
    nonce: db
      .select()
      .from(tables.nonces)
      .where(
        and(
          eq(tables.nonces.keyId, sql.placeholder("keyId")),
          eq(tables.nonces.purpose, sql.placeholder("purpose")),
          eq(tables.nonces.nonce, sql.placeholder("nonce")),
        ),
      )
      .prepare(),
    request: db
      .select()
      .from(tables.requests)
      .where(eq(tables.requests.requestToken, sql.placeholder("requestToken")))
      .prepare(),
    scopeKey: db
      .select()
      .from(tables.keys)
      .where(eq(tables.keys.scopeId, sql.placeholder("scopeId")))
      .orderBy(desc(tables.keys.keyVersion))
      .prepare(),
    streamFacts: db
      .select()
      .from(tables.facts)
      .where(eq(tables.facts.streamId, sql.placeholder("streamId")))
      .orderBy(asc(tables.facts.globalSeq))
      .prepare(),
    factById: db
      .select()
      .from(tables.facts)
      .where(eq(tables.facts.factId, sql.placeholder("factId")))
      .prepare(),
    lastDeviceFact: db
      .select({ deviceSeq: tables.facts.deviceSeq, contentHash: tables.facts.contentHash })
      .from(tables.facts)
      .where(eq(tables.facts.deviceId, sql.placeholder("deviceId")))
      .orderBy(desc(tables.facts.deviceSeq))
      .limit(1)
      .prepare(),
    claim: db
      .select()
      .from(tables.claims)
      .where(
        and(
          eq(tables.claims.namespace, sql.placeholder("namespace")),
          eq(tables.claims.token, sql.placeholder("token")),
        ),
      )
      .prepare(),
    device: db
      .select()
      .from(tables.devices)
      .where(eq(tables.devices.deviceId, sql.placeholder("deviceId")))
      .prepare(),
  };
}

class UnlockedVault {
  private readonly projectionReads;
  private readonly db: ReturnType<typeof drizzle>;
  private privateKey: string;
  private signer: ReturnType<typeof createDeviceSigner> | null = null;
  private publicKey: string;
  private closed = false;
  private checkpointTree = new FactMerkleTree();
  private readonly verifiedHeads = new Map<string, VerifiedHead>();
  private blobs: BlobStore | undefined;
  private compressionLevel = 6;

  setCompressionLevel(level: 3 | 6 | 12 | 22): void {
    if (![3, 6, 12, 22].includes(level)) throw new VaultError("input");
    this.compressionLevel = level;
  }
  // High zstd levels run synchronously on the append path; reserve them for
  // large payloads where the size win can matter. Small clinical facts and
  // projections cap at level 6 so a backup-policy choice cannot add
  // milliseconds of event-loop latency to every append. The envelope records
  // compression per object, so this changes no format.
  private interactiveCompressionLevel(plaintextBytes: number): number {
    return plaintextBytes >= 262144 ? this.compressionLevel : Math.min(this.compressionLevel, 6);
  }
  private systemCache: (SystemSnapshot & { dataVersion: number }) | null = null;
  private schemaVerifiedDataVersion: number | null = null;
  private certifiedGraph?: { policy: string; through: number; dataVersion: number };
  private validateGraph?: (since: number | null, source: Vault) => void;
  private sealedLogical?: string;
  private verifiedFile?: VerifiedImage;
  private witness?: LogicalWitness;

  private constructor(
    private readonly sqlite: Database,
    private readonly vmk: Buffer,
    private descriptor: Descriptor,
    readonly path: string,
    private readonly readonly: boolean,
  ) {
    verifyDescriptorAuthentication(vmk, descriptor);
    this.db = drizzle(sqlite);
    this.projectionReads = prepareProjectionReads(this.db);
    const row = this.db
      .select()
      .from(tables.devices)
      .where(eq(tables.devices.deviceId, descriptor.deviceId))
      .get();
    if (!row) throw new VaultError("integrity");
    const device = decodeLocalDeviceRecord(row.record);
    if (device.deviceId !== descriptor.deviceId) throw new VaultError("integrity");
    this.publicKey = device.publicKey;
    const privateBytes = this.withKey("device-key-wrap/v1", (key) =>
      open(
        key,
        device.privateKey,
        deviceContext(
          descriptor,
          device.publicKey,
          device.activationState,
          device.previousDeviceId,
          device.importContentHash,
        ),
      ),
    );
    try {
      this.privateKey = new TextDecoder("utf-8", { fatal: true }).decode(privateBytes);
    } finally {
      privateBytes.fill(0);
    }
    try {
      this.signer = createDeviceSigner(this.privateKey, this.publicKey);
    } catch {
      throw new VaultError("integrity");
    }
  }

  get vaultId(): string {
    return this.descriptor.vaultId;
  }

  static async create(path: string, passphrase: string): Promise<UnlockedVault> {
    const vaultId = newId();
    const { vmk, recovery } = await createRecovery(passphrase, vaultId);
    try {
      return UnlockedVault.createWithMasterKey(path, vaultId, vmk, recovery);
    } finally {
      vmk.fill(0);
    }
  }

  static createWithMasterKey(
    path: string,
    vaultId: string,
    masterKey: Uint8Array,
    recovery: RecoveryEnvelope,
  ): UnlockedVault {
    path = localPath(path);
    decode(UuidString, vaultId);
    if (!(masterKey instanceof Uint8Array) || masterKey.length !== 32)
      throw new VaultError("input");
    if (recovery.vaultId !== vaultId) throw new VaultError("input");
    const vmk = Buffer.from(masterKey);
    let sqlite: Database | undefined;
    let claimed = false;
    try {
      const file = openSync(path, "wx", 0o600);
      claimed = true;
      closeSync(file);
      sqlite = new Database(path, { create: false, strict: true });
      sqlite.exec("PRAGMA page_size=4096");
      configure(sqlite, false);
      const vault = sqlite
        .transaction(() => {
          migrate(sqlite!);
          const descriptor = authenticateDescriptor(vmk, {
            version: 1,
            vaultId,
            deviceId: newId(),
            schemaHash: verifySchema(sqlite!),
            recovery,
            mode: "working",
          });
          const pair = generateDeviceKeys();
          const wrapping = deriveSubkey(vmk, vaultId, "device-key-wrap/v1");
          const privateBytes = Buffer.from(pair.privateKey);
          let encrypted: EncryptedEnvelope;
          try {
            encrypted = seal(wrapping, privateBytes, deviceContext(descriptor, pair.publicKey));
          } finally {
            wrapping.fill(0);
            privateBytes.fill(0);
          }
          const db = drizzle(sqlite!);
          db.insert(tables.metadata)
            .values({ key: "descriptor", record: canonicalBytes(descriptor) })
            .run();
          db.insert(tables.devices)
            .values({
              deviceId: descriptor.deviceId,
              record: encodeDeviceRecord({
                deviceId: descriptor.deviceId,
                publicKey: pair.publicKey,
                privateKey: encrypted,
                activationState: "active",
                previousDeviceId: null,
                importContentHash: null,
              }),
            })
            .run();
          db.insert(tables.nonces)
            .values({
              keyId: vaultId,
              purpose: "device-key-wrap/v1",
              nonce: Buffer.from(encrypted.nonce, "base64url"),
            })
            .run();
          const created = new UnlockedVault(sqlite!, vmk, descriptor, path, false);
          created.systemState().initialize();
          created.writeCheckpoint();
          return created;
        })
        .immediate();
      vault.verify();
      return vault;
    } catch (error) {
      try {
        sqlite?.close(true);
      } finally {
        vmk.fill(0);
        if (claimed)
          for (const suffix of ["", "-wal", "-shm", "-journal"])
            rmSync(path + suffix, { force: true });
      }
      throw error;
    }
  }

  private authenticatedProof(db = this.sqlite) {
    const bytes = readImageProof(db);
    if (!bytes) return null;
    const proof = this.withKey("verified-image/v1", (key) => decodeVerificationSeal(bytes, key));
    if (proof.vaultId !== this.vaultId || proof.schemaHash !== this.descriptor.schemaHash)
      throw new VaultError("integrity");
    return proof;
  }

  private static restoreVerifiedHeads(
    verified: UnlockedVault,
    frontier: readonly (string | null)[],
  ): VaultVerification {
    const current = verified.currentVerification();
    const tree = FactMerkleTree.fromFrontier(current.facts, frontier);
    if (tree.root() !== current.checkpoint.merkleRoot) throw new VaultError("integrity");
    const rows = verified.sqlite.query<
      {
        stream_id: string;
        scope_id: string;
        key_id: string;
        through_fact_hash: string;
        stream_seq: number | null;
      },
      []
    >(
      "SELECT p.stream_id, p.scope_id, p.key_id, p.through_fact_hash, f.stream_seq " +
        "FROM encrypted_projections p LEFT JOIN clinical_facts f " +
        "ON f.content_hash = p.through_fact_hash",
    );
    const dataVersion = verified.dataVersion();
    for (const row of rows.iterate())
      verified.verifiedHeads.set(row.stream_id, {
        head: {
          contentHash: row.through_fact_hash,
          streamSeq: row.stream_seq ?? 0,
          header: { scopeId: row.scope_id, keyId: row.key_id },
        },
        // The image proof does not say whether a stream has competing tips;
        // reads may use the head, appends must re-derive the history once.
        conflict: null,
        dataVersion,
      });
    verified.verificationCache = { ...verified.verificationStamp(), value: current };
    verified.checkpointTree = tree;
    return current;
  }

  private static openCleanFile(source: UnlockedVault, checkpoint?: unknown): UnlockedVault | null {
    if (source.descriptor.mode !== "working" || !VerifiedImage.canReadCleanFile(source.path))
      return null;
    const master = Buffer.from(source.vmk);
    const sqlite = new Database(source.path, { create: false, strict: true });
    let accepted = false;
    try {
      configure(sqlite, true);
      const result = sqlite
        .transaction(() => {
          if (
            sqlite.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()
              ?.journal_mode !== "wal"
          )
            return null;
          const image = VerifiedImage.capture(sqlite, source.path);
          if (!image) return null;
          const descriptor = readDescriptor(sqlite);
          if (!canonicalBytes(descriptor).equals(canonicalBytes(source.descriptor))) return null;
          const opened = new UnlockedVault(sqlite, master, descriptor, source.path, false);
          const receipt = opened.authenticatedProof();
          if (receipt?.image === image.digest && receipt.deviceId === opened.deviceId) {
            const current = UnlockedVault.restoreVerifiedHeads(opened, receipt.frontier);
            opened.certifiedGraph = {
              policy: receipt.policy,
              through: current.facts,
              dataVersion: opened.verificationStamp().dataVersion,
            };
            opened.sealedLogical = receipt.logical;
          } else {
            opened.verifyInternal(true, true);
            if (!VerifiedImage.capture(sqlite, source.path)?.unchangedFrom(image))
              throw new VaultError("integrity");
            opened.verifiedFile = image;
          }
          if (checkpoint !== undefined) opened.verifyCheckpoint(checkpoint);
          return opened;
        })
        .immediate();
      if (result) {
        configure(sqlite, false);
        accepted = true;
      }
      return result;
    } finally {
      if (!accepted) {
        sqlite.close(true);
        master.fill(0);
      }
    }
  }

  static loadWithMasterKey(
    path: string,
    masterKey: Uint8Array,
    readonly: boolean,
    repair: boolean,
    checkpoint?: unknown,
  ): UnlockedVault {
    path = localPath(path);
    if (!(masterKey instanceof Uint8Array) || masterKey.length !== 32)
      throw new VaultError("input");
    let sqlite: Database | undefined;
    let master: Buffer | undefined = Buffer.from(masterKey);
    let candidate: UnlockedVault | undefined;
    try {
      const reader = openVaultReader(path);
      sqlite = reader.sqlite;
      const { descriptor } = reader;
      candidate = new UnlockedVault(sqlite, master, descriptor, path, true);
      if (!readonly && !repair) {
        const opened = UnlockedVault.openCleanFile(candidate, checkpoint);
        if (opened) {
          candidate.close();
          return opened;
        }
      }
      candidate.read(() => {
        candidate!.verifyInternal(!repair);
        if (checkpoint !== undefined) candidate!.verifyCheckpoint(checkpoint);
      });
      if (readonly) return candidate;
      master = Buffer.from(master);
      candidate.close();
      candidate = undefined;
      sqlite = new Database(path, { create: false, strict: true });
      configure(sqlite, false);
      candidate = new UnlockedVault(sqlite, master, descriptor, path, false);
      candidate.read(() => {
        candidate!.verifyInternal(!repair);
        if (checkpoint !== undefined) candidate!.verifyCheckpoint(checkpoint);
      });
      return candidate;
    } catch (error) {
      try {
        candidate?.close();
      } finally {
        try {
          sqlite?.close(true);
        } finally {
          master?.fill(0);
        }
      }
      throw error;
    }
  }

  static async load(
    path: string,
    passphrase: string,
    readonly: boolean,
    repair: boolean,
    checkpoint?: unknown,
  ): Promise<UnlockedVault> {
    path = localPath(path);
    let sqlite: Database | undefined;
    let master: Buffer | undefined;
    let candidate: UnlockedVault | undefined;
    try {
      const reader = openVaultReader(path);
      sqlite = reader.sqlite;
      const { descriptor } = reader;
      master = await unlockRecovery(descriptor.recovery, passphrase);
      const recoveryId = Schema.decodeUnknownSync(Schema.Struct({ vaultId: UuidString }))(
        descriptor.recovery,
      ).vaultId;
      if (recoveryId !== descriptor.vaultId) throw new VaultError("integrity");
      candidate = new UnlockedVault(sqlite, master, descriptor, path, true);
      if (!readonly && !repair) {
        const opened = UnlockedVault.openCleanFile(candidate, checkpoint);
        if (opened) {
          candidate.close();
          return opened;
        }
      }
      candidate.read(() => {
        candidate!.verifyInternal(!repair);
        if (checkpoint !== undefined) candidate!.verifyCheckpoint(checkpoint);
      });
      if (readonly) return candidate;
      master = Buffer.from(master);
      candidate.close();
      candidate = undefined;
      sqlite = new Database(path, { create: false, strict: true });
      configure(sqlite, false);
      candidate = new UnlockedVault(sqlite, master, descriptor, path, false);
      candidate.read(() => {
        candidate!.verifyInternal(!repair);
        if (checkpoint !== undefined) candidate!.verifyCheckpoint(checkpoint);
      });
      return candidate;
    } catch (error) {
      try {
        candidate?.close();
      } finally {
        try {
          sqlite?.close(true);
        } finally {
          master?.fill(0);
        }
      }
      throw error;
    }
  }

  validateOnOpen(
    policy: string,
    validate: (since: number | null, source: Vault) => void,
    forceFull = false,
  ): VaultVerification {
    if (!policy || policy.length > 128) throw new VaultError("input");
    if (this.readonly || this.descriptor.mode !== "working" || this.sqlite.inTransaction) {
      return this.read(() => {
        const verified = this.verifyInternal(true, forceFull);
        validate(null, this);
        return verified;
      });
    }
    const initialProof = !this.witness && !this.sealedLogical;
    const checkpointed = initialProof && VerifiedImage.checkpoint(this.sqlite);
    return this.sqlite
      .transaction(() => {
        const verified = this.verifyInternal(true, forceFull);
        const dataVersion = this.verificationStamp().dataVersion;
        const graph = this.certifiedGraph;
        const since =
          !forceFull &&
          graph?.policy === policy &&
          graph.dataVersion === dataVersion &&
          graph.through >= 0
            ? graph.through
            : null;
        if (initialProof && checkpointed) {
          const image = VerifiedImage.capture(this.sqlite, this.path);
          if (image) {
            const logical = this.verifyInitialImage(validate, image);
            const finalImage = VerifiedImage.capture(this.sqlite, this.path);
            if (!finalImage?.unchangedFrom(image)) throw new VaultError("integrity");
            this.witness = LogicalWitness.start(this.sqlite, logical);
          }
        }
        if ((!initialProof || !this.witness) && since !== verified.facts) validate(since, this);
        if (this.sealedLogical)
          this.witness ??= LogicalWitness.start(this.sqlite, this.sealedLogical);
        this.certifiedGraph = { policy, through: verified.facts, dataVersion };
        this.validateGraph = validate;
        return verified;
      })
      .immediate();
  }

  private verifyInitialImage(
    validate: (since: number | null, source: Vault) => void,
    image: VerifiedImage,
  ): string {
    const fresh = new Database(this.path, { readonly: true, create: false, strict: true });
    const master = Buffer.from(this.vmk);
    try {
      configure(fresh, true);
      return fresh
        .transaction(() => {
          const descriptor = readDescriptor(fresh);
          if (!canonicalBytes(descriptor).equals(canonicalBytes(this.descriptor)))
            throw new VaultError("integrity");
          const snapshot = new UnlockedVault(fresh, master, descriptor, this.path, true);
          if (this.verifiedFile?.digest === image.digest)
            UnlockedVault.restoreVerifiedHeads(snapshot, this.checkpointTree.frontierHashes());
          else snapshot.verifyInternal(true, true);
          validate(null, snapshot);
          return LogicalWitness.digest(fresh);
        })
        .deferred();
    } finally {
      fresh.close(true);
      master.fill(0);
    }
  }

  private certifyOnClose(): void {
    const graph = this.certifiedGraph;
    if (
      !graph ||
      !this.validateGraph ||
      !this.witness ||
      this.sqlite.inTransaction ||
      this.descriptor.mode !== "working" ||
      !VerifiedImage.checkpoint(this.sqlite)
    )
      return;
    const validate = this.validateGraph;
    const witness = this.witness;
    this.sqlite
      .transaction(() => {
        const current = this.verifyInternal(true);
        if (graph.dataVersion !== this.verificationStamp().dataVersion) return;
        if (graph.through !== current.facts)
          validate(graph.through < 0 ? null : graph.through, this);
        const image = VerifiedImage.capture(this.sqlite, this.path);
        if (!image) return;
        using fresh = new Database(this.path, { readonly: true, create: false, strict: true });
        configure(fresh, true);
        const logical = fresh
          .transaction(() => {
            if (!canonicalBytes(readDescriptor(fresh)).equals(canonicalBytes(this.descriptor)))
              return null;
            this.authenticatedProof(fresh);
            const integrity = fresh
              .query<{ integrity_check: string }, []>("PRAGMA integrity_check")
              .all();
            if (
              integrity.length !== 1 ||
              integrity[0]?.integrity_check !== "ok" ||
              fresh.query("PRAGMA foreign_key_check").get()
            )
              return null;
            return witness.finish(fresh);
          })
          .deferred();
        if (!logical || !VerifiedImage.capture(this.sqlite, this.path)?.unchangedFrom(image))
          return;
        const proof = this.withKey("verified-image/v1", (key) =>
          encodeVerificationSeal(
            {
              version: 1,
              vaultId: this.vaultId,
              deviceId: this.deviceId,
              schemaHash: this.descriptor.schemaHash,
              image: image.digest,
              logical,
              policy: graph.policy,
              frontier: this.checkpointTree.frontierHashes(),
            },
            key,
          ),
        );
        writeImageProof(this.sqlite, proof);
      })
      .immediate();
  }

  close(): void {
    if (this.closed) return;
    try {
      if (!this.readonly) {
        this.certifyOnClose();
        this.sqlite.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
        this.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      }
    } finally {
      try {
        this.closed = true;
        this.verifiedHeads.clear();
        this.systemCache = null;
        this.blobs = undefined;
        this.sqlite.close(true);
      } finally {
        this.vmk.fill(0);
        this.privateKey = "";
        this.signer = null;
      }
    }
  }

  private sign(bytes: Uint8Array): string {
    if (!this.signer) throw new VaultError("closed");
    return this.signer(bytes);
  }

  private ensureOpen(): void {
    if (this.closed) throw new VaultError("closed");
  }
  private read<T>(work: () => T): T {
    this.ensureOpen();
    return this.sqlite.inTransaction ? work() : this.sqlite.transaction(work).deferred();
  }
  private write<T>(work: () => T, repair = false): T {
    this.ensureOpen();
    if (this.readonly || this.descriptor.mode === "snapshot") throw new VaultError("readonly");
    if (this.sqlite.inTransaction && this.writeDepth === 0) throw new VaultError("input");
    const outer = this.writeDepth === 0,
      previousTrust = this.trustedWrite,
      previousTree = this.checkpointTree;
    let verified: VerificationCache | null = null;
    try {
      const result = this.sqlite
        .transaction(() => {
          if (outer) {
            this.trustedWrite = false;
            this.verifyInternal(!repair);
            this.trustedWrite = !repair;
          }
          this.writeDepth++;
          try {
            const value = work();
            if (outer) {
              if (!this.trustedWrite) this.verifyInternal(true, true);
              verified = { ...this.verificationStamp(), value: this.currentVerification() };
            }
            return value;
          } finally {
            this.writeDepth--;
          }
        })
        .immediate();
      if (outer) {
        this.verificationCache = verified;
        if (repair && this.certifiedGraph) this.certifiedGraph.through = -1;
        this.trustedWrite = false;
      }
      return result;
    } catch (error) {
      this.verifiedHeads.clear();
      this.systemCache = null;
      this.checkpointTree = previousTree;
      this.verificationCache = null;
      this.trustedWrite = outer ? false : previousTrust;
      throw error;
    }
  }
  private withKey<T>(purpose: KeyPurpose, work: (key: Buffer) => T): T {
    const key = deriveSubkey(this.vmk, this.vaultId, purpose);
    try {
      return work(key);
    } finally {
      key.fill(0);
    }
  }
  private registerNonce(keyId: string, purpose: string, envelope: EncryptedEnvelope): void {
    this.db
      .insert(tables.nonces)
      .values({ keyId, purpose, nonce: Buffer.from(envelope.nonce, "base64url") })
      .run();
  }
  private requireNonce(keyId: string, purpose: string, envelope: EncryptedEnvelope): void {
    const present = this.projectionReads.nonce.get({
      keyId,
      purpose,
      nonce: Buffer.from(envelope.nonce, "base64url"),
    });
    if (!present) throw new VaultError("integrity");
  }

  private dataVersion(): number {
    const version = this.sqlite
      .query<{ data_version: number }, []>("PRAGMA data_version")
      .get()?.data_version;
    if (version === undefined) throw new VaultError("integrity");
    return version;
  }

  private cachedHead(streamId: string, dataVersion = this.dataVersion()): VerifiedHead | undefined {
    const entry = this.verifiedHeads.get(streamId);
    return entry?.dataVersion === dataVersion ? entry : undefined;
  }

  private rememberHead(
    streamId: string,
    history: StreamHistory,
    dataVersion = this.dataVersion(),
  ): void {
    // Only stamp the head when no concurrent external commit moved
    // data_version between reading the stream rows and recording the stamp.
    if (this.dataVersion() !== dataVersion) return;
    const head = history.head;
    this.verifiedHeads.set(streamId, {
      head: head ? projectionHead(head) : null,
      conflict: history.hasConflict,
      dataVersion,
    });
  }

  append(input: AppendCommand, reducer: ProjectionReducer): AppendResult {
    return this.write(() => {
      this.verifyInternal(true);
      const command = decodeCanonical(CommandSchema, canonicalBytes(input));
      const { mergeParents } = command;
      if (!Number.isSafeInteger(reducer.version) || reducer.version < 1)
        throw new VaultError("input");
      if ((command.type === StreamResolutionType) !== (mergeParents !== undefined))
        throw new VaultError("input");
      const requestToken = this.lookup("request-id", command.requestId);
      const fingerprint = this.lookup(
        "request-fingerprint",
        createHash("sha256").update(canonicalBytes(command)).digest("base64url"),
      ).toString("base64url");
      const replay = this.projectionReads.request.get({ requestToken });
      if (replay) {
        const result = this.decodeRequest(replay);
        if (result.fingerprint !== fingerprint) throw new VaultError("conflict");
        return result.result;
      }
      if (command.scopeId === null && (command.streamId !== null || command.expectedHead !== null))
        throw new VaultError("input");
      const scopeId = command.scopeId ?? newId();
      const streamId = command.streamId ?? (command.scopeId === null ? scopeId : newId());
      if (command.scopeId === null) this.createScope(scopeId);
      const keyRow = this.projectionReads.scopeKey.get({ scopeId });
      if (!keyRow) throw new VaultError("input");
      // Fast path: a head verified under the current data_version with no
      // known conflict needs no stream re-decryption. Anything else
      // (unknown/conflicted/stale, merge resolution) derives the full
      // history exactly as before.
      const headVersion = this.dataVersion();
      const cached = mergeParents ? undefined : this.cachedHead(streamId, headVersion);
      let history: StreamHistory | undefined;
      let conflict: ReturnType<StreamHistory["conflict"]> = null;
      let previous: ProjectionHead | DecodedFact | undefined;
      if (cached && cached.conflict === false) {
        previous = cached.head ?? undefined;
      } else {
        history = this.streamHistory(streamId);
        this.rememberHead(streamId, history, headVersion);
        conflict = history.conflict();
        previous = mergeParents
          ? conflict?.alternatives.find(({ contentHash }) => contentHash === command.expectedHead)
          : history.head;
      }
      if (
        (mergeParents ? !previous : conflict) ||
        (previous?.contentHash ?? null) !== command.expectedHead ||
        (previous && previous.header.scopeId !== scopeId)
      )
        throw new VaultError("conflict");
      if (mergeParents) {
        const otherHeads = conflict!.alternatives
          .map(({ contentHash }) => contentHash)
          .filter((head) => head !== command.expectedHead);
        if (
          mergeParents.length !== otherHeads.length ||
          mergeParents.some((head, index) => head !== otherHeads[index])
        )
          throw new VaultError("conflict");
      }
      const lastDevice = this.projectionReads.lastDeviceFact.get({
        deviceId: this.descriptor.deviceId,
      });
      const header: FactHeader = {
        vaultId: this.vaultId,
        envelopeVersion: 1,
        schemaVersion: command.schemaVersion,
        factId: newId(),
        streamId,
        streamSeq:
          (mergeParents
            ? Math.max(...conflict!.alternatives.map((alternative) => alternative.header.streamSeq))
            : ((previous && "streamSeq" in previous
                ? previous.streamSeq
                : previous?.header.streamSeq) ?? 0)) + 1,
        previousStreamHash: command.expectedHead,
        ...(mergeParents && { mergeParents }),
        scopeId,
        keyId: keyRow.keyId,
        keyVersion: keyRow.keyVersion,
        deviceId: this.descriptor.deviceId,
        deviceSeq: (lastDevice?.deviceSeq ?? 0) + 1,
        previousDeviceHash: lastDevice?.contentHash ?? null,
        typeToken: this.lookup("fact-type/v1", command.type).toString("base64url"),
      };
      const recordedAt = new Date(
        mergeParents
          ? conflict!.alternatives.reduce(
              (time, { content }) => Math.max(time, Date.parse(content.recordedAt) + 1),
              Date.now(),
            )
          : Date.now(),
      ).toISOString();
      const content = decode(ContentSchema, {
        type: command.type,
        actorId: command.actorId,
        requestId: command.requestId,
        requestFingerprint: fingerprint,
        recordedAt,
        payload: command.payload,
      });
      assertPortableFact(content);
      const patientKey = this.patientKey(keyRow);
      let record: StoredFact;
      try {
        const key = deriveSubkey(patientKey, this.vaultId, "fact/v1");
        const bytes = canonicalBytes(content, 1048576);
        try {
          const envelope = seal(
            key,
            bytes,
            factContext(header),
            header.keyVersion,
            this.interactiveCompressionLevel(bytes.length),
          );
          const hash = hashEnvelope(factContext(header), envelope);
          record = {
            header,
            envelope,
            contentHash: hash.toString("base64url"),
            signature: this.sign(hash),
          };
        } finally {
          key.fill(0);
          bytes.fill(0);
        }
      } finally {
        patientKey.fill(0);
      }
      const previousProjection = previous
        ? mergeParents
          ? (history!.projections(reducer).get(previous.contentHash) ?? null)
          : this.readProjectionCore(streamId, previous)
        : null;
      if (previous && !previousProjection) throw new VaultError("projection");
      if (mergeParents) history!.add({ header, content, contentHash: record.contentHash });
      const projected = decode(
        ProjectionSchema,
        reducer.reduce(previousProjection, { header, content, contentHash: record.contentHash }),
      );
      const result = this.persistFact(record, content);
      this.writeProjection(header, record.contentHash, reducer.version, projected);
      this.verifiedHeads.set(streamId, {
        head: projectionHead({ contentHash: record.contentHash, header }),
        conflict: false,
        dataVersion: this.dataVersion(),
      });
      return result;
    });
  }

  private persistFact(record: StoredFact, content: DecodedFact["content"]): AppendResult {
    const { header } = record;
    this.registerNonce(header.keyId, "fact/v1", record.envelope);
    this.verifiedHeads.delete(header.streamId);
    const inserted = this.db
      .insert(tables.facts)
      .values({
        factId: header.factId,
        streamId: header.streamId,
        streamSeq: header.streamSeq,
        scopeId: header.scopeId,
        keyId: header.keyId,
        deviceId: header.deviceId,
        deviceSeq: header.deviceSeq,
        contentHash: record.contentHash,
        record: encodeSignedRecord(record),
      })
      .returning({ globalSeq: tables.facts.globalSeq })
      .get();
    const result: AppendResult = {
      factId: header.factId,
      scopeId: header.scopeId,
      streamId: header.streamId,
      head: record.contentHash,
      streamSeq: header.streamSeq,
    };
    const requestToken = this.lookup("request-id", content.requestId);
    const envelope = this.withKey("system-data/v1", (key) => {
      const bytes = canonicalBytes({ fingerprint: content.requestFingerprint, result });
      try {
        return seal(key, bytes, this.requestContext(requestToken, header.factId));
      } finally {
        bytes.fill(0);
      }
    });
    this.registerNonce(this.vaultId, "system-data/v1", envelope);
    this.db
      .insert(tables.requests)
      .values({ requestToken, factId: header.factId, record: canonicalBytes(envelope) })
      .run();
    if (inserted?.globalSeq !== this.checkpointTree.size + 1) throw new VaultError("integrity");
    this.checkpointTree = this.checkpointTree.withAppend(
      Buffer.from(record.contentHash, "base64url"),
    );
    this.writeCheckpoint();
    return result;
  }

  private lookup(
    namespace: string,
    value: string,
    cache?: Map<string, Buffer>,
    lookupKey?: Uint8Array,
  ): Buffer {
    // Batch callers may memoize repeated namespace/value pairs for the
    // duration of one call; the derived index itself never changes.
    const cacheKey = cache ? namespace + "\0" + value : undefined;
    const hit = cacheKey !== undefined ? cache!.get(cacheKey) : undefined;
    if (hit) return hit;
    const token = lookupKey
      ? blindIndex(lookupKey, namespace, value)
      : this.withKey("lookup-index/v1", (key) => blindIndex(key, namespace, value));
    if (cacheKey !== undefined) cache!.set(cacheKey, token);
    return token;
  }

  private createScope(scopeId: string): void {
    const system = scopeId === this.vaultId;
    const key = system ? deriveSubkey(this.vmk, this.vaultId, "system-scope/v1") : newKey();
    try {
      const header = {
        vaultId: this.vaultId,
        scopeId,
        keyId: system ? this.vaultId : newId(),
        keyVersion: 1,
      };
      const wrapped = wrapPatientKey(this.vmk, key, header);
      this.registerNonce(this.vaultId, "patient-key-wrap/v1", wrapped.envelope);
      this.db
        .insert(tables.keys)
        .values({ keyId: header.keyId, scopeId, keyVersion: 1, record: canonicalBytes(wrapped) })
        .run();
    } finally {
      key.fill(0);
    }
  }

  private patientKey(row: KeyRow, wrappingKey?: Uint8Array): Buffer {
    const wrapped = decodeCanonical(PatientKeySchema, row.record);
    if (
      wrapped.vaultId !== this.vaultId ||
      wrapped.keyId !== row.keyId ||
      wrapped.scopeId !== row.scopeId ||
      wrapped.keyVersion !== row.keyVersion
    )
      throw new VaultError("integrity");
    const envelope = parseEnvelope(wrapped.envelope);
    this.requireNonce(this.vaultId, "patient-key-wrap/v1", envelope);
    return wrappingKey
      ? unwrapPatientKeyWithKey(wrappingKey, { ...wrapped, envelope })
      : unwrapPatientKey(this.vmk, { ...wrapped, envelope });
  }

  private streamRows(streamId: string): FactRow[] {
    return this.projectionReads.streamFacts.all({ streamId });
  }

  private streamHistory(
    streamId: string,
    lookupKey?: Uint8Array,
    wrappingKey?: Uint8Array,
  ): StreamHistory {
    const history = new StreamHistory();
    const lookupCache = new Map<string, Buffer>();
    for (const row of this.streamRows(streamId))
      history.add(this.readFact(row, undefined, lookupCache, lookupKey, wrappingKey));
    return history;
  }

  private readFact(
    row: FactRow,
    verifiers?: ReadonlyMap<string, ReturnType<typeof createDeviceVerifier>>,
    lookupCache?: Map<string, Buffer>,
    lookupKey?: Uint8Array,
    wrappingKey?: Uint8Array,
  ): DecodedFact {
    return this.readFactWithSignature(row, verifiers, lookupCache, lookupKey, wrappingKey).fact;
  }

  private readFactWithSignature(
    row: FactRow,
    verifiers?: ReadonlyMap<string, ReturnType<typeof createDeviceVerifier>>,
    lookupCache?: Map<string, Buffer>,
    lookupKey?: Uint8Array,
    wrappingKey?: Uint8Array,
    factKeyCache?: Map<string, Buffer>,
  ): { fact: DecodedFact; signature: string } {
    const record = decodeFact(row.record);
    const header = record.header;
    if (
      header.vaultId !== this.vaultId ||
      header.factId !== row.factId ||
      header.streamId !== row.streamId ||
      header.streamSeq !== row.streamSeq ||
      header.scopeId !== row.scopeId ||
      header.keyId !== row.keyId ||
      header.deviceId !== row.deviceId ||
      header.deviceSeq !== row.deviceSeq ||
      record.contentHash !== row.contentHash ||
      record.envelope.keyVersion !== header.keyVersion
    )
      throw new VaultError("integrity");
    this.requireNonce(header.keyId, "fact/v1", record.envelope);
    return {
      fact: this.openStoredFact(
        record,
        verifiers,
        lookupCache,
        lookupKey,
        wrappingKey,
        factKeyCache,
      ),
      signature: record.signature,
    };
  }

  private openStoredFact(
    record: StoredFact,
    verifiers?: ReadonlyMap<string, ReturnType<typeof createDeviceVerifier>>,
    lookupCache?: Map<string, Buffer>,
    lookupKey?: Uint8Array,
    wrappingKey?: Uint8Array,
    factKeyCache?: Map<string, Buffer>,
  ): DecodedFact {
    const { header } = record;
    const hash = hashEnvelope(factContext(header), record.envelope);
    if (
      header.vaultId !== this.vaultId ||
      record.envelope.keyVersion !== header.keyVersion ||
      hash.toString("base64url") !== record.contentHash ||
      !(verifiers
        ? verifiers.get(header.deviceId)?.(hash, record.signature)
        : verifyBytes(this.devicePublicKey(header.deviceId), hash, record.signature))
    )
      throw new VaultError("integrity");
    const cacheId = `${header.keyId}\0${header.scopeId}\0${header.keyVersion}`;
    const cachedKey = factKeyCache?.get(cacheId);
    let ephemeralKey: Buffer | undefined;
    let key: Buffer;
    if (cachedKey) {
      key = cachedKey;
    } else {
      const rowKey = this.projectionReads.key.get({ keyId: header.keyId });
      if (!rowKey || rowKey.scopeId !== header.scopeId || rowKey.keyVersion !== header.keyVersion)
        throw new VaultError("integrity");
      const patientKey = this.patientKey(rowKey, wrappingKey);
      try {
        key = deriveSubkey(patientKey, this.vaultId, "fact/v1");
      } finally {
        patientKey.fill(0);
      }
      if (factKeyCache) factKeyCache.set(cacheId, key);
      else ephemeralKey = key;
    }
    let bytes: Buffer | undefined;
    try {
      bytes = open(key, record.envelope, factContext(header));
      const content = decodeCanonical(ContentSchema, bytes);
      if (
        this.lookup("fact-type/v1", content.type, lookupCache, lookupKey).toString("base64url") !==
          header.typeToken ||
        (content.type === StreamResolutionType) !== (header.mergeParents !== undefined)
      )
        throw new VaultError("integrity");
      return { header, content, contentHash: record.contentHash };
    } finally {
      bytes?.fill(0);
      ephemeralKey?.fill(0);
    }
  }

  private requestContext(requestToken: Uint8Array, factId: string) {
    return {
      purpose: "request-result/v1",
      vaultId: this.vaultId,
      requestToken: Buffer.from(requestToken).toString("base64url"),
      factId,
    };
  }

  private decodeRequest(row: typeof tables.requests.$inferSelect) {
    const envelope = parseEnvelope(decodeCanonical(Schema.Unknown, row.record));
    this.requireNonce(this.vaultId, "system-data/v1", envelope);
    return this.withKey("system-data/v1", (key) => {
      const bytes = open(key, envelope, this.requestContext(row.requestToken, row.factId));
      try {
        return decodeCanonical(RequestContentSchema, bytes);
      } finally {
        bytes.fill(0);
      }
    });
  }

  readStream(streamId: string, beforeGlobalSeq?: number): DecodedFact[] {
    return this.read(() => {
      decode(UuidString, streamId);
      this.verifyInternal(true);
      return this.streamRows(streamId)
        .filter((row) => beforeGlobalSeq === undefined || row.globalSeq < beforeGlobalSeq)
        .map((row) => this.readFact(row))
        .toSorted(
          (a, b) =>
            a.header.streamSeq - b.header.streamSeq || (a.contentHash < b.contentHash ? -1 : 1),
        );
    });
  }

  factDeviceId(factId: string): string | undefined {
    return this.read(() => {
      this.verifyInternal(true);
      return this.db
        .select({ deviceId: tables.facts.deviceId })
        .from(tables.facts)
        .where(eq(tables.facts.factId, factId))
        .get()?.deviceId;
    });
  }

  readStreamConflict(streamId: string) {
    return this.read(() => {
      decode(UuidString, streamId);
      this.verifyInternal(true);
      if (this.cachedHead(streamId)?.conflict === false) return null;
      const history = this.streamHistory(streamId);
      this.rememberHead(streamId, history);
      return history.conflict();
    });
  }

  readDeltaStatus() {
    return this.read(() => {
      this.verifyInternal(true);
      const deviceRows = this.sqlite
        .query<{ deviceId: string; latestSeq: number }, []>(
          "SELECT device_id AS deviceId, MAX(device_seq) AS latestSeq FROM clinical_facts GROUP BY device_id ORDER BY device_id",
        )
        .all();
      const devices = deviceRows.map((row) => ({
        deviceId: row.deviceId,
        latestSeq: row.latestSeq,
        isLocal: row.deviceId === this.deviceId,
      }));
      if (!devices.some((device) => device.deviceId === this.deviceId)) {
        devices.unshift({ deviceId: this.deviceId, latestSeq: 0, isLocal: true });
      }
      const localEntry = devices.find((device) => device.isLocal);
      const multiFactStreams = this.sqlite
        .query<{ streamId: string }, []>(
          "SELECT stream_id AS streamId FROM clinical_facts GROUP BY stream_id HAVING COUNT(*) > 1 ORDER BY stream_id",
        )
        .all();
      const dataVersion = this.dataVersion();
      const pendingConflictStreamIds = multiFactStreams
        .map((row) => row.streamId)
        .filter((streamId) => {
          const cached = this.cachedHead(streamId, dataVersion);
          if (cached && cached.conflict !== null) return cached.conflict;
          const history = this.streamHistory(streamId);
          this.rememberHead(streamId, history, dataVersion);
          return history.hasConflict;
        });
      return {
        vaultId: this.vaultId,
        deviceId: this.deviceId,
        latestDeviceSeq: localEntry?.latestSeq ?? 0,
        devices,
        pendingConflictStreamIds,
      };
    });
  }

  readConflictProjections(streamId: string, reducer: ProjectionReducer) {
    return this.read(() => {
      decode(UuidString, streamId);
      this.verifyInternal(true);
      const dataVersion = this.dataVersion();
      const history = this.streamHistory(streamId);
      this.rememberHead(streamId, history, dataVersion);
      const conflict = history.conflict();
      if (!conflict) return null;
      const projections = history.projections(reducer);
      return {
        commonAncestor: {
          fact: conflict.commonAncestor,
          projection: projections.get(conflict.commonAncestor.contentHash)!,
        },
        alternatives: conflict.alternatives.map((fact) => ({
          fact,
          projection: projections.get(fact.contentHash)!,
        })),
      };
    });
  }

  readProjection(streamId: string): Projection | null {
    return this.read(() => {
      decode(UuidString, streamId);
      const dataVersion = this.dataVersion();
      const cached = this.cachedHead(streamId, dataVersion);
      if (cached) return this.readProjectionCore(streamId, cached.head ?? undefined);
      const history = this.streamHistory(streamId);
      this.rememberHead(streamId, history, dataVersion);
      return this.readProjectionCore(streamId, history.head);
    });
  }

  findExact(namespace: string, value: string): string[] {
    return this.selectExact(namespace, value, (streamId) => streamId);
  }

  countExact(namespace: string, value: string): number {
    return this.read(() => {
      this.verifyInternal(true);
      return this.sqlite
        .query<{ matches: number }, [Uint8Array, Uint8Array]>(
          "SELECT count(*) AS matches FROM lookup_tokens WHERE namespace=? AND token=?",
        )
        .get(this.lookup("lookup-namespace/v1", namespace), this.lookup(namespace, value))!.matches;
    });
  }

  private selectExact<T>(
    namespace: string,
    value: string,
    select: (streamId: string, projection: Projection) => T,
  ): T[] {
    return this.read(() => {
      this.verifyInternal(true);
      const lookupKey = deriveSubkey(this.vmk, this.vaultId, "lookup-index/v1");
      const wrappingKey = deriveSubkey(this.vmk, this.vaultId, "patient-key-wrap/v1");
      try {
        const lookupCache = new Map<string, Buffer>();
        const projectionKeyCache = new Map<string, Buffer>();
        const ns = this.lookup("lookup-namespace/v1", namespace, lookupCache, lookupKey);
        const token = this.lookup(namespace, value, lookupCache, lookupKey);
        // The (namespace, token, target_id) index yields ASCII UUIDs in JS string order.
        // Consume one joined pair of envelopes at a time; missing rows still fail validation.
        const rows = this.sqlite
          .query<
            {
              targetId: string;
              streamId: string | null;
              scopeId: string | null;
              keyId: string | null;
              throughFactHash: string | null;
              reducerVersion: number | null;
              record: Uint8Array | null;
              keyScopeId: string | null;
              keyVersion: number | null;
              keyRecord: Uint8Array | null;
            },
            [Uint8Array, Uint8Array]
          >(
            "SELECT t.target_id AS targetId, p.stream_id AS streamId, p.scope_id AS scopeId, " +
              "p.key_id AS keyId, p.through_fact_hash AS throughFactHash, " +
              "p.reducer_version AS reducerVersion, p.record AS record, " +
              "k.scope_id AS keyScopeId, k.key_version AS keyVersion, k.record AS keyRecord " +
              "FROM lookup_tokens t " +
              "LEFT JOIN encrypted_projections p ON p.stream_id = t.target_id " +
              "LEFT JOIN key_envelopes k ON k.key_id = p.key_id " +
              "WHERE t.namespace = ? AND t.token = ? ORDER BY t.target_id",
          )
          .iterate(ns, token);
        const dataVersion = this.dataVersion();
        try {
          return Array.from(rows, (joined) => {
            const streamId = joined.targetId;
            const cached = this.cachedHead(streamId, dataVersion);
            let head: ProjectionHead | DecodedFact | undefined;
            if (cached) {
              head = cached.head ?? undefined;
            } else {
              const history = this.streamHistory(streamId, lookupKey, wrappingKey);
              this.rememberHead(streamId, history, dataVersion);
              head = history.head;
            }
            if (!head) throw new VaultError("projection");
            const projectionRow =
              joined.streamId !== null &&
              joined.scopeId !== null &&
              joined.keyId !== null &&
              joined.throughFactHash !== null &&
              joined.reducerVersion !== null &&
              joined.record !== null
                ? {
                    streamId: joined.streamId,
                    scopeId: joined.scopeId,
                    keyId: joined.keyId,
                    throughFactHash: joined.throughFactHash,
                    reducerVersion: joined.reducerVersion,
                    record: Buffer.from(
                      joined.record.buffer,
                      joined.record.byteOffset,
                      joined.record.byteLength,
                    ),
                  }
                : null;
            const keyRow =
              joined.keyId !== null &&
              joined.keyScopeId !== null &&
              joined.keyVersion !== null &&
              joined.keyRecord !== null
                ? {
                    keyId: joined.keyId,
                    scopeId: joined.keyScopeId,
                    keyVersion: joined.keyVersion,
                    record: Buffer.from(
                      joined.keyRecord.buffer,
                      joined.keyRecord.byteOffset,
                      joined.keyRecord.byteLength,
                    ),
                  }
                : undefined;
            const projection = this.readProjectionCore(
              streamId,
              head,
              lookupCache,
              lookupKey,
              wrappingKey,
              projectionRow,
              keyRow,
              projectionKeyCache,
            );
            if (
              !projection?.lookups.some(
                (lookup) => lookup.namespace === namespace && lookup.value === value,
              )
            )
              throw new VaultError("projection");
            return select(streamId, projection);
          });
        } finally {
          for (const key of projectionKeyCache.values()) key.fill(0);
          projectionKeyCache.clear();
        }
      } finally {
        lookupKey.fill(0);
        wrappingKey.fill(0);
      }
    });
  }

  private readProjectionCore(
    streamId: string,
    head: Pick<ProjectionHead, "contentHash" | "header"> | undefined,
    lookupCache?: Map<string, Buffer>,
    lookupKey?: Uint8Array,
    wrappingKey?: Uint8Array,
    prefetchedRow?: typeof tables.projections.$inferSelect | null,
    prefetchedKey?: KeyRow,
    projectionKeyCache?: Map<string, Buffer>,
  ): Projection | null {
    const row =
      prefetchedRow !== undefined
        ? prefetchedRow
        : this.projectionReads.projection.get({ streamId });
    try {
      if (!row) {
        if (head) throw new VaultError("projection");
        return null;
      }
      if (!head) throw new VaultError("projection");
      const record = decodeCanonical(ProjectionRecordSchema, row.record);
      const { envelope: encoded, ...header } = record;
      const envelope = parseEnvelope(encoded);
      if (
        header.vaultId !== this.vaultId ||
        header.streamId !== streamId ||
        header.scopeId !== row.scopeId ||
        header.scopeId !== head.header.scopeId ||
        header.keyId !== row.keyId ||
        header.keyId !== head.header.keyId ||
        header.throughFactHash !== head.contentHash ||
        header.throughFactHash !== row.throughFactHash ||
        header.reducerVersion !== row.reducerVersion ||
        envelope.keyVersion !== header.keyVersion
      )
        throw new VaultError("projection");
      const keyRow =
        prefetchedKey && prefetchedKey.keyId === header.keyId
          ? prefetchedKey
          : this.projectionReads.key.get({ keyId: header.keyId });
      if (!keyRow || keyRow.scopeId !== header.scopeId || keyRow.keyVersion !== header.keyVersion)
        throw new VaultError("projection");
      this.requireNonce(header.keyId, "projection/v1", envelope);
      const cacheId = `${header.keyId}\0${header.scopeId}\0${header.keyVersion}`;
      const cachedKey = projectionKeyCache?.get(cacheId);
      let ephemeralKey: Buffer | undefined;
      let key: Buffer;
      if (cachedKey) {
        key = cachedKey;
      } else {
        const patientKey = this.patientKey(keyRow, wrappingKey);
        try {
          key = deriveSubkey(patientKey, this.vaultId, "projection/v1");
        } finally {
          patientKey.fill(0);
        }
        if (projectionKeyCache) projectionKeyCache.set(cacheId, key);
        else ephemeralKey = key;
      }
      let bytes: Buffer | undefined;
      try {
        bytes = open(key, envelope, { purpose: "projection/v1", ...header });
        const projection = decodeCanonical(ProjectionSchema, bytes);
        this.verifyProjectionTokens(row, projection, lookupCache, lookupKey);
        return projection;
      } finally {
        bytes?.fill(0);
        ephemeralKey?.fill(0);
      }
    } catch {
      throw new VaultError("projection");
    }
  }

  private writeProjection(
    header: FactHeader,
    throughFactHash: string,
    reducerVersion: number,
    projection: Projection,
  ): void {
    const keyRow = this.projectionReads.key.get({ keyId: header.keyId });
    if (!keyRow) throw new VaultError("integrity");
    const patientKey = this.patientKey(keyRow);
    const key = deriveSubkey(patientKey, this.vaultId, "projection/v1");
    const bytes = canonicalBytes(projection, 1048576);
    const metadata = {
      vaultId: this.vaultId,
      streamId: header.streamId,
      scopeId: header.scopeId,
      keyId: header.keyId,
      keyVersion: header.keyVersion,
      throughFactHash,
      reducerVersion,
    };
    try {
      const envelope = seal(
        key,
        bytes,
        { purpose: "projection/v1", ...metadata },
        header.keyVersion,
        this.interactiveCompressionLevel(bytes.length),
      );
      this.registerNonce(header.keyId, "projection/v1", envelope);
      const row = {
        streamId: header.streamId,
        scopeId: header.scopeId,
        keyId: header.keyId,
        throughFactHash,
        reducerVersion,
        record: canonicalBytes({ ...metadata, envelope }),
      };
      this.db
        .insert(tables.projections)
        .values(row)
        .onConflictDoUpdate({ target: tables.projections.streamId, set: row })
        .run();
      this.db.delete(tables.tokens).where(eq(tables.tokens.targetId, header.streamId)).run();
      this.db.delete(tables.claims).where(eq(tables.claims.targetId, header.streamId)).run();
      for (const lookup of projection.lookups) {
        const namespace = this.lookup("lookup-namespace/v1", lookup.namespace);
        const token = this.lookup(lookup.namespace, lookup.value);
        if (lookup.unique) {
          const claim = this.projectionReads.claim.get({ namespace, token });
          if (claim) throw new VaultError("conflict");
          this.db
            .insert(tables.claims)
            .values({ namespace, token, targetId: header.streamId })
            .run();
        }
        this.db
          .insert(tables.tokens)
          .values({ namespace, token, targetId: header.streamId, scopeId: header.scopeId })
          .run();
      }
    } finally {
      bytes.fill(0);
      key.fill(0);
      patientKey.fill(0);
    }
  }

  private verifyProjectionTokens(
    row: typeof tables.projections.$inferSelect,
    projection: Projection,
    lookupCache?: Map<string, Buffer>,
    lookupKey?: Uint8Array,
  ): void {
    const tokens = this.projectionReads.tokens.all({ streamId: row.streamId });
    const claims = this.projectionReads.claims.all({ streamId: row.streamId });
    if (
      tokens.length !== projection.lookups.length ||
      claims.length !== projection.lookups.filter((lookup) => lookup.unique).length
    )
      throw new VaultError("projection");
    for (const lookup of projection.lookups) {
      const namespace = this.lookup(
        "lookup-namespace/v1",
        lookup.namespace,
        lookupCache,
        lookupKey,
      );
      const token = this.lookup(lookup.namespace, lookup.value, lookupCache, lookupKey);
      if (
        !tokens.some(
          (entry) =>
            entry.scopeId === row.scopeId &&
            Buffer.compare(entry.namespace, namespace) === 0 &&
            Buffer.compare(entry.token, token) === 0,
        )
      )
        throw new VaultError("projection");
      if (
        lookup.unique &&
        !claims.some(
          (entry) =>
            Buffer.compare(entry.namespace, namespace) === 0 &&
            Buffer.compare(entry.token, token) === 0,
        )
      )
        throw new VaultError("projection");
    }
  }

  rebuildProjections(reducer: ProjectionReducer): void {
    this.write(() => {
      if (!Number.isSafeInteger(reducer.version) || reducer.version < 1)
        throw new VaultError("input");
      this.verifyInternal(false);
      this.db.delete(tables.projections).run();
      const streams = this.db
        .selectDistinct({ streamId: tables.facts.streamId })
        .from(tables.facts)
        .all();
      for (const { streamId } of streams) {
        this.replayStream(streamId, reducer);
      }
      this.verifyInternal(true);
    }, true);
  }

  private replayStream(streamId: string, reducer: ProjectionReducer) {
    const history = this.streamHistory(streamId);
    const projection = decode(ProjectionSchema, history.project(reducer).current);
    const head = history.head;
    if (!head) throw new VaultError("integrity");
    this.writeProjection(head.header, head.contentHash, reducer.version, projection);
    this.rememberHead(streamId, history);
    return history.conflict();
  }

  private replayDeltaStreams(streamIds: ReadonlySet<string>, reducer: ProjectionReducer) {
    for (const id of streamIds)
      this.db.delete(tables.projections).where(eq(tables.projections.streamId, id)).run();
    for (const id of streamIds) this.replayStream(id, reducer);
  }

  private writeCheckpoint(): SignedCheckpoint {
    const throughGlobalSeq = this.checkpointTree.size;
    const body: CheckpointBody = {
      version: 2,
      vaultId: this.vaultId,
      checkpointId: newId(),
      throughGlobalSeq,
      merkleRoot: this.checkpointTree.root(),
      signerDeviceId: this.descriptor.deviceId,
    };
    const checkpoint: SignedCheckpoint = {
      ...body,
      signature: this.sign(checkpointBytes(body)),
    };
    this.db
      .insert(tables.checkpoints)
      .values({
        checkpointId: body.checkpointId,
        throughGlobalSeq,
        record: encodeSignedRecord(checkpoint),
      })
      .run();
    return checkpoint;
  }

  verify(): VaultVerification {
    return this.read(() => this.verifyInternal(true, true));
  }

  private verifyInternal(verifyProjections: boolean, force = false): VaultVerification {
    if (!this.sqlite.inTransaction)
      return this.read(() => this.verifyInternal(verifyProjections, force));
    const stamp = this.verificationStamp();
    if (verifyProjections && !force) {
      if (this.writeDepth > 0 && this.trustedWrite) return this.currentVerification();
      const cached = this.verificationCache;
      if (cached && cached.dataVersion === stamp.dataVersion && cached.changes === stamp.changes)
        return { ...cached.value, checkpoint: { ...cached.value.checkpoint } };
    }
    this.authenticatedProof();
    const systemSnapshot = this.systemState().read();
    this.systemCache = {
      ...systemSnapshot,
      value: structuredClone(systemSnapshot.value),
      dataVersion: stamp.dataVersion,
    };
    const descriptor = readDescriptor(this.sqlite);
    verifyDescriptorAuthentication(this.vmk, descriptor);
    if (!canonicalBytes(descriptor).equals(canonicalBytes(this.descriptor)))
      throw new VaultError("integrity");
    const integrity = this.sqlite
      .query<{ integrity_check: string }, []>("PRAGMA integrity_check")
      .all();
    if (
      integrity.length !== 1 ||
      integrity[0]?.integrity_check !== "ok" ||
      this.sqlite.query("PRAGMA foreign_key_check").all().length !== 0
    )
      throw new VaultError("integrity");
    const deviceRows = this.db.select().from(tables.devices).all();
    if (!deviceRows.length || !deviceRows.some((row) => row.deviceId === descriptor.deviceId))
      throw new VaultError("integrity");
    const publicKeys = new Set<string>();
    const anchors = new Map<string, string>();
    const certificates = new Map<string, DeviceAuthorization>();
    const certifiedKeys = new Map<string, string>();
    for (const row of deviceRows) {
      const device = decodeDeviceRecord(row.record);
      if (device.deviceId !== row.deviceId || publicKeys.has(device.publicKey))
        throw new VaultError("integrity");
      publicKeys.add(device.publicKey);
      if (!("privateKey" in device)) {
        certificates.set(device.deviceId, device);
        certifiedKeys.set(device.deviceId, device.publicKey);
        continue;
      }
      if (device.authorization) {
        if (
          device.authorization.deviceId !== device.deviceId ||
          device.authorization.publicKey !== device.publicKey ||
          device.authorization.issuerDeviceId !== device.previousDeviceId
        )
          throw new VaultError("integrity");
        certificates.set(device.deviceId, device.authorization);
        certifiedKeys.set(device.deviceId, device.publicKey);
      } else anchors.set(device.deviceId, device.publicKey);
      const deviceEnvelope = parseEnvelope(device.privateKey);
      this.requireNonce(this.vaultId, "device-key-wrap/v1", deviceEnvelope);
      const bytes = this.withKey("device-key-wrap/v1", (key) =>
        open(
          key,
          deviceEnvelope,
          deviceContext(
            { ...descriptor, deviceId: device.deviceId },
            device.publicKey,
            device.activationState,
            device.previousDeviceId,
            device.importContentHash,
          ),
        ),
      );
      try {
        const privateKey = bytes.toString();
        if (device.deviceId === descriptor.deviceId) {
          if (device.publicKey !== this.publicKey || privateKey !== this.privateKey)
            throw new VaultError("integrity");
        } else {
          createDeviceSigner(privateKey, device.publicKey);
        }
      } catch {
        throw new VaultError("integrity");
      } finally {
        bytes.fill(0);
      }
    }
    for (const [deviceId, key] of certifiedKeys)
      if (verifyDeviceAuthorization(this.vaultId, certificates, anchors, deviceId) !== key)
        throw new VaultError("integrity");
    const verifiers = new Map<string, ReturnType<typeof createDeviceVerifier>>();
    try {
      for (const [deviceId, key] of [...anchors, ...certifiedKeys])
        verifiers.set(deviceId, createDeviceVerifier(key));
    } catch {
      throw new VaultError("integrity");
    }
    const scopes = new Set<string>();
    for (const row of this.db.select().from(tables.keys).all()) {
      this.patientKey(row).fill(0);
      scopes.add(row.scopeId);
    }
    const checkpoints = new Map<number, SignedCheckpoint>();
    for (const row of this.db.select().from(tables.checkpoints).all()) {
      const checkpoint = decodeSignedRecord(CheckpointSchema, row.record);
      const { signature, ...body } = checkpoint;
      decode(CheckpointBodySchema, body);
      if (
        body.checkpointId !== row.checkpointId ||
        body.throughGlobalSeq !== row.throughGlobalSeq ||
        body.vaultId !== this.vaultId ||
        checkpoints.has(body.throughGlobalSeq) ||
        !verifiers.get(body.signerDeviceId)?.(checkpointBytes(body), signature)
      )
        throw new VaultError("integrity");
      checkpoints.set(body.throughGlobalSeq, checkpoint);
    }
    const tree = new FactMerkleTree();
    if (checkpoints.get(0)?.merkleRoot !== tree.root()) throw new VaultError("integrity");
    const histories = new Map<string, StreamHistory<StreamFact>>();
    const lookupCache = new Map<string, Buffer>();
    let count = 0;
    const deviceHeads = new Map<string, { sequence: number; hash: string }>();
    const query =
      "SELECT global_seq AS globalSeq,fact_id AS factId,stream_id AS streamId,stream_seq AS streamSeq,scope_id AS scopeId,key_id AS keyId,device_id AS deviceId,device_seq AS deviceSeq,content_hash AS contentHash,record FROM clinical_facts ORDER BY global_seq";
    for (const row of this.sqlite.query<FactRow, []>(query).iterate()) {
      const fact = this.readFact(row, verifiers, lookupCache);
      const streamId = fact.header.streamId;
      const deviceHead = deviceHeads.get(fact.header.deviceId);
      if (
        row.globalSeq !== ++count ||
        fact.header.deviceSeq !== (deviceHead?.sequence ?? 0) + 1 ||
        fact.header.previousDeviceHash !== (deviceHead?.hash ?? null)
      )
        throw new VaultError("integrity");
      const history = histories.get(streamId) ?? new StreamHistory<StreamFact>();
      history.add({ header: fact.header, contentHash: fact.contentHash });
      histories.set(streamId, history);
      deviceHeads.set(fact.header.deviceId, {
        sequence: fact.header.deviceSeq,
        hash: fact.contentHash,
      });
      tree.append(Buffer.from(fact.contentHash, "base64url"));
      if (checkpoints.get(count)?.merkleRoot !== tree.root()) throw new VaultError("integrity");
      const token = this.lookup("request-id", fact.content.requestId);
      const request = this.projectionReads.request.get({ requestToken: token });
      if (!request || request.factId !== fact.header.factId) throw new VaultError("integrity");
      const replay = this.decodeRequest(request);
      const expected: AppendResult = {
        factId: fact.header.factId,
        scopeId: fact.header.scopeId,
        streamId: fact.header.streamId,
        head: fact.contentHash,
        streamSeq: fact.header.streamSeq,
      };
      if (
        replay.fingerprint !== fact.content.requestFingerprint ||
        !canonicalBytes(replay.result).equals(canonicalBytes(expected))
      )
        throw new VaultError("integrity");
    }
    if (
      checkpoints.size !== count + 1 ||
      this.db
        .select({ count: sql<number>`count(*)` })
        .from(tables.requests)
        .get()?.count !== count
    )
      throw new VaultError("integrity");
    if (verifyProjections) {
      if (
        this.db
          .select({ count: sql<number>`count(*)` })
          .from(tables.projections)
          .get()?.count !== histories.size
      )
        throw new VaultError("projection");
      for (const [streamId, history] of histories)
        if (!this.readProjectionCore(streamId, history.head)) throw new VaultError("projection");
    }
    const checkpoint = checkpoints.get(count);
    if (!checkpoint) throw new VaultError("integrity");
    this.blobStore().verify();
    this.deviceRecords().verify();
    verifySnapshotManifest(
      this.sqlite,
      checkpoint,
      this.publicKey,
      this.descriptor.mode === "snapshot",
      this.descriptor.deviceId,
    );
    const result = { facts: count, scopes: scopes.size, projections: histories.size, checkpoint };
    if (verifyProjections) {
      this.verifiedHeads.clear();
      for (const [streamId, history] of histories) {
        const head = history.head;
        if (head)
          this.verifiedHeads.set(streamId, {
            head: projectionHead(head),
            conflict: history.hasConflict,
            dataVersion: stamp.dataVersion,
          });
      }
      this.verificationCache = { ...stamp, value: result };
      this.checkpointTree = tree;
      if (this.writeDepth > 0) this.trustedWrite = true;
    }
    return { ...result, checkpoint: { ...checkpoint } };
  }

  createVerifiedCopy(
    directory: string,
    options: { snapshot?: boolean; expectedSnapshotHash?: string } = {},
  ): { path: string; sha256: string; checkpoint: SignedCheckpoint; snapshotHash?: string } {
    this.ensureOpen();
    const destination = resolve(directory);
    if (this.sqlite.inTransaction || !statSync(destination).isDirectory())
      throw new VaultError("input");
    // Reuse the verification stamp when nothing changed since the last full
    // verification; the copy itself is still fully verified below.
    this.read(() => this.verifyInternal(true));
    const id = newId();
    const staging = mkdtempSync(join(destination, ".vault-copy-"));
    const partial = join(staging, "vault.partial");
    try {
      this.sqlite.query("VACUUM INTO ?").run(partial);
      chmodSync(partial, 0o600);
      let snapshotHash: string | undefined;
      const check = (
        readonly: boolean,
        sealSnapshot: boolean,
        discardAudio = false,
      ): VaultVerification => {
        const sqlite = new Database(partial, {
          readonly: readonly && !discardAudio,
          create: false,
          strict: true,
        });
        const master = Buffer.from(this.vmk);
        let copy: UnlockedVault | undefined;
        try {
          configure(sqlite, true);
          if (!readonly || discardAudio) sqlite.exec("PRAGMA synchronous=FULL");
          copy = new UnlockedVault(sqlite, master, readDescriptor(sqlite), partial, readonly);
          if (discardAudio) copy.discardCopiedAudio();
          const verified = copy.verify();
          if (
            options.expectedSnapshotHash &&
            copy.verifySnapshot().contentHash !== options.expectedSnapshotHash
          )
            throw new VaultError("integrity");
          if (sealSnapshot) {
            const snapshotDescriptor = authenticateDescriptor(copy.vmk, {
              ...copy.descriptor,
              mode: "snapshot",
            });
            sqlite
              .transaction(() => {
                copy!.db
                  .update(tables.metadata)
                  .set({ record: canonicalBytes(snapshotDescriptor) })
                  .where(eq(tables.metadata.key, "descriptor"))
                  .run();
                sealSnapshotManifest(
                  sqlite,
                  verified.checkpoint,
                  copy!.privateKey,
                  copy!.descriptor.deviceId,
                );
              })
              .immediate();
            copy.descriptor = snapshotDescriptor;
            snapshotHash = copy.verifySnapshot().contentHash;
          }
          return verified;
        } finally {
          try {
            if (copy) copy.close();
            else sqlite.close(true);
          } finally {
            master.fill(0);
          }
        }
      };
      let verification = check(
        !options.snapshot,
        options.snapshot ?? false,
        !options.expectedSnapshotHash,
      );
      if (options.snapshot) verification = check(true, false);
      const handle = openSync(partial, "r+");
      try {
        fsyncSync(handle);
      } finally {
        closeSync(handle);
      }
      const sha256 = fileHash(partial);
      const path = join(
        destination,
        this.vaultId +
          "-g" +
          verification.facts +
          "-" +
          sha256.slice(0, 12) +
          "-" +
          id +
          ".plumavault",
      );
      linkSync(partial, path);
      return {
        path,
        sha256,
        checkpoint: verification.checkpoint,
        ...(snapshotHash && { snapshotHash }),
      };
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  readConsistently<T>(work: () => T): T {
    return this.read(work);
  }

  readProjections(
    namespace: string,
    value: string,
  ): Array<{ streamId: string; projection: Projection }> {
    return this.selectExact(namespace, value, (streamId, projection) => ({ streamId, projection }));
  }

  private systemState(): SystemStateStore {
    return new SystemStateStore(this.sqlite, this.vaultId, (work) =>
      this.withKey("system-data/v1", work),
    );
  }

  readSystemStateIdentity(): { revision: number; snapshotId: string } {
    return this.read(() => {
      const dataVersion = this.dataVersion();
      if (this.schemaVerifiedDataVersion !== dataVersion) {
        verifySchema(this.sqlite);
        this.schemaVerifiedDataVersion = dataVersion;
      }
      const cached = this.systemCache;
      if (cached && cached.dataVersion === dataVersion)
        return { revision: cached.revision, snapshotId: cached.snapshotId };
      const snapshot = this.systemState().read();
      this.systemCache = {
        ...snapshot,
        value: structuredClone(snapshot.value),
        dataVersion,
      };
      return { revision: snapshot.revision, snapshotId: snapshot.snapshotId };
    });
  }

  readSystemState(): SystemSnapshot {
    return this.read(() => {
      const dataVersion = this.dataVersion();
      // Schema fingerprint once per data_version: our own writes never
      // change DDL, and any external commit (DDL included) moves
      // data_version and forces re-verification here.
      if (this.schemaVerifiedDataVersion !== dataVersion) {
        verifySchema(this.sqlite);
        this.schemaVerifiedDataVersion = dataVersion;
      }
      // Auth-state cache keyed by data_version (external commits move it)
      // and cleared on local replaceSystemState/close/rollback — never TTL.
      const cached = this.systemCache;
      if (cached && cached.dataVersion === dataVersion)
        return {
          revision: cached.revision,
          snapshotId: cached.snapshotId,
          value: structuredClone(cached.value),
        };
      const snapshot = this.systemState().read();
      this.systemCache = {
        ...snapshot,
        value: structuredClone(snapshot.value),
        dataVersion,
      };
      return snapshot;
    });
  }

  replaceSystemState(
    expectedRevision: number,
    value: unknown,
    audit: readonly { command: AppendCommand; reducer: ProjectionReducer }[] = [],
  ): number {
    return this.write(() => {
      this.verifyInternal(true);
      const revision = this.systemState().replace(expectedRevision, value);
      this.systemCache = null;
      for (const entry of audit) this.appendSystem(entry.command, entry.reducer);
      return revision;
    });
  }

  get deviceId(): string {
    return this.descriptor.deviceId;
  }

  sealGoogleCalendar(owner: string, value: unknown): EncryptedEnvelope {
    return this.write(() => {
      const bytes = canonicalBytes(value);
      const purpose = "google-calendar/v1";
      try {
        return this.withKey(purpose, (key) => {
          const envelope = seal(key, bytes, { purpose, vaultId: this.vaultId, owner });
          this.registerNonce(this.vaultId, purpose, envelope);
          return envelope;
        });
      } finally {
        bytes.fill(0);
      }
    });
  }

  openGoogleCalendar<T>(owner: string, encoded: unknown, schema: Schema.Codec<T>): T {
    return this.read(() => {
      const purpose = "google-calendar/v1";
      const envelope = parseEnvelope(encoded);
      this.requireNonce(this.vaultId, purpose, envelope);
      return this.withKey(purpose, (key) => {
        const bytes = open(key, envelope, { purpose, vaultId: this.vaultId, owner });
        try {
          return decodeCanonical(schema, bytes);
        } finally {
          bytes.fill(0);
        }
      });
    });
  }

  googleCalendarIdentifier(value: string): string {
    this.ensureOpen();
    return this.withKey("google-calendar-identifier/v1", (key) =>
      createHmac("sha256", key).update(value).digest("hex"),
    );
  }

  authSecret(): string {
    this.ensureOpen();
    return this.withKey("auth-session/v1", (key) => key.toString("base64url"));
  }

  async withMasterKey<A>(work: (vmk: Buffer) => Promise<A> | A): Promise<A> {
    this.ensureOpen();
    const copy = Buffer.from(this.vmk);
    try {
      return await work(copy);
    } finally {
      copy.fill(0);
    }
  }

  updateRecoveryEnvelope(
    recovery: RecoveryEnvelope,
    audit: readonly { command: AppendCommand; reducer: ProjectionReducer }[] = [],
  ): void {
    if (this.sqlite.inTransaction) throw new VaultError("input");
    this.ensureOpen();
    if (this.readonly) throw new VaultError("readonly");
    if (recovery.vaultId !== this.vaultId) throw new VaultError("input");
    const descriptor = this.descriptor;
    const next = authenticateDescriptor(this.vmk, { ...descriptor, recovery });
    this.write(() => {
      if (this.descriptor !== descriptor) throw new VaultError("conflict");
      this.verifyInternal(true);
      for (const entry of audit) this.appendSystem(entry.command, entry.reducer);
      this.db
        .update(tables.metadata)
        .set({ record: canonicalBytes(next) })
        .where(eq(tables.metadata.key, "descriptor"))
        .run();
    });
    this.descriptor = next;
  }

  async changeRecoveryPassphrase(
    currentPassphrase: string,
    newPassphrase: string,
    audit: readonly { command: AppendCommand; reducer: ProjectionReducer }[] = [],
  ): Promise<void> {
    if (this.sqlite.inTransaction) throw new VaultError("input");
    this.ensureOpen();
    if (this.readonly) throw new VaultError("readonly");
    const descriptor = this.descriptor;
    const master = await unlockRecovery(descriptor.recovery, currentPassphrase);
    try {
      this.ensureOpen();
      if (!master.equals(this.vmk)) throw new VaultError("integrity");
      const { recovery } = await rewrapRecovery(master, newPassphrase, this.vaultId);
      const next = authenticateDescriptor(this.vmk, { ...descriptor, recovery });
      this.write(() => {
        if (this.descriptor !== descriptor) throw new VaultError("conflict");
        this.verifyInternal(true);
        for (const entry of audit) this.appendSystem(entry.command, entry.reducer);
        this.db
          .update(tables.metadata)
          .set({ record: canonicalBytes(next) })
          .where(eq(tables.metadata.key, "descriptor"))
          .run();
      });
      this.descriptor = next;
    } finally {
      master.fill(0);
    }
  }

  appendSystem(input: AppendCommand, reducer: ProjectionReducer): AppendResult {
    return this.write(() => {
      this.verifyInternal(true);
      if (input.scopeId !== null || input.streamId !== null || input.expectedHead !== null)
        throw new VaultError("input");
      const scope = this.db
        .select()
        .from(tables.keys)
        .where(eq(tables.keys.scopeId, this.vaultId))
        .get();
      if (!scope) this.createScope(this.vaultId);
      return this.append({ ...input, scopeId: this.vaultId }, reducer);
    });
  }

  verifyCheckpoint(input: unknown): { throughGlobalSeq: number; currentGlobalSeq: number } {
    return this.read(() => {
      const checkpoint = decode(CheckpointSchema, input);
      const { signature, ...body } = checkpoint;
      const current = this.verifyInternal(true);
      if (
        body.vaultId !== this.vaultId ||
        body.throughGlobalSeq > current.facts ||
        !verifyBytes(this.devicePublicKey(body.signerDeviceId), checkpointBytes(body), signature)
      )
        throw new VaultError("integrity");
      const row = this.db
        .select()
        .from(tables.checkpoints)
        .where(eq(tables.checkpoints.throughGlobalSeq, body.throughGlobalSeq))
        .get();
      if (!row || decodeSignedRecord(CheckpointSchema, row.record).merkleRoot !== body.merkleRoot)
        throw new VaultError("integrity");
      return { throughGlobalSeq: body.throughGlobalSeq, currentGlobalSeq: current.facts };
    });
  }

  transaction<T>(work: (vault: Vault) => T): T {
    return this.write(() => {
      const result = work(this);
      if (
        result !== null &&
        (typeof result === "object" || typeof result === "function") &&
        "then" in result &&
        typeof result.then === "function"
      ) {
        void Promise.resolve(result).catch(() => undefined);
        throw new VaultError("input");
      }
      return result;
    });
  }

  snapshotVerifier(checkpoint: SignedCheckpoint, snapshotHash: string) {
    this.ensureOpen();
    const { deviceId: signerDeviceId, vaultId } = this.descriptor;
    const publicKey = this.publicKey;
    return (path: string): void => {
      const reader = openVaultReader(path);
      using sqlite = reader.sqlite;
      const { descriptor } = reader;
      if (
        descriptor.vaultId !== vaultId ||
        descriptor.deviceId !== signerDeviceId ||
        descriptor.mode !== "snapshot"
      )
        throw new VaultError("integrity");
      const manifest = verifySnapshotManifest(sqlite, checkpoint, publicKey, true, signerDeviceId);
      if (manifest?.contentHash !== snapshotHash) throw new VaultError("integrity");
    };
  }

  verifySnapshot(): SnapshotManifest {
    return this.read(() => {
      const checkpoint = this.verifyInternal(true).checkpoint;
      const manifest = verifySnapshotManifest(
        this.sqlite,
        checkpoint,
        this.publicKey,
        true,
        this.descriptor.deviceId,
      );
      if (!manifest) throw new VaultError("integrity");
      return manifest;
    });
  }

  readRequest(requestId: string): { result: AppendResult; fact: DecodedFact } | null {
    return this.read(() => {
      this.verifyInternal(true);
      const row = this.projectionReads.request.get({
        requestToken: this.lookup("request-id", decode(CommandSchema.fields.requestId, requestId)),
      });
      if (!row) return null;
      const { result } = this.decodeRequest(row);
      const factRow = this.projectionReads.factById.get({ factId: result.factId });
      if (!factRow) throw new VaultError("integrity");
      const fact = this.readFact(factRow);
      if (fact.header.streamId !== result.streamId || fact.contentHash !== result.head)
        throw new VaultError("integrity");
      return { result, fact };
    });
  }

  private blobStore(): BlobStore {
    return (this.blobs ??= new BlobStore(
      this.sqlite,
      this.vaultId,
      this.path,
      (header, purpose, work) => {
        const row = this.db
          .select()
          .from(tables.keys)
          .where(eq(tables.keys.keyId, header.keyId))
          .get();
        if (!row || row.scopeId !== header.scopeId || row.keyVersion !== header.keyVersion)
          throw new VaultError("integrity");
        const patientKey = this.patientKey(row);
        const key = deriveSubkey(patientKey, this.vaultId, purpose);
        try {
          return work(key);
        } finally {
          key.fill(0);
          patientKey.fill(0);
        }
      },
      (keyId, purpose, envelope) => this.registerNonce(keyId, purpose, envelope),
      (keyId, purpose, envelope) => this.requireNonce(keyId, purpose, envelope),
      (bytes) => this.interactiveCompressionLevel(bytes),
    ));
  }

  writeBlob(
    scopeId: string,
    blobId: string,
    chunks: Iterable<Uint8Array>,
    options?: BlobWriteOptions,
  ): BlobInfo {
    return this.write(() => {
      this.verifyInternal(true);
      const row = this.db
        .select()
        .from(tables.keys)
        .where(eq(tables.keys.scopeId, scopeId))
        .orderBy(desc(tables.keys.keyVersion))
        .get();
      if (!row) throw new VaultError("input");
      return this.blobStore().write(
        { scopeId, blobId, keyId: row.keyId, keyVersion: row.keyVersion },
        chunks,
        options,
      );
    });
  }

  purgeExpiredBlobs(options: BlobPurgeOptions = {}): BlobPurgeReport {
    if (this.sqlite.inTransaction) throw new VaultError("input");
    return this.write(() =>
      this.blobStore().purgeExpiredBlobs(options, () => this.durableBlobReferences()),
    );
  }

  private durableBlobReferences(): Set<string> {
    // Only blob-referencing fact types are decrypted; purging expired
    // audio no longer decrypts the whole clinical history.
    const references = new Set<string>();
    const tokens = blobReferencingFactTypes.map((type) =>
      this.lookup("fact-type/v1", type).toString("base64url"),
    );
    const lookupCache = new Map<string, Buffer>();
    for (const row of this.sqlite
      .query<FactRow, [string]>(
        `SELECT global_seq AS globalSeq, fact_id AS factId, stream_id AS streamId,
                stream_seq AS streamSeq, scope_id AS scopeId, key_id AS keyId,
                device_id AS deviceId, device_seq AS deviceSeq, content_hash AS contentHash, record
           FROM clinical_facts
           WHERE json_extract(CAST(substr(record, ${deviceSignatureBytes + 1}) AS TEXT),
                              '$.header.typeToken') IN (SELECT value FROM json_each(?))
           ORDER BY global_seq`,
      )
      .iterate(JSON.stringify(tokens))) {
      const id = factBlob(this.readFact(row, undefined, lookupCache));
      if (id) references.add(id);
    }
    return references;
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-private-class-members -- Snapshot creation calls copy.discardCopiedAudio() on another Vault instance before export.
  private discardCopiedAudio(): void {
    const audioIds = this.blobStore().ephemeralIds();
    if (audioIds.length === 0) return;
    const references = this.durableBlobReferences();
    if (audioIds.some((id) => references.has(id))) throw new VaultError("integrity");
    this.sqlite.exec("DELETE FROM ephemeral_blob_manifests");
  }

  blobInfo(blobId: string): BlobInfo {
    return this.read(() => this.blobStore().info(blobId));
  }

  readBlob(blobId: string, maximumBytes?: number): Buffer {
    return this.read(() => this.blobStore().readAll(blobId, maximumBytes));
  }

  readAudioRange(blobId: string, start: number, end: number): Buffer {
    return this.read(() => this.blobStore().readAudioRange(blobId, start, end));
  }

  *readBlobChunks(blobId: string): Generator<Buffer> {
    this.ensureOpen();
    for (const chunk of this.blobStore().read(blobId)) {
      try {
        this.ensureOpen();
      } catch (error) {
        chunk.fill(0);
        throw error;
      }
      yield chunk;
    }
  }

  withClinicalArchiveKey<A>(work: (key: Buffer) => A): A {
    this.ensureOpen();
    return this.withKey("clinical-archive/v1", work);
  }

  /** Coarse cache invalidator for in-process readers; exact clinical sources are rechecked on any change. */
  verifiedFactRoot(): string {
    return this.read(() => this.verifyInternal(true).checkpoint.merkleRoot);
  }

  clinicalArchiveIdentity() {
    return {
      vaultId: this.vaultId,
      checkpoint: this.verifyInternal(true).checkpoint,
      publicKey: this.publicKey,
      recovery: this.descriptor.recovery,
    };
  }

  signClinicalArchiveDigest(digest: Uint8Array): string {
    this.ensureOpen();
    if (digest.byteLength !== 32) throw new VaultError("input");
    return this.sign(Buffer.concat([Buffer.from("pluma/clinical-archive/v1\0"), digest]));
  }

  latestFactAnchor(): { globalSeq: number; contentHash: string | null } {
    return this.read(() => {
      this.verifyInternal(true);
      const row = this.sqlite
        .query<{ globalSeq: number; contentHash: string }, []>(
          "SELECT global_seq AS globalSeq, content_hash AS contentHash FROM clinical_facts ORDER BY global_seq DESC LIMIT 1",
        )
        .get();
      return row
        ? { globalSeq: row.globalSeq, contentHash: row.contentHash }
        : { globalSeq: 0, contentHash: null };
    });
  }

  factContentHashAt(globalSeq: number): string | null {
    if (!Number.isSafeInteger(globalSeq) || globalSeq < 0) throw new VaultError("input");
    if (globalSeq === 0) return null;
    return this.read(() => {
      this.verifyInternal(true);
      const row = this.sqlite
        .query<{ contentHash: string }, [number]>(
          "SELECT content_hash AS contentHash FROM clinical_facts WHERE global_seq = ?",
        )
        .get(globalSeq);
      return row?.contentHash ?? null;
    });
  }

  visitFacts(
    visitor: (
      fact: DecodedFact,
      evidence: { signature: string; publicKey: string; globalSeq: number },
    ) => boolean | void,
    order: "oldest" | "newest" = "oldest",
    afterGlobalSeq = 0,
    throughGlobalSeq?: number,
  ): void {
    this.read(() => {
      this.verifyInternal(true);
      if (!Number.isSafeInteger(afterGlobalSeq) || afterGlobalSeq < 0)
        throw new VaultError("input");
      if (
        throughGlobalSeq !== undefined &&
        (!Number.isSafeInteger(throughGlobalSeq) || throughGlobalSeq < 0)
      )
        throw new VaultError("input");
      if (throughGlobalSeq !== undefined && throughGlobalSeq <= afterGlobalSeq) return;
      const lookupKey = deriveSubkey(this.vmk, this.vaultId, "lookup-index/v1");
      const wrappingKey = deriveSubkey(this.vmk, this.vaultId, "patient-key-wrap/v1");
      const lookupCache = new Map<string, Buffer>();
      const factKeyCache = new Map<string, Buffer>();
      const deviceKeys = new Map<string, string>();
      const verifiers = new Map<string, ReturnType<typeof createDeviceVerifier>>();
      const getPublicKey = (deviceId: string) => {
        let key = deviceKeys.get(deviceId);
        if (!key) {
          key = this.devicePublicKey(deviceId);
          deviceKeys.set(deviceId, key);
          verifiers.set(deviceId, createDeviceVerifier(key));
        }
        return key;
      };
      try {
        const direction = order === "newest" ? "DESC" : "ASC";
        const rows =
          throughGlobalSeq === undefined
            ? this.sqlite
                .query<Omit<FactRow, "record"> & { record: Uint8Array }, [number]>(
                  "SELECT global_seq AS globalSeq, fact_id AS factId, stream_id AS streamId, stream_seq AS streamSeq, scope_id AS scopeId, key_id AS keyId, device_id AS deviceId, device_seq AS deviceSeq, content_hash AS contentHash, record FROM clinical_facts WHERE global_seq > ? ORDER BY global_seq " +
                    direction,
                )
                .iterate(afterGlobalSeq)
            : this.sqlite
                .query<Omit<FactRow, "record"> & { record: Uint8Array }, [number, number]>(
                  "SELECT global_seq AS globalSeq, fact_id AS factId, stream_id AS streamId, stream_seq AS streamSeq, scope_id AS scopeId, key_id AS keyId, device_id AS deviceId, device_seq AS deviceSeq, content_hash AS contentHash, record FROM clinical_facts WHERE global_seq > ? AND global_seq <= ? ORDER BY global_seq " +
                    direction,
                )
                .iterate(afterGlobalSeq, throughGlobalSeq);
        for (const raw of rows) {
          const publicKey = getPublicKey(raw.deviceId);
          const row: FactRow = {
            ...raw,
            record: Buffer.from(raw.record.buffer, raw.record.byteOffset, raw.record.byteLength),
          };
          const { fact, signature } = this.readFactWithSignature(
            row,
            verifiers,
            lookupCache,
            lookupKey,
            wrappingKey,
            factKeyCache,
          );
          if (visitor(fact, { signature, publicKey, globalSeq: row.globalSeq }) === false) break;
        }
      } finally {
        for (const key of factKeyCache.values()) key.fill(0);
        factKeyCache.clear();
        lookupKey.fill(0);
        wrappingKey.fill(0);
      }
    });
  }

  private devicePublicKey(deviceId: string): string {
    const row = this.projectionReads.device.get({ deviceId });
    if (!row) throw new VaultError("integrity");
    const device = decodeDeviceRecord(row.record);
    if (device.deviceId !== deviceId) throw new VaultError("integrity");
    return device.publicKey;
  }

  enrollNewDevice(importContext?: { previousDeviceId: string; sourceContentHash: string }): {
    deviceId: string;
    previousDeviceId: string;
  } {
    this.ensureOpen();
    if (
      this.sqlite.inTransaction ||
      this.readonly ||
      (this.descriptor.mode === "snapshot" && !importContext) ||
      (importContext && importContext.previousDeviceId !== this.descriptor.deviceId)
    )
      throw new VaultError("input");
    const previousDeviceId = this.descriptor.deviceId;
    const next = this.sqlite
      .transaction(() => {
        this.verifyInternal(true);
        const deviceId = newId(),
          device = generateDeviceKeys();
        const descriptor = authenticateDescriptor(this.vmk, {
          ...this.descriptor,
          deviceId,
          mode: "working",
        });
        const activationState = importContext ? ("import-pending" as const) : ("active" as const);
        const importContentHash = importContext?.sourceContentHash ?? null;
        const authorization = authorizeDevice(
          this.vaultId,
          previousDeviceId,
          this.privateKey,
          deviceId,
          device.publicKey,
        );
        const bytes = Buffer.from(device.privateKey);
        try {
          const envelope = this.withKey("device-key-wrap/v1", (key) =>
            seal(
              key,
              bytes,
              deviceContext(
                descriptor,
                device.publicKey,
                activationState,
                previousDeviceId,
                importContentHash,
              ),
            ),
          );
          this.registerNonce(this.vaultId, "device-key-wrap/v1", envelope);
          this.db
            .insert(tables.devices)
            .values({
              deviceId,
              record: encodeDeviceRecord({
                deviceId,
                publicKey: device.publicKey,
                privateKey: envelope,
                activationState,
                previousDeviceId,
                importContentHash,
                authorization,
              }),
            })
            .run();
          this.sqlite.exec("DELETE FROM snapshot_manifest");
          this.db
            .update(tables.metadata)
            .set({ record: canonicalBytes(descriptor) })
            .where(eq(tables.metadata.key, "descriptor"))
            .run();
          return {
            descriptor,
            device,
            signer: createDeviceSigner(device.privateKey, device.publicKey),
          };
        } finally {
          bytes.fill(0);
        }
      })
      .immediate();
    this.descriptor = next.descriptor;
    this.privateKey = next.device.privateKey;
    this.signer = next.signer;
    this.publicKey = next.device.publicKey;
    return { deviceId: next.descriptor.deviceId, previousDeviceId };
  }

  private deviceRecords() {
    return new DeviceLocalRecords(
      this.sqlite,
      this.vaultId,
      (work) => this.withKey("device-credentials/v1", work),
      (binding) => this.lookup("device-credential-lookup/v1", binding),
      (purpose, envelope) => this.registerNonce(this.vaultId, purpose, envelope),
      (purpose, envelope) => this.requireNonce(this.vaultId, purpose, envelope),
    );
  }

  readDeviceCredential(kind: DeviceCredentialKind, id: string): string | null {
    return this.read(() => {
      return this.deviceRecords().read(this.deviceId, kind, id);
    });
  }

  replaceDeviceCredential(kind: DeviceCredentialKind, id: string, value: string | null): void {
    this.write(() => {
      this.deviceRecords().replace(this.deviceId, kind, id, value);
    });
  }

  readAudioReviewTelemetry(encounterId: string): AudioReviewTelemetry | null {
    return this.read(() => {
      const record = this.deviceRecords().read(
        this.deviceId,
        "audio-review-telemetry/v1",
        encounterId,
      );
      return record === null ? null : decode(AudioReviewTelemetry, JSON.parse(record));
    });
  }

  replaceAudioReviewTelemetry(encounterId: string, telemetry: AudioReviewTelemetry): void {
    this.write(() => {
      this.deviceRecords().replace(
        this.deviceId,
        "audio-review-telemetry/v1",
        decode(UuidString, encounterId),
        JSON.stringify(decode(AudioReviewTelemetry, telemetry)),
      );
    });
  }

  packDelta(fromDeviceSeq = 1, throughDeviceSeq?: number) {
    return this.read(() => {
      this.requireDeltaTarget();
      this.verifyInternal(true);
      const latest = this.deviceFact(this.deviceId);
      const through = throughDeviceSeq ?? latest?.deviceSeq;
      if (
        through === undefined ||
        !Number.isSafeInteger(fromDeviceSeq) ||
        !Number.isSafeInteger(through) ||
        fromDeviceSeq < 1 ||
        through < fromDeviceSeq ||
        through > (latest?.deviceSeq ?? 0)
      )
        throw new VaultError("input");
      const rows = this.db
        .select()
        .from(tables.facts)
        .where(
          and(
            eq(tables.facts.deviceId, this.deviceId),
            sql`${tables.facts.deviceSeq} BETWEEN ${fromDeviceSeq} AND ${through}`,
          ),
        )
        .orderBy(asc(tables.facts.deviceSeq))
        .all();
      const facts = rows.map((row) => this.readFact(row));
      const last = facts.at(-1)!;
      const { keyIds, scopes, blobs } = this.deltaReferences(facts);
      const tree = new FactMerkleTree();
      for (const fact of facts) tree.append(Buffer.from(fact.contentHash, "base64url"));
      const records = blobs.map(({ id }) => {
        const blob = readDurableBlob(this.sqlite, id);
        if (!blob) throw new VaultError("integrity");
        return blob;
      });
      const key_envelopes = keyIds.map((id) => {
        const row = this.db.select().from(tables.keys).where(eq(tables.keys.keyId, id)).get();
        if (!row) throw new VaultError("integrity");
        return Buffer.from(row.record).toString("utf8");
      });
      const chain: DeviceAuthorization[] = [];
      let device = this.deviceId;
      for (;;) {
        const { authorization } = this.deltaIdentity(device);
        if (!authorization) break;
        chain.push(authorization);
        device = authorization.issuerDeviceId;
      }
      const fields = {
        version: deltaFormatVersion,
        vaultId: this.vaultId,
        sourceDeviceId: this.deviceId,
        sourcePublicKey: this.publicKey,
        fromDeviceSeq,
        throughDeviceSeq: through,
        previousDeviceHash: facts[0]!.header.previousDeviceHash,
        throughDeviceHash: last.contentHash,
        merkleRoot: tree.root(),
        includedScopes: scopes,
        referencedBlobs: blobs,
        createdAt: last.content.recordedAt,
      };
      const artifact = this.withKey("plumadelta/v1", (key) =>
        encodeDelta(
          fields,
          {
            key_envelopes,
            device_identities: chain,
            facts: rows.map((row) => canonicalBytes(decodeFact(row.record)).toString("utf8")),
            blobs: records,
          },
          key,
          (message) => this.sign(message),
        ),
      );
      return { fields, ...artifact };
    });
  }

  deltaPublicationId(bytes: Buffer): string {
    this.ensureOpen();
    return this.withKey("plumadelta/v1", (key) => decodeDelta(bytes, key).publicationId);
  }

  previewDelta(bytes: Buffer, reducers?: DeltaReducers) {
    return this.read(() => {
      this.requireDeltaTarget();
      this.verifyInternal(true);
      const targetStamp = this.deltaTargetStamp();
      const image = this.sqlite.serialize();
      image[18] = 1;
      image[19] = 1;
      let sqlite: Database;
      try {
        sqlite = Database.deserialize(image, false);
      } finally {
        image.fill(0);
      }
      const master = Buffer.from(this.vmk);
      let sandbox: UnlockedVault | undefined;
      try {
        configure(sqlite, true);
        sandbox = new UnlockedVault(sqlite, master, this.descriptor, this.path, false);
        const candidate = sandbox;
        const preview = candidate.write(() => {
          const staged = candidate.stageDelta(bytes);
          if (reducers && staged.summary.imported) {
            candidate.replayDeltaStreams(staged.affected, reducers.projection);
            candidate.verifyInternal(true, true);
            reducers.validate?.(candidate);
          }
          return staged;
        });
        return { ...preview.summary, targetStamp, header: preview.header };
      } finally {
        if (sandbox) sandbox.close();
        else {
          sqlite.close(true);
          master.fill(0);
        }
      }
    });
  }

  commitDelta(
    bytes: Buffer,
    expected: { sourceSha256: string; targetStamp: string },
    reducer: ProjectionReducer,
    actor: NativeActor | null,
    validate?: (vault: Vault) => void,
  ) {
    return this.write(() => {
      this.requireDeltaTarget();
      if (
        expected.sourceSha256 !== deltaDigest(bytes) ||
        expected.targetStamp !== this.deltaTargetStamp()
      )
        throw new VaultError("conflict");
      const { summary, affected } = this.stageDelta(bytes);
      if (!summary.imported)
        return { ...summary, affectedStreamIds: [] as string[], auditEventId: null };
      this.replayDeltaStreams(affected, reducer);
      const audit = this.appendSystem(
        {
          scopeId: null,
          streamId: null,
          expectedHead: null,
          requestId: newId(),
          type: "DeltaImported.v1",
          schemaVersion: 1,
          actorId: actor?.id ?? "system:vault",
          payload: { actor, data: summary },
        },
        reducer,
      );
      this.verifyInternal(true, true);
      validate?.(this);
      return { ...summary, affectedStreamIds: [...affected], auditEventId: audit.factId };
    });
  }

  private requireDeltaTarget() {
    if (this.descriptor.mode !== "working" || this.pendingImport()) throw new VaultError("input");
  }

  private deltaTargetStamp(): string {
    const hash = createHash("sha256").update(
      canonicalBytes({
        vaultId: this.vaultId,
        deviceId: this.deviceId,
        authorityRevision: this.readSystemStateIdentity().revision,
      }),
    );
    const jobTypes = new Set(
      NativeJobEventTypeSchema.literals.map((type) =>
        this.lookup("fact-type/v1", type).toString("base64url"),
      ),
    );
    for (const row of this.factTypeTokens()) {
      if (!jobTypes.has(row.typeToken)) hash.update(row.contentHash, "base64url");
    }
    return hash.digest("hex");
  }

  private deviceFact(deviceId: string, sequence?: number) {
    const base = this.db.select().from(tables.facts);
    return sequence === undefined
      ? base.where(eq(tables.facts.deviceId, deviceId)).orderBy(desc(tables.facts.deviceSeq)).get()
      : base
          .where(and(eq(tables.facts.deviceId, deviceId), eq(tables.facts.deviceSeq, sequence)))
          .get();
  }

  private deltaIdentity(deviceId: string) {
    const row = this.db
      .select()
      .from(tables.devices)
      .where(eq(tables.devices.deviceId, deviceId))
      .get();
    if (!row) throw new VaultError("integrity");
    const device = decodeDeviceRecord(row.record);
    return {
      publicKey: device.publicKey,
      authorization: "privateKey" in device ? device.authorization : device,
    };
  }

  private acceptDeltaSigner(header: DeltaHeader, body: DeltaBody) {
    const certificates = new Map<string, DeviceAuthorization>();
    const anchors = new Map<string, string>();
    for (const row of this.db.select().from(tables.devices).all()) {
      const device = decodeDeviceRecord(row.record);
      if ("privateKey" in device && !device.authorization)
        anchors.set(device.deviceId, device.publicKey);
    }
    let deviceId = header.sourceDeviceId;
    for (const certificate of body.device_identities) {
      if (deviceId !== certificate.deviceId || certificates.has(deviceId) || anchors.has(deviceId))
        throw new VaultError("integrity");
      certificates.set(deviceId, certificate);
      deviceId = certificate.issuerDeviceId;
    }
    if (
      !anchors.has(deviceId) ||
      verifyDeviceAuthorization(this.vaultId, certificates, anchors, header.sourceDeviceId) !==
        header.sourcePublicKey
    )
      throw new VaultError("integrity");
    for (const certificate of body.device_identities.toReversed()) {
      const known = this.db
        .select()
        .from(tables.devices)
        .where(eq(tables.devices.deviceId, certificate.deviceId))
        .get();
      if (known)
        assertDeltaList(this.deltaIdentity(certificate.deviceId).authorization, certificate);
      else
        this.db
          .insert(tables.devices)
          .values({
            deviceId: certificate.deviceId,
            record: encodeDeviceRecord(certificate),
          })
          .run();
    }
  }

  private acceptDeltaKeys(body: DeltaBody) {
    const keyIds: string[] = [];
    for (const encoded of body.key_envelopes) {
      const record = Buffer.from(encoded);
      const wrapped = decodeCanonical(PatientKeySchema, record);
      const { keyId, scopeId, keyVersion } = wrapped;
      if (wrapped.vaultId !== this.vaultId || (keyIds.at(-1) ?? "") >= keyId)
        throw new VaultError("integrity");
      keyIds.push(keyId);
      const known = this.db.select().from(tables.keys).where(eq(tables.keys.keyId, keyId)).get();
      if (known) {
        if (Buffer.from(known.record).equals(record)) continue;
        if (keyId !== this.vaultId || scopeId !== this.vaultId || keyVersion !== 1)
          throw new VaultError("integrity");
        const incoming = unwrapPatientKey(this.vmk, wrapped);
        const local = this.patientKey(known);
        try {
          if (!timingSafeEqual(local, incoming)) throw new VaultError("integrity");
        } finally {
          incoming.fill(0);
          local.fill(0);
        }
        continue;
      }
      this.registerNonce(this.vaultId, "patient-key-wrap/v1", parseEnvelope(wrapped.envelope));
      this.db.insert(tables.keys).values({ keyId, scopeId, keyVersion, record }).run();
    }
    return keyIds;
  }

  private deltaReferences(facts: readonly DecodedFact[]) {
    const keyIds = new Set<string>();
    const scopes = new Set<string>();
    const blobs = new Map<string, string>();
    for (const fact of facts) {
      assertPortableFact(fact.content);
      keyIds.add(fact.header.keyId);
      scopes.add(fact.header.scopeId);
      const id = factBlob(fact);
      if (!id) continue;
      const info = this.blobStore().info(id);
      if (info.retentionPolicy !== "durable" || info.scopeId !== fact.header.scopeId)
        throw new VaultError("integrity");
      const manifest = this.sqlite
        .query<{ keyId: string }, [string]>(
          "SELECT key_id AS keyId FROM blob_manifests WHERE blob_id=?",
        )
        .get(id);
      if (!manifest) throw new VaultError("integrity");
      keyIds.add(manifest.keyId);
      blobs.set(id, Buffer.from(info.digest, "base64url").toString("hex"));
    }
    return {
      keyIds: [...keyIds].toSorted(),
      scopes: [...scopes].toSorted(),
      blobs: [...blobs.keys()].toSorted().map((id) => ({ id, sha256: blobs.get(id)! })),
    };
  }

  private stageDelta(bytes: Buffer) {
    try {
      const { header, body } = this.withKey("plumadelta/v1", (key) => decodeDelta(bytes, key));
      const { sourceDeviceId, fromDeviceSeq, throughDeviceSeq } = header;
      if (
        header.vaultId !== this.vaultId ||
        !body.facts.length ||
        body.facts.length !== throughDeviceSeq - fromDeviceSeq + 1
      )
        throw new VaultError("integrity");
      const knownThrough = this.deviceFact(sourceDeviceId)?.deviceSeq ?? 0;
      if (fromDeviceSeq > knownThrough + 1) throw new VaultError("integrity");
      let previous =
        fromDeviceSeq === 1
          ? null
          : this.deviceFact(sourceDeviceId, fromDeviceSeq - 1)?.contentHash;
      if (previous !== header.previousDeviceHash) throw new VaultError("integrity");
      const tree = new FactMerkleTree();
      const records = body.facts.map((encoded, index) => {
        const record = decodeWireFact(Buffer.from(encoded));
        const sequence = fromDeviceSeq + index;
        if (
          record.header.deviceId !== sourceDeviceId ||
          record.header.deviceSeq !== sequence ||
          record.header.previousDeviceHash !== previous
        )
          throw new VaultError("integrity");
        if (sequence <= knownThrough) {
          const known = this.deviceFact(sourceDeviceId, sequence);
          if (!known || !Buffer.from(known.record).equals(encodeSignedRecord(record)))
            throw new VaultError("integrity");
        }
        previous = record.contentHash;
        tree.append(Buffer.from(record.contentHash, "base64url"));
        return record;
      });
      if (previous !== header.throughDeviceHash || tree.root() !== header.merkleRoot)
        throw new VaultError("integrity");
      this.acceptDeltaSigner(header, body);
      const keyIds = this.acceptDeltaKeys(body);
      for (const blob of body.blobs)
        insertDurableBlob(this.sqlite, blob, (id, purpose, envelope) =>
          this.registerNonce(id, purpose, envelope),
        );
      const facts = records.map((record) => this.openStoredFact(record));
      const refs = this.deltaReferences(facts);
      assertDeltaList(keyIds, refs.keyIds);
      assertDeltaList(header.includedScopes, refs.scopes);
      assertDeltaList(header.referencedBlobs, refs.blobs);
      assertDeltaList(
        body.blobs.map(({ id }) => id),
        refs.blobs.map(({ id }) => id),
      );
      if (facts.at(-1)!.content.recordedAt !== header.createdAt) throw new VaultError("integrity");
      const affected = new Set<string>();
      for (const [index, record] of records.entries()) {
        if (record.header.deviceSeq <= knownThrough) continue;
        this.persistFact(record, facts[index]!.content);
        affected.add(record.header.streamId);
      }
      this.verifyInternal(false, true);
      const streams = new Set(facts.map(({ header: fact }) => fact.streamId));
      const pendingReviewStreamIds = [...streams]
        .toSorted()
        .filter((streamId) => this.streamHistory(streamId).conflict());
      const imported = Math.max(0, throughDeviceSeq - knownThrough);
      const pendingReview = new Set(pendingReviewStreamIds);
      const conflictingNew = facts.filter(
        ({ header: fact }) => fact.deviceSeq > knownThrough && pendingReview.has(fact.streamId),
      ).length;
      return {
        header,
        summary: {
          sourceSha256: deltaDigest(bytes),
          sourceDeviceId,
          fromDeviceSeq,
          throughDeviceSeq,
          imported,
          cleanNew: imported - conflictingNew,
          conflictingNew,
          duplicates: facts.length - imported,
          pendingReviewStreamIds,
        },
        affected,
      };
    } catch {
      throw new VaultError("integrity");
    }
  }

  snapshotSealed(): boolean {
    this.ensureOpen();
    return this.descriptor.mode === "snapshot";
  }

  async withReopenKey<A>(work: (open: (path: string) => Vault) => Promise<A>): Promise<A> {
    this.ensureOpen();
    if (this.sqlite.inTransaction) throw new VaultError("input");
    const master = Buffer.from(this.vmk),
      expectedVaultId = this.vaultId;
    let active = true;
    const reopen = (path: string): Vault => {
      if (!active) throw new VaultError("closed");
      const sqlite = new Database(localPath(path), {
        readonly: false,
        create: false,
        strict: true,
      });
      const key = Buffer.from(master);
      let vault: UnlockedVault | undefined;
      try {
        configure(sqlite, false);
        verifySchema(sqlite);
        const descriptor = readDescriptor(sqlite);
        if (descriptor.vaultId !== expectedVaultId) throw new VaultError("integrity");
        vault = new UnlockedVault(sqlite, key, descriptor, localPath(path), false);
        vault.verify();
        return vault;
      } catch (error) {
        try {
          if (vault) vault.close();
          else sqlite.close(true);
        } finally {
          key.fill(0);
        }
        throw error;
      }
    };
    try {
      return await work(reopen);
    } finally {
      active = false;
      master.fill(0);
    }
  }

  // Stream/type-token/content-hash per fact without JSON-decoding every
  // record in JS; callers verify integrity before relying on the stamp.
  private factTypeTokens(): Iterable<{ streamId: string; contentHash: string; typeToken: string }> {
    const rows = this.sqlite
      .query<{ streamId: string; contentHash: string; typeToken: string | null }, []>(
        `SELECT stream_id AS streamId, content_hash AS contentHash,
                json_extract(CAST(substr(record, ${deviceSignatureBytes + 1}) AS TEXT),
                             '$.header.typeToken') AS typeToken
           FROM clinical_facts ORDER BY global_seq`,
      )
      .iterate();
    return {
      *[Symbol.iterator]() {
        for (const row of rows) {
          if (typeof row.typeToken !== "string") throw new VaultError("integrity");
          yield { streamId: row.streamId, contentHash: row.contentHash, typeToken: row.typeToken };
        }
      },
    };
  }

  stateStamp(types: readonly string[]): string {
    return this.read(() => {
      this.verifyInternal(true);
      const tokens = new Set(
        types.map((type) => this.lookup("fact-type/v1", type).toString("base64url")),
      );
      const heads = new Map<string, string>();
      for (const row of this.factTypeTokens()) {
        if (tokens.has(row.typeToken)) heads.set(row.streamId, row.contentHash);
      }
      const hash = createHash("sha256").update(
        canonicalBytes({
          vaultId: this.vaultId,
          systemRevision: this.readSystemStateIdentity().revision,
        }),
      );
      for (const entry of [...heads.entries()].toSorted((a, b) => a[0].localeCompare(b[0])))
        hash.update(canonicalBytes(entry));
      return hash.digest("base64url");
    });
  }

  verifyProjectionReplay(
    reducer: ProjectionReducer,
    since?: number,
    visit?: (streamId: string, previous: Projection | null, current: Projection) => void,
    visitFact?: (fact: DecodedFact, previous: Projection | null, current: Projection) => void,
  ): void {
    this.read(() => {
      const verified = this.verifyInternal(true);
      if (
        since !== undefined &&
        (!Number.isSafeInteger(since) || since < 0 || since > verified.facts)
      )
        throw new VaultError("input");
      const streams =
        since === undefined
          ? this.sqlite
              .query<{ streamId: string }, []>(
                "SELECT DISTINCT stream_id AS streamId FROM clinical_facts ORDER BY stream_id",
              )
              .iterate()
          : this.sqlite
              .query<{ streamId: string }, [number]>(
                "SELECT DISTINCT stream_id AS streamId FROM clinical_facts NOT INDEXED WHERE global_seq > ?",
              )
              .iterate(since);
      for (const { streamId } of streams) {
        const history = new StreamHistory();
        const changed = since !== undefined && visitFact ? new Set<string>() : undefined;
        let priorHead: string | null | undefined = since === undefined ? null : undefined;
        for (const row of this.streamRows(streamId)) {
          if (priorHead === undefined && since !== undefined && row.globalSeq > since)
            priorHead = history.head?.contentHash ?? null;
          if (changed && row.globalSeq > since!) changed.add(row.factId);
          history.add(this.readFact(row));
        }
        const head = history.head;
        if (!head || priorHead === undefined) throw new VaultError("projection");
        // The effective head may be only the common ancestor of divergent tips. Validate each new
        // transition against its own selected parent, including non-effective alternatives.
        const checkedReducer = visitFact
          ? ({
              version: reducer.version,
              reduce: (before, fact) => {
                const current = reducer.reduce(before, fact);
                if (!changed || changed.has(fact.header.factId)) visitFact(fact, before, current);
                return current;
              },
            } satisfies typeof reducer)
          : reducer;
        const { current: projection, previous } = history.project(
          checkedReducer,
          visit ? priorHead : null,
        );
        const actual = this.readProjectionCore(streamId, head);
        if (!projection || !actual || !canonicalBytes(projection).equals(canonicalBytes(actual)))
          throw new VaultError("projection");
        visit?.(streamId, previous, projection);
      }
    });
  }

  lastFactType(types: readonly string[]): string | null {
    return this.latestFactOfTypes(types)?.type ?? null;
  }

  lastFactSequence(types: readonly string[]): number {
    return this.latestFactOfTypes(types)?.sequence ?? 0;
  }

  private latestFactOfTypes(types: readonly string[]): { type: string; sequence: number } | null {
    return this.read(() => {
      this.verifyInternal(true);
      if (!types.length) return null;
      const tokens = types.map((type) => this.lookup("fact-type/v1", type).toString("base64url"));
      const row = this.sqlite
        .query<FactRow, [string]>(
          `SELECT global_seq AS globalSeq, fact_id AS factId, stream_id AS streamId,
                  stream_seq AS streamSeq, scope_id AS scopeId, key_id AS keyId,
                  device_id AS deviceId, device_seq AS deviceSeq, content_hash AS contentHash, record
             FROM clinical_facts
             WHERE json_extract(CAST(substr(record, ${deviceSignatureBytes + 1}) AS TEXT), '$.header.typeToken') IN (SELECT value FROM json_each(?))
             ORDER BY global_seq DESC LIMIT 1`,
        )
        .get(JSON.stringify(tokens));
      if (!row) return null;
      const type = this.readFact(row).content.type;
      if (!types.includes(type)) throw new VaultError("integrity");
      return { type, sequence: row.globalSeq };
    });
  }

  beginSnapshotImport(): { deviceId: string; previousDeviceId: string } {
    const manifest = this.verifySnapshot();
    return this.enrollNewDevice({
      previousDeviceId: manifest.signerDeviceId,
      sourceContentHash: manifest.contentHash,
    });
  }

  pendingImport(): {
    deviceId: string;
    previousDeviceId: string;
    sourceContentHash: string;
  } | null {
    return this.read(() => {
      const row = this.db
        .select()
        .from(tables.devices)
        .where(eq(tables.devices.deviceId, this.descriptor.deviceId))
        .get();
      if (!row) throw new VaultError("integrity");
      const device = decodeLocalDeviceRecord(row.record);
      if (device.activationState !== "import-pending") return null;
      if (!device.previousDeviceId || !device.importContentHash) throw new VaultError("integrity");
      return {
        deviceId: device.deviceId,
        previousDeviceId: device.previousDeviceId,
        sourceContentHash: device.importContentHash,
      };
    });
  }

  finishSnapshotImport(): void {
    this.write(() => {
      const pending = this.pendingImport();
      if (!pending) return;
      const row = this.db
        .select()
        .from(tables.devices)
        .where(eq(tables.devices.deviceId, this.deviceId))
        .get();
      if (!row) throw new VaultError("integrity");
      const original = decodeLocalDeviceRecord(row.record);
      const bytes = Buffer.from(this.privateKey);
      try {
        const envelope = this.withKey("device-key-wrap/v1", (key) =>
          seal(
            key,
            bytes,
            deviceContext(
              this.descriptor,
              this.publicKey,
              "active",
              pending.previousDeviceId,
              pending.sourceContentHash,
            ),
          ),
        );
        this.registerNonce(this.vaultId, "device-key-wrap/v1", envelope);
        this.db
          .update(tables.devices)
          .set({
            record: encodeDeviceRecord({
              ...original,
              privateKey: envelope,
              activationState: "active",
            }),
          })
          .where(eq(tables.devices.deviceId, this.descriptor.deviceId))
          .run();
      } finally {
        bytes.fill(0);
      }
    });
  }

  lastImport(): { deviceId: string; previousDeviceId: string; sourceContentHash: string } | null {
    return this.read(() => {
      const row = this.db
        .select()
        .from(tables.devices)
        .where(eq(tables.devices.deviceId, this.descriptor.deviceId))
        .get();
      if (!row) throw new VaultError("integrity");
      const device = decodeLocalDeviceRecord(row.record);
      return device.previousDeviceId && device.importContentHash
        ? {
            deviceId: device.deviceId,
            previousDeviceId: device.previousDeviceId,
            sourceContentHash: device.importContentHash,
          }
        : null;
    });
  }

  private verificationCache: VerificationCache | null = null;
  private writeDepth = 0;
  private trustedWrite = false;

  private verificationStamp(): VerificationStamp {
    if (!this.sqlite.query("SELECT 1 FROM vault_metadata LIMIT 1").get())
      throw new VaultError("integrity");
    const dataVersion = this.sqlite
      .query<{ data_version: number }, []>("PRAGMA data_version")
      .get()?.data_version;
    const changes = this.sqlite
      .query<{ changes: number }, []>("SELECT total_changes() AS changes")
      .get()?.changes;
    if (dataVersion === undefined || changes === undefined) throw new VaultError("integrity");
    return { dataVersion, changes };
  }

  private currentVerification(): VaultVerification {
    const count = this.sqlite
      .query<{ facts: number; scopes: number; projections: number }, []>(
        "SELECT (SELECT count(*) FROM clinical_facts) AS facts, (SELECT count(DISTINCT scope_id) FROM key_envelopes) AS scopes, (SELECT count(*) FROM encrypted_projections) AS projections",
      )
      .get();
    const row = this.db
      .select()
      .from(tables.checkpoints)
      .orderBy(desc(tables.checkpoints.throughGlobalSeq))
      .limit(1)
      .get();
    if (!count || !row) throw new VaultError("integrity");
    const checkpoint = decodeSignedRecord(CheckpointSchema, row.record);
    if (checkpoint.throughGlobalSeq !== count.facts) throw new VaultError("integrity");
    return { ...count, checkpoint };
  }
}

export function createVault(path: string, passphrase: string): Promise<Vault> {
  return UnlockedVault.create(path, passphrase);
}
export function createVaultWithMasterKey(
  path: string,
  vaultId: string,
  masterKey: Uint8Array,
  recovery: RecoveryEnvelope,
): Vault {
  return UnlockedVault.createWithMasterKey(path, vaultId, masterKey, recovery);
}
export function openVault(
  path: string,
  passphrase: string,
  options: { readonly?: boolean; checkpoint?: unknown } = {},
): Promise<Vault> {
  return UnlockedVault.load(path, passphrase, options.readonly ?? false, false, options.checkpoint);
}
export function openVaultWithMasterKey(
  path: string,
  masterKey: Uint8Array,
  options: { readonly?: boolean; checkpoint?: unknown } = {},
): Vault {
  return UnlockedVault.loadWithMasterKey(
    path,
    masterKey,
    options.readonly ?? false,
    false,
    options.checkpoint,
  );
}
export async function repairProjections(
  path: string,
  passphrase: string,
  reducer: ProjectionReducer,
): Promise<void> {
  const vault = await UnlockedVault.load(path, passphrase, false, true);
  try {
    vault.rebuildProjections(reducer);
    vault.verify();
  } finally {
    vault.close();
  }
}

function openVaultReader(path: string) {
  const sqlite = new Database(path, { readonly: true, create: false, strict: true });
  try {
    configure(sqlite, true);
    return { sqlite, descriptor: readDescriptor(sqlite) };
  } catch (error) {
    sqlite.close(true);
    throw error;
  }
}

function readDescriptor(sqlite: Database): Descriptor {
  const schemaHash = verifySchema(sqlite);
  const rows = drizzle(sqlite).select().from(tables.metadata).all();
  if (rows.length !== 1 || rows[0]?.key !== "descriptor") throw new VaultError("integrity");
  const descriptor = decodeCanonical(DescriptorSchema, rows[0].record);
  if (descriptor.schemaHash !== schemaHash) throw new VaultError("schema");
  return descriptor;
}
function deviceContext(
  descriptor: Descriptor,
  publicKey: string,
  activationState: "active" | "import-pending" = "active",
  previousDeviceId: string | null = null,
  importContentHash: string | null = null,
) {
  return {
    purpose: "device-key/v2",
    version: descriptor.version,
    vaultId: descriptor.vaultId,
    deviceId: descriptor.deviceId,
    schemaHash: descriptor.schemaHash,
    publicKey,
    activationState,
    previousDeviceId,
    importContentHash,
  };
}
function localPath(path: string): string {
  const absolute = resolve(path);
  if (!isAbsolute(absolute) || absolute.startsWith("\\\\") || !absolute.endsWith(".plumavault"))
    throw new VaultError("input");
  return absolute;
}
function fileHash(path: string): string {
  const handle = openSync(path, "r");
  const buffer = Buffer.alloc(1048576);
  const hash = createHash("sha256");
  try {
    let length: number;
    while ((length = readSync(handle, buffer)) !== 0) hash.update(buffer.subarray(0, length));
    return hash.digest("hex");
  } finally {
    buffer.fill(0);
    closeSync(handle);
  }
}
function authenticateDescriptor(
  master: Uint8Array,
  input: Omit<Descriptor, "authentication">,
): Descriptor {
  const body = {
    version: input.version,
    vaultId: input.vaultId,
    deviceId: input.deviceId,
    schemaHash: input.schemaHash,
    recovery: input.recovery,
    mode: input.mode,
  };
  const key = deriveSubkey(master, body.vaultId, "descriptor/v1");
  try {
    return {
      ...body,
      authentication: createHmac("sha256", key)
        .update(canonicalBytes({ purpose: "vault-descriptor/v1", ...body }))
        .digest("base64url"),
    };
  } finally {
    key.fill(0);
  }
}
function verifyDescriptorAuthentication(master: Uint8Array, descriptor: Descriptor): void {
  const expected = authenticateDescriptor(master, descriptor).authentication;
  if (
    !timingSafeEqual(
      Buffer.from(expected, "ascii"),
      Buffer.from(descriptor.authentication, "ascii"),
    )
  )
    throw new VaultError("integrity");
}
