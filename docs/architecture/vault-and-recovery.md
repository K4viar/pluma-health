# Vault and recovery

## Keys and access

The hub stores the active vault in `bun:sqlite` in WAL mode. Versioned AES-256-GCM envelopes
protect clinical facts, identity state, projections and blob chunks before database or disk
writes. A bounded, calibrated Argon2id derivation from the recovery passphrase protects the
random vault master key (VMK). Random data encryption keys (DEKs) isolate patient data.
Purpose-separated HKDF derives keys for distinct uses, including authentication and exact
lookup. Changing the recovery passphrase rewraps the VMK.

First-time creation holds the vault lease while it stages the database and journals its unlock
metadata. When creation includes the first administrator, the request must supply a profile
password distinct from the master password. The hub initializes that administrator and session
in the staged database before publication. Startup removes a partially published database only when its hard link identifies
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
Appending a fact invalidates its stream entry. The next indexed read rebuilds the stream history
and retains the head metadata only after authenticating the projection and matching the lookup.
Every read still authenticates the projection. Rollback clears the cached heads, and a change
from another connection requires full verification before reuse.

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

Private assistant conversations append one durable, scope-encrypted segment per completed turn.
The signed `AssistantThreadTurnAppended.v1` fact authenticates the head, previous blob ID and
cumulative message count. Blob and head commit together; rename/trash/restore keep that head.
The first append to an older inline conversation preserves its original messages in the first
segment. Reads check scope, thread, owner, patient, consultation and chain counts; a missing or
invalid segment is an error, not an empty history. Model calls read at most the latest 12
messages. Lists use metadata. Ordinary GET and POST/SSE responses still return the full history.
Updated Web and Android clients request a thread revision and opt into a turn receipt. When their
base revision matches, the JSON response or SSE `done` contains only the new pair and thread
metadata. A stale/missing base gets the complete authoritative thread with no second model call.
Disconnected streams reconcile by reading; the client does not replay an ambiguous send.
A receipt updates only a current, idle detail. If a GET is already in flight, the clients cancel it
and reconcile with a post-commit GET so a delayed response cannot replace newer history.
Independent real-time invalidation can also trigger a full read. Full recovery snapshots and signed deltas preserve these
segments. On recovery and delta preflight, every new turn (including unselected conflict branches)
is checked against its own signed predecessor. The first segment must match every field of the
original inline prefix. The selective clinical archive is not a backup of private assistant conversations.

Keep a verified pre-upgrade snapshot and upgrade every standalone/server hub before exchanging
deltas. Earlier vault readers do not understand the new turn fact; wire compatibility with older
clients does not make a vault writable or recoverable by an older hub after the first new turn.

## Signed history and rollback

Facts bind stream, scope and sequence to their authenticated envelopes and signed device
history. The vault uses ML-DSA-65 for facts, device authorization, checkpoints, snapshot manifests, and deltas. SQLite stores signatures as binary bytes. JSON interfaces use Base64url. Checkpoints commit to Merkle roots over ordered fact hashes.
For rollback detection, retain a newer trusted `.plumacheckpoint` outside the vault and pin
it with `--checkpoint`. The hub authenticates the vault and anchor and compares vault ID,
signer, sequence and root. A valid older prefix satisfies that minimum. A missing, invalid,
newer or divergent configured anchor prevents unlock. An attacker who can roll back both
files can defeat the freshness check.

Use `bun run vault:checkpoint publish` and `bun run vault:checkpoint verify` for offline
checkpoint operations. Both read the recovery secret as bounded JSON through protected
standard input. Published checkpoints use exclusive filenames and public metadata.

## Snapshots

Immutable, verified `.plumavault` snapshots carry a consistent copy for recovery and peer
enrollment. Publication stages and authenticates the active vault, verifies referenced durable
blobs and publishes exclusively as a Zstandard frame at level 6 (the frame wraps ciphertext, so higher levels cost orders of magnitude more CPU for no meaningful size change; any level decompresses in any version). A matching retry authenticates the existing snapshot and reuses its bytes. The restore flow expands the frame into an encrypted SQLite image before verifying it. Use the corresponding older app version for backups from earlier vault formats. Keep the
working database and its sidecars outside synchronized folders.

