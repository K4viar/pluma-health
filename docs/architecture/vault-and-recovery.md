# Vault and recovery

## Keys and access

The hub stores the active vault in `bun:sqlite` in WAL mode. Versioned AES-256-GCM envelopes
protect clinical facts, identity state, projections and blob chunks before database or disk
writes. A bounded, calibrated Argon2id derivation from the recovery passphrase protects the
random vault master key (VMK). Random data encryption keys (DEKs) isolate patient data.
Purpose-separated HKDF derives keys for distinct uses, including authentication and exact
lookup. Changing the recovery passphrase rewraps the VMK.

First-time creation holds the vault lease while it stages the database and journals its unlock
metadata. The optional first administrator and session are initialized in the staged database
before publication. Startup removes a partially published database only when its hard link identifies
the staged file. A completed database and metadata pair survives an interrupted cleanup.

The vault starts locked. Unlocking loads keys on the desktop host (Electron's embedded server).
A separate local authentication session (`local-auth.ts`) and current permissions govern chart
access. The unlocked host processes clinical plaintext in memory. Closing the Electron application
shuts down the embedded server cleanly and closes the SQLite WAL.

## Facts, projections and attachments

A write validates patient linkage and the expected revision. One SQLite transaction appends
an immutable versioned fact and updates its encrypted projection and request result. Request
IDs deduplicate identical commands and reject a different command with the same ID.
A clinical record retry returns the originally acknowledged fact while the record remains accessible.
Private drafts use the signed fact ID to detect stale saves and discards.
Corrections append facts so replay can rebuild the current view without rewriting history.
Date-only collection and encounter boundaries use the clinic calendar in America/Sao_Paulo.
Timestamped measurements keep their supplied instant. Exact lookup uses keyed tokens.
The current SQLite vault schema is version 10. New vaults index the opaque projection identifiers used to
verify lookup tokens and claims, and the sequence used to find the latest signed checkpoint.
These indexes and the proof record are part of the authenticated schema. The host accepts the
current vault format and rejects earlier schemas before modifying them. Rich search uses authorized values in memory.
An open vault retains the verified head hash, scope and key identifier for each stream.
Indexed reads authenticate the projection against that head. Appending a fact invalidates its
stream entry, and a change from another connection requires full verification before reuse.

The clinical graph check holds one read transaction for replay and link validation. It checks
each linked record against its patient and authenticates durable document contents. Once a
checkpoint has passed this policy, validation can replay the streams changed since that
checkpoint. Reassigning an appointment also rechecks existing links from the previous patient's
records. Divergent histories use the visible common ancestor at each checkpoint.

A newly provisioned working vault carries its verification proof inside SQLite. The producer
validates the clinical graph and accounts for committed changes before writing the proof at
clean close. A purpose-specific key derived from the vault master key authenticates the device,
schema, clinical policy, logical digest, Merkle frontier and digest of the SQLite file.
The first consumer derives the key and hashes the whole file under a SQLite writer reservation.
Only the fixed-size proof value is zeroed for this hash. Its page location and all surrounding
bytes are covered, and the value itself is checked for canonical framing, padding and a valid MAC.
This first unlock can reuse the producer's validation on a new host or profile. Durable documents
are included in the database hash. Ephemeral audio chunks are authenticated when read.
New recordings end with a seek index of frame lengths and ciphertext hashes. Its SHA-256
digest belongs to the encrypted patient-scoped manifest. On first playback the vault verifies
the index and file size, then authenticates only the chunks covering the clip. For recordings
created without this index, the first clip read verifies the complete audio digest and builds
the index in memory. Closing the vault clears the bounded in-memory cache.

A committed WAL after interruption can require a full recovery check. A changed clinical policy
requires revalidation under the new rules. Snapshot import and restore verify the clinical graph
before publishing the restored or enrolled working state. Clients allow up to 15 minutes for
recovery and keep the workspace locked until the host confirms access.

Authenticated chunks store large payloads on disk. SQLite holds the blob metadata. The
working vault, WAL and blobs stay on the hub. Ephemeral audio has a retention deadline.
Verified copies preserve referenced durable blobs and omit temporary audio.

## Signed history and rollback

Facts bind stream, scope and sequence to their authenticated envelopes and signed device
history. The vault uses ML-DSA-65 for facts, device authorization, checkpoints, snapshot manifests, and deltas. SQLite stores signatures as binary bytes. JSON interfaces use Base64url. Checkpoints commit to Merkle roots over ordered fact hashes.
For rollback detection, retain a newer trusted `.pepcheckpoint` outside the vault and pin
it with `--checkpoint`. The hub authenticates the vault and anchor and compares vault ID,
signer, sequence and root. A valid older prefix satisfies that minimum. A missing, invalid,
newer or divergent configured anchor prevents unlock. An attacker who can roll back both
files can defeat the freshness check.

Use `bun run vault:checkpoint publish` and `bun run vault:checkpoint verify` for offline
checkpoint operations. Both read the recovery secret as bounded JSON through protected
standard input. Published checkpoints use exclusive filenames and public metadata.

## Snapshots

Immutable, verified `.pepvault` snapshots carry a consistent copy for recovery and peer
enrollment. Publication stages and authenticates the active vault, verifies referenced durable
blobs and publishes exclusively as a Zstandard frame at level 22. A matching retry authenticates the existing snapshot and reuses its bytes. The restore flow expands the frame into an encrypted SQLite image before verifying it. Use the corresponding older app version for backups from earlier vault formats. Keep the
working database and its sidecars outside synchronized folders.

## Delta transfer between enrolled peers

Transfer immutable signed encrypted `.pepdelta` files between independently enrolled
working copies of the same vault. Start each peer from a verified snapshot. Review the
source, sequence range, and pending clinical conflicts before using `APLICAR`. Apply
creates an encrypted safety snapshot and appends original signed facts without replacing
the working vault. Use the CLI or the authenticated backup job API. The
[delta protocol](pepdelta-protocol.md) defines framing, authorization, recovery and operation.

The clinically visible projection of a conflicted stream stays at its last shared revision until
a clinician explicitly resolves it through the authenticated CLI or API. A resolution records the
reviewed heads and selected alternative in signed history and preserves the original revisions.
Collaborative rooms reconstruct the merged state from the original durable Yjs snapshots.
The hub keeps credentials and ephemeral audio in local
encrypted storage.

## Restore

In Settings, automatic backup uses the same command and job path as an operator backup.
Restore preflight authenticates the snapshot and binds the review to its digest and the
current vault state. Apply requires explicit `RESTAURAR` confirmation and a fresh preflight.
It creates an encrypted safety copy and revokes sessions. The staged working vault receives its
proof after import, identity and metadata changes. At publication the host checks the staged
checkpoint against the exact committed sequence and validates the policy on the destination.
Recovery journals recover the working database and its staged unlock metadata together. Automatic backup stays suspended after restore
until the administrator reviews the configuration.

With the server stopped, the `--restore-source` and `--restore-as-new` options restore into
a new path. The vault has no legacy importer. [Local access and recovery](../access-local.md)

## Administrator recovery

Stop the server that owns the vault. Run
`bun run recover:admin -- --confirm-local-recovery --vault <local.pepvault>` from the repository.
The release executable exposes the same operation with `--recover-admin`.
Provide `recoveryPassphrase`, `email`, `newPassword` and `reason` as JSON on protected
standard input. Recovery authenticates the vault, requires an existing administrator,
makes an encrypted safety copy, revokes sessions and records the reason. After restarting,
unlock the vault and sign in with the new password.
