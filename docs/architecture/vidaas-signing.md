# ICP-Brasil signing integration

## Status and activation

The integrated desktop/web signing path is implemented, tested using synthetic A3 certificates and a mocked IntegraICP v3 provider, and **disabled unless locally commissioned**. Local development uses only synthetic certificates and isolated mock provider responses. Provider test credentials, when available, are a separate commissioning check. Do not claim production ICP-Brasil verification until an accepted certificate signs a nonclinical document and the ITI validator confirms it.

The free CFM cloud certificate is issued to eligible physicians; it does not automatically grant a third-party application an IntegraICP channel. See the [CFM FAQ](https://certificadodigital.cfm.org.br/perguntas-frequentes/), [Valid Health onboarding](https://validcertificadora.com.br/pages/vidaas-health), [IntegraICP v3 API](https://developers.integraicp.com.br/api-reference/v3/index.html), and [ITI roots](https://www.gov.br/iti/pt-br/assuntos/repositorio/repositorio-ac-raiz).

Obtain a channel enabled for VIDaaS and register an exact HTTPS callback with Valid. The [official IntegraICP FAQ](https://validcertificadora.com.br/pages/integraicp-faq) describes PKCE, standard Base64 SHA-256 digests, RAW signatures, and exact callback registration; the full v3 response schema remains a commissioning dependency. Valid's [direct PSC integration checklist](https://valid-sa.atlassian.net/wiki/spaces/PDD/pages/3170173322) describes application registration and test certificate support. Do not assume direct PSC access or IntegraICP is free; request conditions from Valid before implementing a different protocol or embedding any credentials.

Deploy the isolated static callback in `packaging/vidaas-callback/` (e.g. a dedicated HTTPS Cloudflare Pages project, without a build command). Register its exact deployed URL, including trailing slash if applicable. The callback accepts a single `credentialId` or `CredentialId` query value, strips the query from browser history and displays the identifier for manual copy. Confirm the exact callback parameter with Valid during commissioning. Preserve the supplied security headers on the chosen host, disable analytics and query-string logging, and do not publish any certificate secrets or expose the clinical vault to serve it. No hosting is deployed by this change.

On the local server, set `PLUMA_VIDAAS_CONFIG` to the absolute path of a private JSON file readable only by the operator/server account. For explicit self-enrollment the minimum configuration is:

```json
{
  "channel": "YOUR_REGISTERED_CHANNEL",
  "callbackUri": "https://your-registered-callback.example/",
  "selfEnrollment": true
}
```

Self-enrollment is opt-in. Users with clinical write access and a configured CRM explicitly confirm the intended holder, CPF, CRM and first certificate binding before preparing the reviewed document. Only successful verified signing binds that CPF and declared CRM to their encrypted account, atomically with the archived original. Subsequent operations must match that identity and profile revision; a changed binding after review requires a new review. The same CPF cannot bind to multiple accounts within a vault, and operator-configured identities are reserved. CRM remains self-declared unless the operator has independently checked it. For stricter commissioning, omit `selfEnrollment` and supply `physicians` entries with `vaultId`, `userId`, `cpf` and exact `crm`; the server rejects mismatching accounts, CRM or certificates. An explicit operator binding takes precedence over self-enrollment.

By default, issuer certificates and fresh CRLs are retrieved from the existing allowlisted public repositories and checked against the bundled ITI trust anchors. Alternatively, provide all three arrays (`roots`, `intermediates`, `crls`) of absolute file paths for offline trust. Partial or invalid offline configuration does not fall back to network discovery. The operator must maintain a complete fresh chain and signed revocation evidence when using offline trust. Reassess the official root and policy lists on updates. Missing, stale, untrusted or unknown repository evidence blocks signing.

## Workflow and security boundaries

The server renders the exact reviewed clinical source, identified by its current authenticated source head, content digest and immutable issuance review. For formal clinical documents the approved mode, subject (including the separately identified companion for attendance accompaniment), requester when relevant, author, structured CRM-UF and any declared RQE, professional address/contact, issue date and purpose are frozen in the review. No current user profile substitutes for that author. A frozen layout can provide decorative clinic identification, logo and margins only; its arbitrary subtitle/footer cannot add unreviewed clinical claims. The reviewer must re-review if the patient demographics or relevant profile, source, clinical evidence, policy or selected layout revision changed before new electronic issuance.

- **Clinical record:** retained internally; legacy/unconfirmed identity is not an issued document. No patient-facing unsigned print, text delivery or signing action.
- **Paper-reviewed document:** only eligible reviewed paper modes can print the exact canonical output, with a handwritten signature by the identified physician still required. The host rechecks the revision and applicable regime immediately before printing. Reprinting does not replace the original author with the current reader.
- **Electronic candidate:** the same canonical model becomes a static PDF prepared by the host. Delivery uses the independently verified signed original only; the unsigned review preview is not an issued document. Generic uploaded unsigned PDFs cannot replace the approved source, even with an attestation of equivalence. Externally signed imports must contain the exact prepared bytes as an allowed incremental revision, not an arbitrary signed PDF from another source.
- **Prescriptions:** the separately reviewed current medication classification, safety evidence and applicable regime gate new delivery or signature. Unknown, mixed and unsupported controlled/regulated regimes do not produce dispensing documents. The Pluma does not implement SNCR issuance. A generic provider's cryptographic signature alone does not prove equality with an approved prescription; the generic signed-fetch path is unavailable.

Unsupported PDF glyphs/layout and optional content layers (including differing print/view content) fail closed. The physician obtains and reviews every page of the exact prepared PDF. The preview SHA-256 is bound to the attempt and explicit confirmation; opening or downloading a file alone is not approval. A different user cannot sign the reviewed revision. Completed consultation certification is an internal record signed by the clinician responsible for that completed version, distinct from patient-facing formal issuance.

Each attempt is in memory, expires after five minutes (15 minutes for the exact external PDF import), and is bound to a session, vault, device, reviewed clinician/identity, patient revision and source head. Rechecks occur before key operations and archival. A new preparation can replace an idle attempt in the same session; a busy preparation, authorization, poll or signature cannot be replaced. Cancellation or expiration invalidates the attempt immediately; while provider work is in progress, the slot and buffers remain owned until cleanup, and a late response cannot be archived. This does not undo an already transmitted or performed provider operation. Explicit offline trust changes invalidate in-flight signatures.

The server uses PKCE and explicit Valid VIDaaS provider selection. Only the provider-required clinician identity and SHA-256 of DER signed attributes are sent to Valid, not the PDF, patient identity or clinical text. It creates an ICP-Brasil PAdES AD-RB 1.3 candidate (OID 2.16.76.1.7.1.11.1.3), with the official policy internal hash and signed attributes, and verifies the returned raw RSA signature, A3 identity, certificate path and fresh CRLs. The actual embedded PDF signature and full ByteRange are checked. The signature contains an indirect DocMDP transform with P=1 (no subsequent modifications), following the [ITI VALIDAR developer guide](https://validar.iti.gov.br/guia-desenvolvedor.html); omission can cause an indeterminate verification result. ITI’s developer guide also lists health-document and professional-registration OIDs. Exact encoding and recognition remain unverified; do not fabricate certified professional attributes from a self-declared CRM. Unsupported static PDF structures, invalid identities, revoked certificates, provider errors and expired/reused attempts fail closed.

The signed PDF and separate validation-evidence document (certificate chain, CRLs, hashes, policy and verification time) are written together in the vault transaction. Evidence exceeding the ordinary 10 MiB attachment limit is archived losslessly as ordered 8 MiB text parts and a small version-2 manifest. The signed record links the manifest and every part; concatenate the parts in manifest order to reconstruct the original version-1 JSON. Ordinary upload limits remain unchanged. The resulting clinical archive retains both original bytes and evidence; corrections are new signed revisions. Generic uploaded PDFs do not acquire verified metadata. Local verification time and AD-RB do not constitute a trusted embedded timestamp or PAdES LTV/AD-RA. The existing RFC3161 archive checkpoint evidence is separate.

## Remote provider boundary

The server owns the approved PDF, clinician identity, revision checks, and PAdES construction. VIDaaS uses only the shared RAW-digest signing boundary; the obsolete provider-generated CMS path has been removed. Remote provider adapters own only their authorization protocol and credential lifetime; the shared completion path independently validates the certificate and requests a raw SHA-256 signed-attribute digest signature. A remote adapter must return a verified provider-specific certificate and a one-use signing capability; the shared verifier does not trust the provider's claimed identity or signature validity.

The authorization contract supports a registered HTTPS redirect or a short opaque QR payload rendered locally with the existing QR encoder. QR authorization is polled through the authenticated host, not through provider URLs in the browser. Polls are throttled, scoped to the original clinical session and revision, and stop on approval, denial, cancellation or failure. The physician explicitly approves the exact reviewed PDF and its preview digest before starting authorization. On the web, this approval explains that a QR confirmation will then finish and archive the same PDF automatically; the redirect flow still requires an explicit finish. The QR callback does not bypass the documented authorization, revision, or certificate checks. Credentials remain in the server adapter. Synthetic tests cover the QR lifecycle; no direct PSC QR adapter is enabled by production configuration. Confirm payload format, authentication and distribution rights with Valid before commissioning. Other remote providers can implement the same boundary after their own protocol and trust-policy review. VIDaaS, Bird ID and SafeID have separate opt-in configurations. SafeID uses the documented PKCE authorization, form token exchange and Base64 hash signatures. Direct VIDaaS PSC still requires confirmed production access.

## Release gates

- Provision the real channel and callback; validate the provider's credential authorization and RSA RAW responses.
- Verify a nonclinical signed PDF with [ITI VALIDAR](https://validar.iti.gov.br/) and an independent PDF viewer. Test revoked and expired certificates, clinician mismatch, replay and source changes.
- Confirm the operating procedure for CRL refresh, certificate rollover and account binding. Document consent/retention and applicable medical-document requirements.
- Test the signed-document workflow and backup recovery on the actual packaged platforms. Do not use real patient records for commissioning. The Android remote signing UI is implemented but physical-device testing remains pending.

## Preferred local-first providers

The commercial channel is optional. On the local server's desktop, Pluma now offers:

- **Windows certificate store:** enumerates eligible RSA certificates in the current operating-system user's personal store, including A1/A3 and VIDaaS Connect when the installed driver exposes a usable RSA private-key provider. Only SHA-256 signed-attribute digests reach the OS adapter. The key and authorization remain with the provider; Pluma does not collect PINs or export private keys. The result is an embedded PAdES AD-RB PDF candidate. The dedicated Windows CI test successfully imported a synthetic certificate into an isolated CurrentUser store and verified a signature generated by the native adapter. Physical A3 and VIDaaS Connect middleware remain unverified.
- **Assinador SERPRO:** connects to the documented local WSS endpoint `wss://127.0.0.1:65156/signer/` using normal browser certificate validation. It sends only the SHA-256/SHA-512 document digest. This path preserves the reviewed PDF plus a detached CAdES AD-RB .p7s, **not** an embedded PDF signature. Deliver both files together; do not use the PDF alone as a signed document. The server verifies the actual detached CMS, signed document digest, signing certificate commitment, approved policy identifier/internal hash, CPF, chain and fresh CRLs before archival. Versions 2.2/2.3 are accepted only before their current expiration in March 2029. A fresh random PDF metadata commitment prevents signature reuse across attempts.
- **VIDaaS cloud API:** remains an optional commissioned integration for remote access.
- **A1 PKCS#12:** Select a `.p12`/`.pfx` file (up to 1 MiB) and enter its password in the signing dialog. Windows defaults to an ephemeral .NET PKCS#12 import (no key export or installation in the certificate store); an explicit OpenSSL path remains supported. The Windows adapter needs acceptance on the packaged Windows host. The uploaded container is processed only by the loopback server in a private temporary directory removed after import; startup removes abandoned PID-tagged imports owned by the current OS user (legacy untagged imports after 24 hours). The password travels on stdin and the decrypted private key is used in memory, not exported to disk. An operator may still specify `PLUMA_A1_OPENSSL` and `PLUMA_A1_PKCS12` for the existing configured-file API path. Managed-runtime memory cannot guarantee complete erasure of all transient copies. Synthetic encrypted PKCS#12 testing passed on the shared runner.
- **A3 PKCS#11:** opt-in local OpenSC adapter. Configure trusted absolute paths for the vendor module (`PLUMA_PKCS11_MODULE`) and the OpenSC tool (`PLUMA_PKCS11_TOOL`). Omit `PLUMA_PKCS11_SLOT` and `PLUMA_PKCS11_ID` for automatic selection only when exactly one initialized token and one certificate object are visible; otherwise explicitly select both identifiers. No arbitrary middleware is loaded. The PIN is passed through the child environment, not command arguments; other processes under the same OS account may be able to inspect that environment. Do not activate on shared or untrusted hosts. Real token and platform tests remain required.

Physicians obtain their personal certificate directly (free through CFM if eligible), install the provider middleware and set their CRM in the Pluma profile. On first local signing, they enter their CPF. A verified signature from a certificate containing that CPF binds it and the current CRM to the encrypted local account; later signatures reuse that binding. The same CPF cannot bind to multiple accounts in one vault. The CRM is self-declared, not independently verified against the CFM registry; this is certificate possession/identity verification, not a professional-registration verification service. Changing the bound CPF or CRM is refused; an audited administrative re-enrollment workflow is still needed. Local signing does not require any per-physician JSON file, API channel, central Pluma server or subscription.

All providers using automatic trust discovery bundle the six ITI-published trust anchors. Issuer certificates and fresh CRLs are retrieved from a fixed allowlist of public CA repository hosts, with bounded responses, timeouts, no redirects and full independent chain/revocation validation. Unknown repositories, expired/missing revocation evidence and unsupported certificate/key formats fail closed. Repository coverage, real certificate interoperability, SERPRO desktop TLS authorization and Windows driver behavior must be tested with actual credentials on supported operating systems. Local-provider access requires a direct loopback request with a local Host/Origin and no proxy-forwarding headers. Do not expose the local signing API through reverse proxies that rewrite requests as direct localhost traffic. Remote-provider signing remains available through the authenticated hub.

Setup links: [CFM](https://certificadodigital.cfm.org.br/), [VIDaaS Connect](https://validcertificadora.com.br/pages/certificado-em-nuvem), [SERPRO installers](https://artefatos-assinador.serpro.gov.br/), [SERPRO protocol](https://www.assinadorserpro.estaleiro.serpro.gov.br/minimalista/tutorial/index.html), [ITI AD-RB policies](https://www.gov.br/iti/pt-br/assuntos/repositorio/assinatura-digital-com-referencia-basica-ad-rb). Synthetic tests do not establish independent ITI validation or legal compliance. Every prepared PDF still requires manual review; embedded SERPRO PAdES, trusted time renewal, and live packaged-platform commissioning remain pending.


## Bird ID and SafeID

Set `PLUMA_BIRDID_CONFIG` to a private JSON file containing `clientId`, `clientSecret`, `callbackUri` and explicit `selfEnrollment: true`. No credentials are distributed with the software. Authorization uses PKCE and state, fixed HTTPS provider endpoints, certificate discovery and RAW SHA-256 signatures. The static callback also supports the OAuth code/state pair; the current user copies the returned credential into Pluma. Provider-specific QR webhook commissioning is not implemented.

Every document uses a new single-signature authorization, with a five-minute local attempt expiry. Tokens are not retained after signing. Local cancellation, logout and vault lock clear pending attempts; no remote token revocation is claimed. Provider and real-device tests remain release gates. SafeID is opt-in using `PLUMA_SAFEID_CONFIG` (same private JSON fields). Its [public developer documentation](https://pscsafeweb.safewebpss.com.br/Docs/) specifies the redirect, token exchange, certificate discovery and RAW signature formats; no sample credentials were used. Provider commissioning and distribution terms remain required. Direct VIDaaS PSC remains disabled.


## Synthetic interoperability CI

The path-scoped `signing-verify.yml` workflow exercises OpenSSL, OpenSC and SoftHSM2 on an isolated runner. Tests generate a private temporary token store and import only the checked-in synthetic key/certificate. No synthetic trust anchors are added to production. Local setup uses `PLUMA_TEST_SOFTHSM_TOOL`, `PLUMA_TEST_PKCS11_TOOL` and `PLUMA_TEST_SOFTHSM_MODULE`. The virtual token test verifies incorrect PIN rejection, RSA signing and missing certificate rejection. Actual device middleware, production certificate chains and provider interoperability remain separate gates.

The settings page includes a provider diagnostic, a fictitious-document local signing test, and Windows certificate expiration warning (30 days). A configured provider is not asserted to be operational. Revocation is checked at every signing; settings show configuration and certificate expiration on demand, without periodic network validation. Windows certificate enumeration requires an explicit CPF on first use or an existing verified identity and returns only matching certificates. A1 supports direct one-use file selection; A3 requires operator configuration. Arbitrary middleware scanning or secret persistence is not enabled. Explicit sign-out, password revocation and vault lock clear local in-memory signing authorizations.


## Scope boundary

Advanced AD-RT/AD-RA, PA/LPA and detached timestamp-renewal experiments are out of scope for this release. Existing archive checkpoint timestamp functionality is unchanged apart from SHA-2 hardening. This branch focuses on AD-RB signing, exact PDF review, identity, revocation, and immutable archival. No production provider is commissioned.

Offline Android smoke: `./gradlew :app:assembleDebug -PplumaBundledDebug -PreactNativeArchitectures=x86_64` avoids an HTTP Metro dependency. Native signing E2E remains a release gate.


## Windows VIDaaS Connect and the post-signing workflow

[VIDaaS Connect documentation](https://validcertificadora.com.br/blogs/central-de-ajuda/como-instalar-e-usar-o-vidaas-connect) assigns the setup QR to the official Windows middleware. The Pluma Windows adapter enumerates eligible certificates from the current user's store after the physician pairs the certificate. Live enumeration and authorization, including any additional phone prompt, must be verified with an eligible certificate. There is no documented free route here to generate a VIDaaS per-document QR inside Pluma, and the mock QR is not a production integration. Do not copy vendor sessions, embed credentials, or treat the freely accessible manual signer as an API.

For the no-API workflow, use the official Connect and the Windows certificate store.
The user opens the exact generated PDF in a separate review tab (download still
available), then explicitly authorizes the signature in Pluma. The unsigned source is always generated from the approved model; arbitrary source uploads are not eligible. During signing, Pluma waits for the Windows provider
and explains that the phone may request approval. The Windows signing request
uses a bounded extended deadline, rather than the default 15-second client timer.
Success makes the signed PDF
available without importing a file or clicking a second completion button. The
Connect QR authorizes a connection; it is not proof of a per-document phone
approval. The provider's session settings determine when it reconfirms.

After a verified embedded signature, the immutable archive is the single source for delivery. A signed revision is matched by source head, not edited text or timestamp. Historical originals retain exact bytes and their archived validation time, without a claim of current certificate status or a new emission. Web Share verifies bytes and access, and invalidates prepared files on document/pair/epoch change. The SERPRO PDF and detached P7S have independent archived digests and sizes; deliver both together. Compatible Web Share sends both files; Android verifies both byte streams before export and uses two explicit file pickers. If the second picker is cancelled, the first copy cannot be recalled and the app identifies the incomplete pair. It can resume the P7S only after confirming the same pair and access scope. Older detached metadata without a proven pair remains explicitly historical, never reconstructed. Never send a print-to-PDF copy as digitally signed. No auto-send to the patient.

### Download from Pluma Desktop

In Settings → Perfil e agenda → Assinatura digital ICP-Brasil, local Windows
Electron offers **Baixar instalador do VIDaaS Connect**. The fixed vendor URL,
version 1.5.1, byte count and SHA-256 in `apps/desktop/src/vidaas-connect.ts`
were checked against the official Valid download on 2026-12-09. The installer
is unsigned (no Authenticode certificate table). The digest pins the observed
vendor artifact, but does not establish publisher trust. A native save dialog
requires user interaction; the download is streamed with a size limit, verified
before publication, and never overwrites an existing file. Windows internet-origin
warnings are retained. Pluma reveals the verified file and does not execute it,
elevate privileges, bypass SmartScreen, or install the vendor software silently.
The physician must review the source, complete the official installation, pair
Connect and refresh the certificate list. A changed artifact fails closed; update
the pinned manifest only after reviewing the new official version. No installer
is bundled or redistributed by Pluma. Remote clients use the official
vendor page, not an installer RPC.
This path does not require a commercial API or provider credentials.

### Acceptance test with the official Windows middleware

Use an isolated Windows desktop, an empty Pluma vault, and a physician-owned
CFM test or live certificate with the holder present. Use only a fictitious
patient and clinical document, clearly labeled as a test. Do not use the
holder's production vault, copy private keys, or hand over passwords or PINs.

1. Obtain the Windows installer from Valid's official page. Verify its publisher
   before installing on a clinic workstation. An unsigned installer can be
   inspected in a disposable offline VM, but that is not production approval.
2. In Connect, choose **Instalar certificado**. The certificate holder completes
   its QR authorization on their phone. Back in Pluma, choose **Certificado do
   Windows**, refresh the certificate list and confirm the intended certificate.
   Record whether the signing request asks for a second phone approval or whether
   the paired session works without one. Do not change the holder's token policy
   or reuse a provider authorization outside the documented flow.
3. Review the exact prepared PDF, authorize once, and confirm the resulting
   artifact appears in the correct clinical revision with evidence. Restart the
   app and open the archived PDF again; confirm the download and the file
   offered to the system share action have the same SHA-256 as the archive.
4. Submit only that fictitious signed document to ITI VALIDAR. Require an
   approved signature and matching identity. Repeat after declining authorization,
   with the Connect session expired, and after editing the clinical revision.
   The blocked cases must not create or offer a signed artifact.
5. Record OS, Connect version, approval prompts, case results and ITI outcome.
   Live acceptance does not prove a free API for emitting a per-document QR
   inside Pluma. Do not turn on cloud routes to make this test pass.

### Import of an externally signed PDF

Enabled by default for direct local clients and authenticated clients of the configured HTTPS hub. Set `PLUMA_EXTERNAL_SIGNING_PREVIEW=0` to disable. Native key/PIN operations remain loopback-only. Choose **Assinar fora e importar**, download the
server-generated revision, sign it externally, and return it within 15 minutes.
The app never uploads to any signing service itself. Use only synthetic records
until the chosen external signer and applicable data-handling terms are verified.

The prototype requires the exact prepared bytes, a single classic incremental
PDF revision with an invisible signature and DocMDP P=1, and PAdES AD-RB 1.3
with a full signature ByteRange, matching signer CPF, trusted chain and fresh
revocation evidence. Only the objects needed to attach that one signature may
change. Rewritten, visibly stamped, or unsupported outputs are rejected. The
approved revision and session must still be current when the archive is written.
There is no silent fallback to storing an unverified file as a signed document.
The actual output from the public VIDaaS signer has not been commissioned; a
synthetic compatible artifact proves the verifier, not product interoperability.


### Consultation certification and live acceptance

Completed consultations can be signed as a first-class source. The immutable PDF
is bound to the consultation and patient heads; a reopened consultation retains
the old artifact and links a newly signed revision to the preceding SHA-256.
AI assistance is an explicit clinician disclosure, not inferred from the text.
The review box records preparation time, not a trusted timestamp. Formal document profiles may contain declared RQE when applicable; neither CPF matching nor the certificate independently verifies the CRM/RQE registration.

Rich clinical content is rendered server-side. Unsupported nodes are rejected
rather than silently discarded. The QR points to the public ITI validator, not a
provider authorization or a document-specific verification URL. Printing does
not preserve the digital signature.

On Windows, pair VIDaaS Connect and run from the repository:

```sh
bun run signing:live-smoke
```

Select the certificate and authorize both test signatures. The command writes
`output/signing-live-<timestamp>/pades-etsi.pdf` and `pbad-pades.pdf` and checks
both locally. Validate both fictitious PDFs in ITI VALIDAR and Adobe Acrobat Reader.
Record the reader, middleware and OS versions, identity, chain, policy and
integrity results. PBAD remains the default pending real interoperability
evidence. The Settings test is a single fictitious PDF and does not create a
patient record or bind a clinical identity.

Neither synthetic tests nor the visible box establish SBIS/CFM NGS2 certification.
Prescription emission remains distinct from pharmacy dispensing and SNCR
integration. Live external signer compatibility, Windows ephemeral A1 import,
and physical Android export/reimport must be verified before release.
