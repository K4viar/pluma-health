# System invariants

Run `bun test formal/invariants` and `bun run invariants:verify` with the pinned Bun runtime (`.bun-version`) and the native Lean binary built by `bun run lean:verify`.
The CLI prints the explored bounds and each counterexample. It exits with code 1 if any
counterexample is found and code 0 when all five checks pass. The root type check includes the invariant project.

The Bun test suite also exercises same-timestamp audit commits and retries through HTTP and SQLite.
For its bounds and historical counterexample, see [Verify signed audit order](../../.agents/skills/verify-audit-order/SKILL.md).

The [implicit invariant audit](audit/README.md) records proofs, counterexamples, and replay instructions for revision `73f961d`.

Reviewed against the Wave 2 working tree based on `9f6efb38627de07bc253b230f81965e10d64ff5b`.
The policy is in [Formal verification policy](../../docs/architecture/formal-verification-policy.md).
The TypeScript searches enumerate every case in the stated abstractions. Contract probes decode
through the actual Effect schemas. The architecture check reads the current workspace.

## Invariant catalog

| ID     | Predicate                                                                                                                                                                                                                                                                                                                                                                                | Search bound and workspace connection                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| INV-01 | For every transition, prior approval facts persist unchanged. A new applied clinical AI fact exists iff the action is explicit approval by the authorized clinician for the current revision and the same pending proposal ID. The fact binds all three values. Only a manual edit can change the manual note or its revision.                                                                            | Breadth-first search to depth 5. Four proposal slots cover `ScribeDraftProposal`, `ScoreProposalCard`, `PrescriptionProposal` and `LabExtractionProposal`. Review IDs range over the four slots and the empty ID, clinician IDs cover authorized, unauthorized and empty, and review revisions are previous, current or future. It visits 1,035 states and checks 67,936 edges, including edit/reject ordering, mismatched reviews and approval retries. It verifies `ClinicianId` and `ProposalId` and scans `ai-pipeline` with [checkBoundaries](../../tooling/check-boundaries.mjs), whose production-source rules forbid edges to `vault-store`, `clinical-facts`, `projections` and `bun:sqlite`. |
| INV-02 | `winner = nonempty(manual) ?? structured ?? transcript`. Each competing nonempty source whose value differs from a winning manual note yields one valid `SourceConflict` with the original values and source evidence. The resolution field is the literal `kept_manual`.                                                                                                                | 64 states over manual absent/empty/v1/v2 and structured/transcript absent/v1/v2/v3. One manual literal includes whitespace to check verbatim preservation. The verifier inspects the exported schema literal and checks 8 resolution candidates.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| INV-03 | A required `Missing` field suppresses evaluation and produces a `PartialScoreCard` with the exact missing keys and no score. With complete input, only explicit denial supplies `false` in this fixture and the `ComputableScoreCard` contains the observed evaluator result. All field variants require evidence.                                                                       | Exhaustive 81 and 243 matrices of 4 and 5 required boolean fields. Confirmed fields carry `true`. The spy checks the evaluator's actual arguments and detects both boolean and numeric fallback by requiring zero calls on every missing matrix. Nine `TriStateField` schema probes cover valid, absent and empty evidence for each variant. The score is a fixed fixture result.                                                                                                                                                                                                                                                                                                                      |
| INV-04 | A Cloud ZDR request must use a verified HTTPS endpoint/provider/model/allowlist tuple and a supported wrapped path. Refused routes make zero sends and raise `ZdrPolicyViolationError`. Pseudonymized requests and retries omit all known identifiers; direct requests require a uniquely authorized credential and preserve original text. The response is restored exactly on the hub. | 528 cases across 12 local/cloud configurations, 4 paths and 11 prompts. The corpus covers synthetic Brazilian name, CPF, CNS, phone, email, date of birth and record number individually and together, plus a prompt without identifiers. Additional prompts cover a two-letter patient name, an internal patient ID and the Portuguese particles in and around João dos Santos. The retry path observes both sends after injecting one transient failure. The cloud schema's mandatory explicit boolean is checked alongside 7 configuration probes.                                                                                                                                                  |
| INV-05 | After evaluation, any blocking alert forces `blocked === true`, forbids direct emission and prevents an issuance write. Stale and direct attempts never write. `PrescriptionProposal` requires literal approval and rejects an unblocked proposal with a blocking alert.                                                                                                                 | All 16 subsets of one info, one warning and two blocking alerts. Each subset is evaluated for direct, approved and stale issuance, for 48 cases. The contract is checked on 192 payloads across the alert sets, both blocked flags and six approval flag variants.                                                                                                                                                                                                                                                                                                                                                                                                                                     |

The approval model treats commands as atomic and deduplicates equal states by shortest trace.
It covers orderings within the model, including repeated and stale commands. It does not model
session transitions, reconnects, storage transactions or parallel writes inside a command.
The import check shares the repository scanner's scope for statically identifiable module
specifiers. The ZDR model assumes the input identifiers are known. Its checks cover literal
identifiers in JSON request bodies and a modeled streaming request. The live adapter supplies
synthetic detection results through the AI SDK. Detection accuracy for unregistered identifiers
and provider behavior over the network require separate evaluation.
The score matrices establish the required-field gate independently of clinical formulas and
instrument-specific treatment of optional inputs.

