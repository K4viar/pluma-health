# Pluma delta protocol

A delta transfers a contiguous segment of one enrolled device's signed history between
working copies of the same vault. The copies share a vault ID, vault master key (VMK), trust
root and history through a verified snapshot. Each writable copy needs its own enrolled device
identity. Opening two writable files under the same signing identity can produce equivocation.
Keep each live SQLite database, WAL and audio staging directory on its own host.
Bootstrap snapshots are full recovery artifacts and contain wrapped signing material. Give a
bootstrap snapshot and its recovery secret only to an administrator trusted with the entire
vault. Subsequent delta transfers carry public device certificates.

## File encoding

| Field in file order | Encoding |
| --- | --- |
| Magic | The ten ASCII bytes `PLUMADELTA` followed by byte `03`. |
| Package commitment | 32-byte HMAC-SHA-256 of the complete plaintext with a purpose prefix. |
| Ciphertext | AES-256-GCM of the header length, canonical signed header and canonical body. |
| Authentication tag | 16 bytes. |

The plaintext starts with the four-byte unsigned big-endian length of the signed header.
The canonical UTF-8 JSON header and body follow in that order. The byte limit is 64 MiB per
artifact and 512 KiB per signed header. The body limit reserves space for the maximum header
and the framing. Canonicalization bounds JSON depth and node count. UUIDs use the repository
UUID syntax. Device sequences start at 1 and use safe JSON integers. Content hashes and Merkle
roots are unpadded base64url SHA-256 values. Artifact and blob SHA-256 digests use lowercase hex.
ML-DSA-65 public keys use base64url DER SPKI. Signatures are 3,309 bytes encoded as unpadded base64url.

| Signed header field | Meaning |
| --- | --- |
| `version` | Integer 3. |
| `vaultId` | Shared vault identity. |
| `sourceDeviceId`, `sourcePublicKey` | Enrolled issuing device and its public key. |
| `fromDeviceSeq`, `throughDeviceSeq` | Inclusive device sequence range. |
| `previousDeviceHash`, `throughDeviceHash` | Hash of the fact immediately before the range and hash of its last fact. The previous hash is null for sequence 1. |
| `merkleRoot` | Merkle root over the range's fact hashes in device sequence order. |
| `includedScopes` | The sorted, distinct scope IDs in the range. |
| `referencedBlobs` | Array of `{id, sha256}` sorted by blob ID. Digests cover durable blob plaintext. |
| `createdAt` | The last fact's authenticated UTC ISO 8601 timestamp with milliseconds. |
| `bodySha256` | SHA-256 of the exact canonical body bytes. Fact and blob contents inside that body are already encrypted. |
| `signature` | ML-DSA-65 signature over canonical JSON of the other fields plus `"purpose":"plumadelta-header/v3"`. |

Canonicalization uses the same `canonicalBytes` encoding as signed vault facts. The vault
derives the delta key from the VMK with the existing HKDF purpose `plumadelta/v1`. Under that
key, HMAC-SHA-256 of the UTF-8 prefix `plumadelta-commitment/v3` followed by a zero byte and
the complete plaintext gives the package commitment. The plaintext includes the signed
header and body. A second HMAC-SHA-256 under the delta key uses the UTF-8 prefix
`plumadelta-package-key/v3`, a zero byte and the commitment to derive the package key.
GCM uses an all-zero 12-byte nonce with that key and authenticates the magic and package
commitment as associated data. Distinct plaintexts derive distinct package keys except for
cryptographic collisions. Signing uses fresh randomness. Independently encoding the same unsigned content can produce different ciphertext.

The receiver authenticates the GCM envelope and recomputes the package commitment before
decoding the header and body. It verifies the signature and body digest before checking device
authorization and replaying history.

A transport operator can see the format version, artifact size, and filesystem metadata.
Vault, device and scope IDs, sequence ranges, and referenced blob digests stay inside the
encrypted header. The reader accepts wire version 3.

The Merkle leaves are `SHA-256(0x00 || factHashBytes)`. A parent is
`SHA-256(0x01 || left || right)`. The incremental frontier combines complete binary subtrees
in sequence order, without duplicating a leaf to fill an incomplete right subtree.

## Body

The authenticated body is a JSON object with four required members.