## Delta transfer between enrolled peers

Transfer immutable signed encrypted `.plumadelta` files between independently enrolled
working copies of the same vault. Start each peer from a verified snapshot. Review the
source, sequence range, and pending clinical conflicts before using `APLICAR`. Apply
creates an encrypted safety snapshot and appends original signed facts without replacing
the working vault. Use the CLI or the authenticated backup job API. The
[delta protocol](plumadelta-protocol.md) defines framing, authorization, recovery and operation.

The clinically visible projection of a conflicted stream stays at its last shared revision until
a clinician explicitly resolves it through the authenticated CLI or API. A resolution records the
reviewed heads and selected alternative in signed history and preserves the original revisions.
Collaborative rooms reconstruct the merged state from the original durable Yjs snapshots.
The hub keeps credentials and ephemeral audio in local
encrypted storage.

## Restore

In Settings, automatic backup uses the same command and job path as an operator backup.
Consultation events and a periodic scheduler compare signed clinical fact sequences against
the latest successful snapshot. Daily schedules use the configured IANA time zone. The
shutdown routine waits for an already queued backup and captures newer clinical changes
before disposing the runtime, subject to a bounded shutdown window. Local replicas use
staged, hash-verified copies and signed replication request/completion audit facts for
retries after unlock. Optional retention removes only authenticated, automatically created
primary artifacts after successful publication and preserves pending replicas, manual and
safety snapshots. Remote cloud-provider confirmation and incremental recovery chains are
not part of this format; every snapshot remains independently restorable.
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
`bun run recover:admin -- --confirm-local-recovery --vault <local.plumavault>` from the repository.
The release executable exposes the same operation with `--recover-admin`.
Provide `recoveryPassphrase`, `email`, `newPassword` and `reason` as JSON on protected
standard input. Recovery authenticates the vault, requires an existing administrator,
makes an encrypted safety copy, revokes sessions and records the reason. After restarting,
unlock the vault and sign in with the new password.

### Experimental archival repository

Automatic backups can opt into a logical encrypted-row repository. Keep the entire destination, including the hidden `.pluma-repository-v1` directory: recovery manifests reference shared encrypted blocks and are not portable alone. Manual and safety snapshots remain self-contained. Restore by local manifest path with its repository present. Each manifest can be recovered independently, without replaying previous versions; verification reconstructs the authenticated logical snapshot. Rotation removes manifests, not shared blocks. Offline copy-compaction can reclaim unreachable recovery blocks without destructive in-place collection: stop every writer to the repository and run `bun run vault:repository-compact -- --vault PATH --source DIRECTORY --destination NEW_DIRECTORY`, supplying the recovery passphrase on protected stdin as JSON. The destination must not exist. Every retained recovery point (including portable snapshots) is authenticated against the source vault and reverified after copying. The origin is untouched; do not use a destination marked `.pluma-compaction-incomplete`. After independent verification, configure the new directory and retire the old copy only under the applicable retention policy. This command operates on one vault’s recovery repository; clinical archive versions and mirrors are not automatically pruned. Remote mirrors need filesystem support for the publication protocol; a copied manifest alone does not confirm remote recoverability.

New fact payloads, projections and blob chunks can use adaptive Zstandard compression before authenticated encryption (levels 3, 6, 12, 22). Existing encrypted facts are not rewritten. The compression level is saved in the vault policy. Deduplication is scoped to ciphertext within one vault; identical plaintext encrypted separately is not promised to deduplicate.

