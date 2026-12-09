# Signing branch security review — synthetic verification

Scope: source review of the signing routes, provider adapters, local certificate subprocesses, callback page, browser/Android clients, certificate validation and immutable archival. This is an internal engineering review, not an external penetration test, accreditation or production approval.

## Findings and mitigations

| Boundary | Finding / remediation | Residual risk / release gate |
| --- | --- | --- |
| Authorization | Bind attempt to authenticated clinician, device, vault, source and patient revisions; recheck clinical permission and revision before private-key operation and archival. One attempt per session; idle replacement; short expiry; explicit document review; reject explicit trust changes during signing. | Server/OS compromise and a dishonest review attestation remain outside the guarantee. Validate concurrent changes and logout on packaged platforms. |
| Professional identity | Successful signing verifies certificate CPF and binds it to the encrypted local account. CRM is self-declared, not checked against CFM. | Confirm the professional registration independently before clinical use; certificate possession does not prove registration status. |
| Certificate enumeration | Windows discovery now requires supplied or bound CPF, excludes reserved identities and mismatches, rechecks session after enumeration. Local-only, POST body avoids identifiers in request URLs. | A local first-time user who knows another unbound CPF could discover a matching public certificate. OS account trust remains a boundary. |
| PKCS#11 discovery | Configured trusted module only; exactly one initialized slot and one unambiguous ID when unspecified. Accept legacy hex and newer decimal-plus-hex identifiers. PIN only passed to middleware process environment, cleared from the retained closure after use. | A process under the same OS account may inspect environment/memory; no zeroization guarantee for managed strings; hardware and vendor driver testing required. |
| A1 | Password on stdin; decrypted key in local memory. File selection imports the encrypted container into a private temporary directory and removes it after import; startup removes abandoned imports without touching live-process files. | A compromised host can read process memory. Configured path/executable must be operator trusted. |
| PDF | Static input restriction, explicit review, local full ByteRange/signature checks, immutable archive and chain/CRL evidence. Independent OpenSSL and pyHanko verify synthetic signature. | External PDF equivalence is attested by physician, not proved by renderer. Poppler recognizes but does not validate PBAD.PAdES. |
| VIDaaS | Single RAW SHA-256 digest path through the shared PAdES verifier; obsolete provider-generated CMS route removed. | Live provider response schemas and ITI VALIDAR acceptance remain commissioning gates. |
| OAuth / callback | PKCE, state binding where supported, strict response validation, no redirect following; isolated no-store callback removes URL query and has no third-party scripts. | Live provider response schemas and callback hosting/log retention must be confirmed; shared client secrets cannot be distributed. |
| Trust | Explicit pinned official roots, signature-verified chain, fresh signed CRL per non-root, bounded CA repository retrieval. No background revocation polling; each signing is checked. | CRL replay within a still-valid CRL period, CA availability and repository/root rollover; do not weaken fail-closed signing. |
| Android | HTTPS-only; bundled debug APK startup verified in disposable API 36 emulator. | Full native signing UI / SAF PDF save review against a synthetic HTTPS hub and real device test remain pending; exported PDF is plaintext outside vault. |

## Validation gates before opening a production release

- Green targeted signing, HTTP, cryptographic, synthetic token and client regression tests. Dedicated Windows CI passed with an isolated synthetic CurrentUser certificate store and real RSA signing. Complete native Android signing UI end-to-end, including cancellation, expiry, access loss, file handling and replay.
- Confirm provider contracts, approved credentials, official CPF/certificate response shape, QR and callback behavior, and commissioning authorization. No real secrets in repository.
- Independent review of PKCS#11 PIN handling, trust validation, local request boundary, PDF parser attack surface, authorization races and clinical evidence retention.
- Real ICP-Brasil signature on a synthetic clinical PDF validated independently by ITI VALIDAR. No clinical deployment until approved.

Release scope: the existing focused synthetic signing tests and browser document workflow are the local review gate. Real-provider commissioning, physical Windows middleware interoperability and native Android signing are outstanding platform checks, not reasons to develop additional signature formats. The signed artifact includes the original issuance date and certificate type; printable/HTML/text exports are not ICP-Brasil signed files. The signing-only direct-local request check rejects forwarded headers; proxies must not rewrite remote requests into indistinguishable direct local requests.

The review accepts the documented same-OS-account PIN exposure and first-use public certificate enumeration risks for local installations. Do not expose local signing to remote clients, share the host account with untrusted users, or claim CRM verification. These limitations do not require new credential infrastructure for the dev merge.