| Field | Encoding and coverage |
| --- | --- |
| `key_envelopes` | Sorted by key ID. Each string contains a canonical existing key envelope for a fact or durable blob in the range. Patient keys stay wrapped. |
| `device_identities` | Public authorization certificates in source-to-root order, excluding the pinned root. |
| `facts` | A canonical original `StoredFact` JSON string per sequence, including its original header, encrypted envelope, content hash and signature. |
| `blobs` | Sorted `{id, manifest, chunks}` entries, one per header reference. The manifest is the existing canonical encrypted manifest string. Each chunk carries its original `contentHash` and canonical encrypted `record` string in zero-based index order. |

Enrollment signs the canonical object `{purpose:"plumadelta-device-authorization/v2",
vaultId, deviceId, publicKey, issuerDeviceId}` with the issuer's ML-DSA-65 key. Each
certificate adds a `signature` field. The receiver verifies the entire chain against a
locally authenticated root identity and checks that every previously known certificate is
identical. The header key must match the authorized source. The encrypted body and a
self-asserted header key alone do not authorize a new device. Private signing keys stay in
the vault.

The body carries no VMK, recovery envelopes, password or session credentials, Google grants,
local AI provider keys, API-key verifiers, pairing verifiers, or MCP authorization headers.
Export refuses historical ranges whose signed AI settings already contain an inline key.
Credential lifecycle facts carry metadata. Authentication, calendar grants and device-local credentials
remain in their encrypted vault storage. Transcript facts can keep their original audio blob
IDs. Ephemeral audio manifests and chunks stay on the originating host. Consultation Yjs
snapshots and archived patient documents travel with every referenced fact, including
references on branches awaiting review.

## Publication, preflight and apply

The caller supplies the first unsent device sequence, usually one past that peer's acknowledged
cursor. The optional last sequence is an inclusive upper bound. An omitted first sequence
starts at 1. A receiver needs the exact preceding device prefix and every referenced stream
predecessor. Advance a peer cursor only after that peer acknowledges the range.

An export writes and fsyncs a private staging file, then publishes it using an exclusive hard
link. The local filename uses `HMAC-SHA-256(deltaKey, "plumadelta-publication/v3" || 0x00 ||
canonicalUnsignedHeader)` as lowercase hex. The unsigned header includes the body digest.
A retry in the same directory authenticates the existing file and checks this identifier
before returning its bytes. The HTTP download uses the SHA-256 of the file in
`Content-Disposition` and `X-Content-SHA256`.

Preflight authenticates the header, body, issuer chain, original facts, required key envelopes,
blob envelopes and chunk digests against a private in-memory copy of the current vault. It
verifies the candidate device links, stream links, request bindings and Merkle history. A gap,
wrong vault, wrong key, invalid envelope, missing predecessor or differing original at a
known `(deviceId, deviceSeq)` is an integrity failure. A matching prefix counts as duplicates.
The installable suffix is split into clean and conflicting originals. The receipt also lists
streams awaiting review.
The CLI and native job also replay the affected clinical projections and validate the resulting
patient and encounter links in that copy. A unique patient identifier claimed by two distinct
records prevents the operator from confirming the import. Preflight also refuses two distinct
in-progress encounters for one patient. Review both encounters and complete one on its own
device before retrying. If it was completed on the source, export the range again including
the signed completion. The eventual import retains both encounter histories.
The sandbox is discarded after preflight.

Apply requires the exact artifact SHA-256, the target stamp issued by preflight and explicit
`APLICAR` confirmation. The stamp includes vault ID, local device, authority revision,
and signed non-job history. The job lifecycle has its own checked stream and may advance
while the operation is queued. Apply checks the stamp and source again while holding the
write transaction. If it will import originals, it first publishes an authenticated encrypted
safety snapshot. The SQLite transaction saves public identities, wrapped keys, durable chunks,
original facts, encrypted request bindings, local checkpoints, rebuilt projections and one
signed `DeltaImported.v1` event. Redelivery of a fully known range creates no further
snapshot or import audit. An unsuccessful transaction leaves its clinical state unchanged
and removes its unpublished apply receipt's safety copy.

Each receiver extends its own global Merkle checkpoint history. Import order can differ
between hosts, as can local operational facts and import receipts. Independently pinned
checkpoints still verify local prefixes. The convergent state is the set of original clinical
facts, the interpreted branch graph and its projections. The global checkpoint roots and
import audit sequences are local.

## Clinical history and review

The vault authenticates `previousStreamHash` on each fact. The first fact of each
stream has a null predecessor. An ordinary successor references an existing fact in the same
stream and scope with the preceding stream sequence. A device
produces a linear chain within a stream. Independent devices may produce concurrent
successors to the same fact.

