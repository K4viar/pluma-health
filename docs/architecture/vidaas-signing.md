# VIDaaS qualified signing integration

## Status and activation

The integrated desktop/web signing path is implemented, tested using synthetic A3 certificates and a mocked IntegraICP v3 provider, and **disabled unless locally commissioned**. Do not claim operational or regulatory readiness until a real physician signs a synthetic document and an independent ITI VALIDAR verification succeeds.

The free CFM cloud certificate is issued to eligible physicians; it does not automatically grant a third-party application an IntegraICP channel. See the [CFM FAQ](https://certificadodigital.cfm.org.br/perguntas-frequentes/), [Valid Health onboarding](https://validcertificadora.com.br/pages/vidaas-health), [IntegraICP v3 API](https://developers.integraicp.com.br/api-reference/v3/index.html), and [ITI roots](https://www.gov.br/iti/pt-br/assuntos/repositorio/repositorio-ac-raiz).

Obtain a channel enabled for VIDaaS and register an exact HTTPS callback with Valid. Confirm commercial terms, credential callback shape and RAW signature semantics with the provider. Use a dedicated minimal HTTPS callback that displays the returned credential identifier only; the physician copies it into the pending Pluma signing dialog. Avoid analytics, third-party scripts, URL logging, browser history retention and patient data on the callback. Do not expose the clinical vault or its HTTP service publicly to serve this callback. No callback hosting is deployed by this change.

On the local server, set PLUMA_VIDAAS_CONFIG to an absolute path to a private JSON file readable only by the operator/server account. The following is a template, not real credentials:

```json
{
  "channel": "YOUR_REGISTERED_CHANNEL",
  "callbackUri": "https://your-registered-callback.example/vidaas",
  "physicians": [
    {
      "vaultId": "YOUR_VAULT_ID",
      "userId": "VERIFIED_LOCAL_PHYSICIAN_ID",
      "cpf": "00000000000",
      "crm": "EXACT_VERIFIED_CRM_FROM_USER_PROFILE"
    }
  ],
  "roots": ["/absolute/path/official-icp-root.crt"],
  "intermediates": ["/absolute/path/issuing-ca.crt"],
  "crls": ["/absolute/path/issuing-ca.crl", "/absolute/path/root-ca.crl"]
}
```

The operator must verify CPF, active CRM and local account identity before creating a binding. The server only accepts an exact matching CRM, account and vault. The certificate itself must independently contain the bound CPF. Roots are pinned to ITI-published document-signing roots v4, v5, v6, v7, v12 and v13 as verified on 2026-12-05; TLS, code-signing, revoked and expired roots are not accepted. Reassess the official root and policy list on updates. The operator must maintain the issuing chain and fresh complete signed DER CRLs for every non-root certificate. Missing/stale/untrusted revocation evidence blocks signing. No automated CRL acquisition is included; use a controlled refresh process and atomic file replacement.

## Workflow and security boundaries

By default the server renders a text PDF from the approved clinical source and patient revision. Unsupported rich layouts or glyphs fail closed; the physician may explicitly select a final static external unsigned PDF instead. External PDFs do not independently prove textual equivalence. The physician downloads the exact prepared bytes, compares every page with the approved source, and explicitly attests the review. The evidence records the source origin. Structured prescriptions, exam requests, certificates and approved encounter documents are supported. A different user cannot sign a revision on behalf of the approving physician. Each attempt is in memory, expires after five minutes and is bound to a session, vault, device, clinician, patient revision and source revision. Changes to either revision invalidate the operation.

The server uses PKCE and explicit Valid VIDaaS provider selection. Only the provider-required clinician identity and SHA-256 of DER signed attributes are sent to Valid, not the PDF, patient identity or clinical text. It creates an ICP-Brasil PAdES AD-RB 1.3 candidate (OID 2.16.76.1.7.1.11.1.3), with the official policy internal hash and signed attributes, and verifies the returned raw RSA signature, A3 identity, certificate path and fresh CRLs. The actual embedded PDF signature and full ByteRange are checked. Unsupported static PDF structures, invalid identities, revoked certificates, provider errors and expired/reused attempts fail closed.

The signed PDF and separate validation-evidence document (certificate chain, CRLs, hashes, policy and verification time) are written together in the vault transaction. The resulting clinical archive retains both original bytes and evidence; corrections are new signed revisions. Generic uploaded PDFs do not acquire verified metadata. Local verification time and AD-RB do not constitute a trusted embedded timestamp or PAdES LTV/AD-RA. The existing RFC3161 archive checkpoint evidence is separate.

## Release gates

- Provision the real channel and callback; validate the provider's credential authorization and RSA RAW responses.
- Verify a nonclinical signed PDF with [ITI VALIDAR](https://validar.iti.gov.br/) and an independent PDF viewer. Test revoked and expired certificates, clinician mismatch, replay and source changes.
- Confirm the operating procedure for CRL refresh, certificate rollover and account binding. Document consent/retention and applicable medical-document requirements.
- Test the signed-document workflow and backup recovery on the actual packaged platforms. Do not use real patient records for commissioning. Mobile signing UI is not yet implemented.

## Preferred local-first providers

The commercial channel is optional. On the local server's desktop, Pluma now offers:

- **Windows certificate store:** enumerates eligible RSA certificates in the current operating-system user's personal store, including A1/A3 and VIDaaS Connect when the installed driver exposes a usable RSA private-key provider. Only SHA-256 signed-attribute digests reach the OS adapter. The key and authorization remain with the provider; Pluma does not collect PINs or export private keys. The result is an embedded PAdES AD-RB PDF candidate.
- **Assinador SERPRO:** connects to the documented local WSS endpoint `wss://127.0.0.1:65156/signer/` using normal browser certificate validation. It sends only the SHA-256/SHA-512 document digest. This path preserves the reviewed PDF plus a detached CAdES AD-RB .p7s, **not** an embedded PDF signature. Deliver both files together; do not use the PDF alone as a signed document. The server verifies the actual detached CMS, signed document digest, signing certificate commitment, approved policy identifier/internal hash, CPF, chain and fresh CRLs before archival. Versions 2.2/2.3 are accepted only before their current expiration in March 2029. A fresh random PDF metadata commitment prevents signature reuse across attempts.
- **VIDaaS cloud API:** remains an optional commissioned integration for remote access.

Physicians obtain their personal certificate directly (free through CFM if eligible), install the provider middleware and set their CRM in the Pluma profile. On first local signing, they enter their CPF. A verified signature from a certificate containing that CPF binds it and the current CRM to the encrypted local account; later signatures reuse that binding. The same CPF cannot bind to multiple accounts in one vault. The CRM is self-declared, not independently verified against the CFM registry; this is certificate possession/identity verification, not a professional-registration verification service. Changing the bound CPF or CRM is refused; an audited administrative re-enrollment workflow is still needed. Local signing does not require any per-physician JSON file, API channel, central Pluma server or subscription.

The local providers bundle the six ITI-published trust anchors. Issuer certificates and fresh CRLs are retrieved from a fixed allowlist of public CA repository hosts, with bounded responses, timeouts, no redirects and full independent chain/revocation validation. Unknown repositories, expired/missing revocation evidence and unsupported certificate/key formats fail closed. Repository coverage, real certificate interoperability, SERPRO desktop TLS authorization and Windows driver behavior must be tested with actual credentials on supported operating systems. Local-provider access is restricted to loopback clients, not LAN/mobile clients.

Setup links: [CFM](https://certificadodigital.cfm.org.br/), [VIDaaS Connect](https://validcertificadora.com.br/pages/certificado-em-nuvem), [SERPRO installers](https://artefatos-assinador.serpro.gov.br/), [SERPRO protocol](https://www.assinadorserpro.estaleiro.serpro.gov.br/minimalista/tutorial/index.html), [ITI AD-RB policies](https://www.gov.br/iti/pt-br/assuntos/repositorio/assinatura-digital-com-referencia-basica-ad-rb). Synthetic tests do not establish independent ITI validation or legal compliance. Every prepared PDF still requires manual review; rich-layout rendering, native macOS signing, embedded SERPRO PAdES, trusted time renewal, and live packaged-platform commissioning remain pending.
