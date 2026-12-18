# Prescription providers

The host uses `ExternalPrescriptionProviderPort` for prescription draft metadata. The
`local-symbolic` implementation supplies the signature text during manual issuance,
prescription revision and proposal approval. The document and its history stay in the
encrypted vault. The signature metadata is symbolic and the provider reports that it has
no digital signature capability.

The external registry accepts provider implementations at host construction and starts
empty. The repository includes an opt-in HTTPS adapter (`makeHttpExternalPrescriptionProvider`
and `readExternalPrescriptionProvidersConfig`, loaded from `PLUMA_EXTERNAL_RX_PROVIDERS_CONFIG`),
authenticated routes (`GET /api/prescriptions/external-providers` and
`POST /api/prescriptions/:id/external/:providerId/{draft,status,fetch-signed}`), and
matching opt-in Web/Desktop and Android controls that stay hidden when no provider is
configured. A registered provider exposes its identifier, display name, cloud transmission
requirement and digital signature support. Its operations create a draft, look up status
and retrieve a signed artifact (HTTPS only, `redirect: "error"`, `Idempotency-Key`, and a
streamed 12 MiB ceiling). On `fetch-signed`, the server independently verifies the returned
PAdES AD-RB signature, trust chain, CRLs, CRM/CPF binding, and current patient/revision
before archiving the PDF and evidence in the vault under `provider: "externalProvider"`,
reusing the existing post-signing delivery actions. The application still ships with zero
bundled external providers or credentials; production use requires operator commissioning
and independent validation with a real ICP-Brasil certificate.

The registry checks explicit consent for each operation, the current clinician role, the
patient and the exact saved prescription revision. It commits a signed
`ExternalPrescriptionTransmissionAuthorized.v1` event before calling the adapter.
The event records the actor, provider, patient, prescription, revision and operation.
If consent, authorization, linkage or the audit commit fails, adapter execution never starts.
A provider can use the prescription ID and revision as stable references for its own
idempotency. An authorization event records the decision to transmit. Provider status and
artifact retrieval report their own outcomes.

Catalog governance is independent of providers. Curated reference protocols preserve the
document and page citations and link item-level audit findings. Material whose source
format, dose or presentation is ambiguous stays quarantined. Reference protocols have zero human
approvals, so they remain available for consultation and manual draft pre-fill only. Existing local regimens
continue through the deterministic Rx engine and explicit clinician review. The reader and
the AI router receive different views of the same catalog according to issuance eligibility.

The clinician reviews pregnancy, lactation, unstable creatinine and kidney replacement
therapy for the encounter. An unanswered assessment stays unknown. Changing the encounter
date clears the prior assessment. A new assessment submitted in that same edit must
identify the new date. Native renal estimates require explicitly reviewed exclusions. Current structured lab results may supply the
required measurement directly. A newer creatinine supersedes an older filtration result.
Overlapping collection intervals with uncertain order require review.

The renal rule identifies the measurement and unit required by its source. CIPRO and
cephalexin use creatinine clearance in mL/min. Amoxicillin, including the clavulanate
formulation, uses absolute GFR in mL/min. The EAU nitrofurantoin rule uses indexed eGFR.
The hub uses native Lean for CKD-EPI, Cockcroft–Gault with actual weight, and deindexing
a supplied eGFR. A rounded clearance or absolute GFR on a decision boundary requires a
reviewed measurement. Existing local specialist-review blocks below 15 mL/min for
ciprofloxacin and below 30 mL/min for apixaban remain conservative protocol decisions.
The shared checker blocks systemic ciprofloxacin with tizanidine and matches recorded
ingredient allergies against known brand aliases during manual and protocol prescribing.
[CIPRO §§2.3, 4.2](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=888dc7f9-ad9c-4c00-8d50-8ddfd9bd27c0),
[cephalexin §2.3](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=e8b3ece4-cf73-416c-8767-68f425df35f8),
[amoxicillin §2.5](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=05e88717-2ce3-4b1a-88af-c3f61a2d8cd5),
[Augmentin §2.3](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=174cc098-fe49-4f1a-87e2-601c7573f0db),
[EAU urological infections guideline](https://uroweb.org/guidelines/urological-infections/chapter/the-guideline),
[Eliquis professional label §8](https://www.pfizer.com.br/files/Eliquis_Profissional_de_Saude_33.pdf),
[Novalgina composition and contraindications](https://www.novalgina.com.br/produtos/adulto/1g-comprimido/bula).

The pediatric tool is a server-side arithmetic check of clinician-entered parameters and
source limits. It uses the linked chart's weight when available. A value above a maximum
blocks the calculation. Drops require a product-specific conversion supplied by the
clinician. The tool carries no preconfigured doses and has no action that issues or modifies
a prescription.

Curated specialty reference catalogs live in `packages/rx-protocols/src/catalog/reference-*.json`
and are validated against the `RxCatalogOutput` schema in `packages/rx-protocols/src/catalog/reference.ts`.
Raw source documents and external exports remain outside the repository.