A conflicted stream projects through the common predecessor on the selected-parent paths.
The review returns that revision and every current branch tip with its actual value, author,
timestamp and content hash. Clinical revision history retains the signed alternatives and
their original predecessors.

A clinician explicitly selects one reviewed alternative, confirms `RESOLVER`, and records a
reason. The signed `StreamResolved.v1` revision uses the selected alternative as its primary
predecessor and authenticates the other reviewed tips as additional parents. The sequence is
one past the highest parent sequence. Resolution compares the submitted tips to the current
tips in the write transaction. The resolution and its projection commit together. A retry
with the same request and intent returns the original revision. Later writes build on that
revision. Peers need all signed parents before importing a resolution. Independently authored
resolutions appear as new pending alternatives. Unique patient claims and other cross-stream
constraints remain enforced during both import and resolution.

The collaboration service follows the signed parent links to assemble durable Yjs snapshots
from the reviewed branches. The original snapshots remain individually bounded. Reopening a
resolved room preserves their combined state even when it exceeds the size allowed for a
single new snapshot. Open rooms keep unsaved state. Later chart edits keep the same
collaborative state until a clinician saves a new Yjs snapshot. Other clinical fields follow
the selected branch.

## Operator entry points

Supply the vault passphrase as JSON on protected standard input (`{"passphrase":"…"}`).
Pass paths, cursors, digests and confirmation as arguments.

```sh
bun run vault:delta export --vault <vault.plumavault> --directory <output> --from <first> --through <last>
bun run vault:delta inspect --vault <peer.plumavault> --delta <artifact.plumadelta>
bun run vault:delta apply --vault <peer.plumavault> --delta <artifact.plumadelta> --directory <safety-output> --sha256 <sourceSha256> --target-stamp <targetStamp> --confirmation APLICAR
```

CLI apply takes the local vault lease. Shut down the hub that owns the target before applying
from the CLI. The authorized hub API runs apply and preflight as native jobs.

Use the active local hub to review and resolve a pending stream. Give the CLI `email` and
`password` as JSON on protected standard input. For `resolve`, add a `resolution` object with
`requestId`, `selectedHead`, `reviewedHeads`, `reason`, and `confirmation` set to `RESOLVER`.
Review prints clinical values to standard output, so keep the terminal and its output private.

```sh
bun run vault:delta review --server http://127.0.0.1:<port> --stream <streamId>
bun run vault:delta resolve --server http://127.0.0.1:<port> --stream <streamId>
```

| Method and route | Contract |
| --- | --- |
| `POST /api/vault/deltas/export` | Accepts optional `fromDeviceSeq` and `throughDeviceSeq`. Downloads the binary artifact and returns its digest in `X-Content-SHA256`. |
| `POST /api/vault/deltas/uploads` | Accepts an `application/octet-stream` artifact. Returns its upload ID and digest. |
| `POST /api/vault/deltas/preflight` | Accepts `requestId` and `uploadId`. Returns a job ID. |
| `GET /api/vault/deltas/jobs/:id` | Reads the job result in the initiating session. A successful preflight provides `preflightId`, `sourceSha256`, counts, pending review stream IDs and expiration. |
| `POST /api/vault/deltas/apply` | Accepts `requestId`, `preflightId`, `sourceSha256` and `confirmation: "APLICAR"`. Returns a job ID. |
| `DELETE /api/vault/deltas/transient` | Discards the current session's pending uploads and preflights. |
| `GET /api/vault/deltas/conflicts/:streamId` | Returns the common revision and all current alternatives for a caller with record access. |
| `POST /api/vault/deltas/conflicts/:streamId/resolve` | Accepts the resolution object used by the CLI. Requires write permission for the record and returns the new revision. |

Transfer routes recheck `settings:manage` and bind jobs and preflight to the initiating session,
current vault opening, device and uploaded bytes. Review and resolution recheck current record
permissions and ownership for private records. Preflight expires after five minutes.
Delta artifacts received by the hub stay encrypted in staging. The safety receipt names
the authenticated snapshot stored under the hub's delta safety directory.

Run `bun run vault:delta-proof` with synthetic vaults to exercise the CLI, authenticated HTTP jobs,
device sequence and credential boundaries, signed resolution and Yjs replay across independent
hubs, and subsequent clinical edits.