Desktop consultation capture supports optional archival in Opus (12–64 kbps), FLAC or PCM. The physician selects a consent PDF belonging to that consultation and explicitly attests authorization. The application checks linkage and PDF format, not authenticity of the patient's signature. The archive is a durable clinical document with encoded-byte and captured-PCM commitments; lossy Opus is not a bit-exact copy of PCM. Temporary transcription buffers are not included in backups. Successful recording finalization is required; interrupted capture recovery is not yet implemented. Audio archival requires a justified indefinite retention policy or a specific review date. Review dates are not deletion deadlines. Clinicians can revise the policy and place or release a documented legal hold through append-only authenticated document revisions without modifying the original recording or consent metadata. In-place restore preflight and publication refuse candidates that would remove an active audio legal hold or its recording/consent commitment. Restoring to a separate vault remains possible; a separate restore does not replace the protected live archive.

Optional RFC 3161 timestamping uses a configured HTTPS timestamp authority and explicit trusted certificates. Only a digest of a domain-separated signed vault checkpoint is transmitted, not medical content. The encrypted audit history preserves the verified response, request, checkpoint and trust-anchor fingerprints. Consultation mode batches pending changes on the periodic tick; daily/weekly/monthly mode evaluates after 20:00 local time. A successful timestamp binds the included data to a time no later than issuance, not the truth of the consultation or the exact recording time. Actual ICP-Brasil accreditation, provider credentials, long-term renewal and independent evidence export still require validation. No default authority is contacted.

No automatic destruction of signed clinical history is introduced. Indefinite retention is not a declaration of lawful indefinite retention of every audio recording; purpose, legal basis, withdrawal, lawful disposal of historical copies, and patient rights require separate governance and implementation before production deployment.

### Selective clinical archives

Independent schedules and destinations support both a full operational snapshot and an encrypted selective
clinical archive (`.plumaclinical`). The selective profile independently includes or excludes
raw transcript facts, drafts and scheduling data. The default selective profile excludes all
three. Patient identity and clinical records, approved encounter documents and subsequent
amendments, archived documents/audio and their consent/retention events are preserved.
A transcript excerpt explicitly incorporated into a retained clinical fact remains part of that
fact. Previously published archives are not retroactively scrubbed.

Encounter document approval creates an attributed, internally signed vault fact. Subsequent
changes require an explicit amendment with a reason and the expected current revision.
Earlier approved versions remain in the history. This approval is not an ICP-Brasil qualified
medical signature. Existing symbolic signatures on issued documents are not upgraded by backup.

Selective archives store compressed authenticated encrypted objects with vault-scoped
deduplication and immutable signed manifests. Changed roots link to the preceding manifest SHA-256; unchanged roots, profile and recovery envelope reuse the existing manifest. Clinical versions are not automatically rotated. Keep the manifest and the entire
`.pluma-clinical-v1` repository directory together. A selective archive cannot restore the live
vault, credentials or settings. Complete backups use their own configured primary and mirrors, defaulting to local
`full-recovery` when no separate routine is configured. Overlapping destinations are refused. Keep
separate complete recovery copies, and do not externally sync the live vault or its parent.

Offline verification is available with `bun run vault:clinical-archive verify --archive PATH`
and the recovery passphrase supplied as JSON on stdin (the same input format as vault snapshot
tooling). Use `--public-key KEY` to pin a separately trusted archive signing key. Without it,
verification establishes internal consistency, not independently trusted signer identity.
The explicit `extract --archive PATH --destination NEW_DIRECTORY` operation additionally
exports decrypted NDJSON facts and original binary blobs to a newly created private directory.
Treat these as sensitive plaintext. This is an evidence/data extraction tool, not an operational
vault import or independent qualified-signature validator.

Changing the inclusion policy prevents queued artifacts of another profile from replicating
to the newly selected destinations. It does not erase prior archives or shared blocks.
Clinical-archive shared-object reclamation, disposal across historical/remote copies, and external
timestamp-provider validation remain separate work. Archive publication runs on a separate worker using a consistent read-only WAL transaction; an authenticated prior checkpoint allows reuse of complete index subtrees and extraction of only newly appended facts. Historical encrypted objects still undergo an integrity pass, and the source vault is verified before reading.