## Live checks

The CLI and Bun test suite pass `withLiveInvariantAdapters` to `verifyAllInvariants`. Both run the
finite models and public schemas alongside these production checks. A thrown adapter error
becomes a counterexample.

| Invariant | Production path and fixtures                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INV-01    | The real Hono proposal and write routes run 40 transitions against an encrypted temporary SQLite vault. The verifier reads the signed clinical facts before and after each transition. Scribe generation appends exactly one actor-bound audit event without applying clinical wording; review, rejection and approval remain distinct. The lab trace uses an authenticated OCR fixture and checks extraction, discard, invalid approvals, stale chart revisions and retries.                                                                                                                                        |
| INV-02    | `ScribeService` merges preassigned transcript turns, manual notes and structured chart fields for all 64 cases.                                                                                                                                                                                                                                                                                                                                                     |
| INV-03    | `ScorePipeline` and native Lean CAGE run all 81 combinations of its four required fields. A model fixture supplies extraction replies. An observer records actual evaluation inputs while passing them through to Lean. The 243 five-field cases use the finite model.                                                                                                                                                                                              |
| INV-04    | `withZdrTextPolicy` applies `assertZdrPolicy` at the SDK model boundary for both modes, including direct text authorized for the exact credential and rejection of a wrong credential. An in-process transport echoes redacted prompts for generation, streaming and SDK retries. The synthetic prompts use labeled clinical identifiers and supply known patient names and the internal patient ID as context. Raw requests exercise unsupported provider options. |
| INV-05    | `evaluateProtocol` evaluates nine contexts covering allergy, duplicate therapy, pregnancy, renal blocking, a severe QT interaction, emergency and pediatric catalog gates, the adult age limit and an approval-required eligible proposal. Server issuance transitions use the finite model.                                                                                                                                                                        |

The live approval trace uses a synthetic patient and separate clinician, administrator and
read-only sessions. Proposing Scribe, CAGE and Rx leaves the chart unchanged. An administrator
edits the note after proposal generation, and all three stale write attempts must return 409
with zero clinical writes. The reviewer saves a Scribe section in a private draft and discards
it through the draft endpoint. The committed note retains its original content and revision.
The confirmation dialog itself has no server-side proposal dismissal command.

Score and Rx approvals check the generating clinician, committed note revision, private draft
revision and the text consumed from the shared Yjs room. The verification includes an Rx
refusal after another draft save and after a collaborative edit ahead of the next snapshot.
Another professional with clinical write access receives 404 for approval of someone else's
score or prescription. Current approvals each append one clinical fact. Replaying the same
command immediately adds zero facts. The verifier also checks refusal of a blocked prescription.

For Scribe the reviewer inserts the generated section into a real Yjs room and commits its
snapshot through the HTTP endpoint used by Web and Android. The committed note preserves the
manual edit and identifies the reviewing clinician. A stale snapshot revision returns 409 and
the read-only session receives 403. Scribe writes use the submitted note revision and content.
The server does not receive a Scribe proposal ID in a note save. The trace exercises the room
service directly for editing. Browser interactions, WebSocket transport and Android controls
are outside its scope.

INV-04 supplies a local `MockLanguageModelV4` for detection. The stream adapter splits a
placeholder across deltas and the retry check compares both outbound bodies. Four additional
cases require a `ZdrPolicyViolationError` and zero cloud sends when the local model is missing,
throws, returns invalid JSON or misses a registered name with different case and accents.

## Falsification

The test suite runs deliberately broken adapter variants using the same predicates. INV-01
reports the single-step direct Scribe write and the architecture probe rejects all four
forbidden imports. INV-02 reports a structured value replacing manual text. INV-03 observes the
Lean call after a missing field becomes `false`. INV-04 captures the raw name on an allowlisted
cloud send. INV-05 rejects the removed hard lock on a blocking alert. The test variants remain
in the test file and require no edits to the product packages.

The production falsification used Bun 1.4.5 and an isolated copy of `5d01185` with the live
adapter and revision guard applied. Each temporary mutation made `bun run invariants:verify`
exit 1 with `Chart changed without valid explicit approval` and a newly appended clinical fact.

| Guard removed                                          | Observed counterexample                                                                                                                                    |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Score and Rx proposal revision in `EncounterAiService` | Stale score and Rx requests returned 201 and appended `AcceptedScoreFact.v1` and `PrescriptionCreated.v1`. Rx also issued after the private draft changed. |
| Proposal owner in `EncounterAiService`                 | A different professional received 201 and wrote both types of approval fact.                                                                               |
| Optimistic revision in `NativeEncounters.update`       | A stale Scribe note edit returned 200 and appended `ConsultationUpdated.v1`.                                                                               |

The additional collaborative-edit case also failed against the original persisted-only revision
guard. Appending the reviewed Scribe section to the Yjs room before committing a snapshot let
a pending Rx command return 201 and append `PrescriptionCreated.v1`. With the current
guard the request returns 409 and the signed facts stay unchanged.
