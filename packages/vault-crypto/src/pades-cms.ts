import { createHash, X509Certificate, verify } from "node:crypto";
import * as asn1 from "asn1js";
import {
  AlgorithmIdentifier,
  Attribute,
  Certificate,
  CertificateChainValidationEngine,
  CertificatePolicies,
  CertificateRevocationList,
  ContentInfo,
  EncapsulatedContentInfo,
  IssuerAndSerialNumber,
  SignedAndUnsignedAttributes,
  SignedData,
  SignerInfo,
} from "pkijs";

const oid = {
  sha256: "2.16.840.1.101.3.4.2.1",
  rsa: "1.2.840.113549.1.1.1",
  data: "1.2.840.113549.1.7.1",
  contentType: "1.2.840.113549.1.9.3",
  digest: "1.2.840.113549.1.9.4",
  ess: "1.2.840.113549.1.9.16.2.47",
  policy: "1.2.840.113549.1.9.16.2.15",
  uri: "1.2.840.113549.1.9.16.5.1",
  cpf: "2.16.76.1.3.1",
};
// Official policy PA_PAdES_AD_RB_v1_3.der, 23 July 2025 through 22 October 2037.
// Internal policy hash, NOT the hash of the published file (DOC-ICP-15.03 note 2).
export const padesPolicy = {
  oid: "2.16.76.1.7.1.11.1.3",
  internalSha256: "23e4be4b9b362172e4ebb0e72b86a133ece5aad843d8651c6e38a0ba3f08fc60",
  fileSha256: "23da544aef71f7a75dc85fa6e17a83875741e4baef41ec178258a5c86ace54dd",
  uri: "https://politicas.icpbrasil.gov.br/PA_PAdES_AD_RB_v1_3.der",
  validFrom: Date.parse("2025-07-23T00:00:00Z"),
  validUntil: Date.parse("2037-10-22T00:00:00Z"),
} as const;
const ab = (bytes: Uint8Array) => Uint8Array.from(bytes).buffer;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();
const octets = (bytes: Uint8Array) => new asn1.OctetString({ valueHex: ab(bytes) });
const objectId = (value: string) => new asn1.ObjectIdentifier({ value });
const sequence = (value: asn1.AsnType[]) => new asn1.Sequence({ value });
function invalid(): never {
  throw new Error("ICP-Brasil certificate, policy or revocation validation failed");
}
function decode(bytes: Uint8Array, maximum = 1024 * 1024) {
  if (!bytes.length || bytes.length > maximum) return invalid();
  const parsed = asn1.fromBER(ab(bytes));
  if (parsed.offset !== bytes.length) return invalid();
  return parsed.result;
}
function children(value: unknown): asn1.AsnType[] {
  if (!(value instanceof asn1.Sequence) && !(value instanceof asn1.Constructed)) return invalid();
  return value.valueBlock.value;
}
function oidText(value: unknown): string {
  if (!(value instanceof asn1.ObjectIdentifier)) return invalid();
  return value.valueBlock.toString();
}

function identityCpf(leaf: Certificate): string {
  const san = leaf.extensions?.filter((ext) => ext.extnID === "2.5.29.17") ?? [];
  if (san.length !== 1) invalid();
  const matches = children(decode(new Uint8Array(san[0]!.extnValue.getValue())))
    .filter((item) => item.idBlock.tagClass === 3 && item.idBlock.tagNumber === 0)
    .map(children)
    .filter((item) => item[0] instanceof asn1.ObjectIdentifier && oidText(item[0]) === oid.cpf);
  if (matches.length !== 1) invalid();
  const value = children(matches[0]![1])[0];
  const text =
    value instanceof asn1.OctetString
      ? Buffer.from(value.getValue()).toString("ascii")
      : value instanceof asn1.Utf8String ||
          value instanceof asn1.PrintableString ||
          value instanceof asn1.IA5String
        ? value.getValue()
        : "";
  // The legacy individual-certificate OtherName starts with ddmmaaaa then CPF.
  // Also accept a CPF-only value when the authority uses the modern minimized form.
  const cpf = /^\d{11}$/u.test(text)
    ? text
    : /^\d{19,}[\s\d]*$/u.test(text)
      ? text.slice(8, 19)
      : "";
  if (!cpf) return invalid();
  const policies = leaf.extensions?.find((ext) => ext.extnID === "2.5.29.32");
  if (!policies) invalid();
  const values = new CertificatePolicies({
    schema: decode(new Uint8Array(policies.extnValue.getValue())),
  });
  if (
    !values.certificatePolicies.some((item) =>
      /^2\.16\.76\.1\.2\.(?:1|3)(?:\.[0-9]+)+$/u.test(item.policyIdentifier),
    )
  )
    invalid();
  const keyUsage = leaf.extensions?.find((ext) => ext.extnID === "2.5.29.15");
  const bits = keyUsage && decode(new Uint8Array(keyUsage.extnValue.getValue()));
  if (!(bits instanceof asn1.BitString) || !(bits.valueBlock.valueHexView[0]! & 0xc0)) invalid();
  return cpf;
}
export function icpCertificateCpf(der: Uint8Array) {
  return identityCpf(new Certificate({ schema: decode(der, 32768) }));
}

export interface PadesTrust {
  roots: readonly Uint8Array[];
  intermediates: readonly Uint8Array[];
  crls: readonly Uint8Array[];
}
async function trustedChain(der: Uint8Array, cpf: string, trust: PadesTrust, at: Date) {
  if (
    !trust.roots.length ||
    trust.roots.length > 16 ||
    trust.intermediates.length > 32 ||
    !trust.crls.length ||
    trust.crls.length > 32 ||
    !Number.isFinite(at.getTime()) ||
    at.getTime() < padesPolicy.validFrom ||
    at.getTime() >= padesPolicy.validUntil
  )
    return invalid();
  const leaf = new Certificate({ schema: decode(der, 32768) });
  const x509 = new X509Certificate(Buffer.from(der));
  if (
    x509.ca ||
    x509.publicKey.asymmetricKeyType !== "rsa" ||
    (x509.publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  )
    return invalid();
  if (identityCpf(leaf) !== cpf) return invalid();
  const roots = trust.roots.map((value) => new Certificate({ schema: decode(value, 32768) }));
  const intermediates = trust.intermediates.map(
    (value) => new Certificate({ schema: decode(value, 32768) }),
  );
  const crls = trust.crls.map(
    (value) => new CertificateRevocationList({ schema: decode(value, 16 * 1024 * 1024) }),
  );
  const fresh = crls.filter(
    (crl) =>
      crl.thisUpdate.value.getTime() <= at.getTime() &&
      (crl.nextUpdate?.value.getTime() ?? 0) > at.getTime() &&
      !crl.crlExtensions?.extensions.some((extension) =>
        ["2.5.29.27", "2.5.29.28"].includes(extension.extnID),
      ),
  );
  const engine = new CertificateChainValidationEngine({
    trustedCerts: roots,
    certs: [...intermediates, leaf],
    crls: fresh,
    checkDate: at,
  });
  const result = await engine.verify({ passedWhenNotRevValues: false });
  const path = result.certificatePath;
  if (
    !result.result ||
    !path ||
    path.length < 2 ||
    !Buffer.from(path[0]!.toSchema().toBER()).equals(Buffer.from(der)) ||
    !roots.some((root) =>
      Buffer.from(root.toSchema().toBER()).equals(
        Buffer.from(path[path.length - 1]!.toSchema().toBER()),
      ),
    )
  )
    return invalid();
  // Explicitly require a fresh, signed, complete CRL for every non-root certificate.
  const used = new Set<CertificateRevocationList>();
  const validated = await Promise.all(
    path.slice(0, -1).map(async (certificate, i) => {
      const issuer = path[i + 1]!;
      const matching = fresh.filter((crl) => crl.issuer.isEqual(issuer.subject));
      const valid = await Promise.all(
        matching.map(async (crl) =>
          (await crl.verify({ issuerCertificate: issuer })) ? crl : null,
        ),
      );
      const verified = valid.filter((crl): crl is CertificateRevocationList => crl !== null);
      if (!verified.length || verified.some((crl) => crl.isCertificateRevoked(certificate)))
        return invalid();
      return verified;
    }),
  );
  for (const crl of validated.flat()) used.add(crl);
  return { leaf, x509, path, used };
}

function signedAttributes(content: Uint8Array, certificate: Uint8Array) {
  const policy = sequence([
    objectId(padesPolicy.oid),
    sequence([
      new AlgorithmIdentifier({ algorithmId: oid.sha256 }).toSchema(),
      octets(Buffer.from(padesPolicy.internalSha256, "hex")),
    ]),
    sequence([sequence([objectId(oid.uri), new asn1.IA5String({ value: padesPolicy.uri })])]),
  ]);
  const attributes = [
    new Attribute({ type: oid.contentType, values: [objectId(oid.data)] }),
    new Attribute({ type: oid.digest, values: [octets(hash(content))] }),
    new Attribute({
      type: oid.ess,
      values: [sequence([sequence([sequence([octets(hash(certificate))])])])],
    }),
    new Attribute({ type: oid.policy, values: [policy] }),
  ].toSorted((a, b) =>
    Buffer.compare(Buffer.from(a.toSchema().toBER()), Buffer.from(b.toSchema().toBER())),
  );
  const encoded = Buffer.from(
    new asn1.Set({ value: attributes.map((attr) => attr.toSchema()) }).toBER(),
  );
  return { attributes, encoded };
}

/** Build the actual PAdES AD-RB CMS locally using the provider's raw RSA signature over DER
 * signed attributes. Only the digest of these attributes is sent to the provider. */
export async function createPadesCms(
  content: Uint8Array,
  certificate: Uint8Array,
  cpf: string,
  trust: PadesTrust,
  rawSign: (attributes: Uint8Array) => Promise<Uint8Array>,
  at?: Date,
) {
  const initial = await trustedChain(certificate, cpf, trust, at ?? new Date());
  const { attributes, encoded } = signedAttributes(content, certificate);
  const raw = await rawSign(encoded);
  if (!verify("sha256", encoded, initial.x509.publicKey, raw)) return invalid();
  const verifiedAt = at ?? new Date();
  const chain = await trustedChain(certificate, cpf, trust, verifiedAt);
  const signer = new SignerInfo({
    version: 1,
    sid: new IssuerAndSerialNumber({
      issuer: chain.leaf.issuer,
      serialNumber: chain.leaf.serialNumber,
    }).toSchema(),
    digestAlgorithm: new AlgorithmIdentifier({ algorithmId: oid.sha256 }),
    signatureAlgorithm: new AlgorithmIdentifier({
      algorithmId: oid.rsa,
      algorithmParams: new asn1.Null(),
    }),
    signedAttrs: new SignedAndUnsignedAttributes({
      type: 0,
      attributes,
      encodedValue: ab(encoded),
    }),
    signature: octets(raw),
  });
  const signed = new SignedData({
    version: 1,
    digestAlgorithms: [new AlgorithmIdentifier({ algorithmId: oid.sha256 })],
    encapContentInfo: new EncapsulatedContentInfo({ eContentType: oid.data }),
    certificates: chain.path.slice(0, -1),
    signerInfos: [signer],
  });
  const cms = Buffer.from(
    new ContentInfo({ contentType: ContentInfo.SIGNED_DATA, content: signed.toSchema(true) })
      .toSchema()
      .toBER(),
  );
  // Verify the serialized object, not just the pre-serialization signature.
  const decoded = new SignedData({ schema: new ContentInfo({ schema: decode(cms) }).content });
  if (!(await decoded.verify({ signer: 0, data: ab(content), checkChain: false })))
    return invalid();
  return {
    cms,
    certificateSha256: hash(certificate).toString("hex"),
    contentSha256: hash(content).toString("hex"),
    policyOid: padesPolicy.oid,
    verifiedAt: verifiedAt.toISOString(),
    evidence: {
      chain: chain.path.map((cert) => Buffer.from(cert.toSchema().toBER()).toString("base64")),
      crls: [...chain.used].map((crl) => Buffer.from(crl.toSchema().toBER()).toString("base64")),
    },
  };
}

const cadesPolicies = new Map([
  ["2.16.76.1.7.1.1.2.2", "0f6fa2c6281981716c95c79899039844523b1c61c2c962289cdac7811feee29e"],
  ["2.16.76.1.7.1.1.2.3", "b16e88bbf77322a67995b79078778ed3d0ea7c88587b6f6d518b715e8f76a3d5"],
]);
export async function verifySerproDetached(
  content: Uint8Array,
  cms: Uint8Array,
  cpf: string,
  resolveTrust: (leaf: Uint8Array, certificates: readonly Uint8Array[]) => Promise<PadesTrust>,
  at = new Date(),
) {
  return verifyDetachedClinicalCms(content, cms, cpf, resolveTrust, at, "cades");
}

export async function verifyExternalClinicalPades(
  content: Uint8Array,
  cms: Uint8Array,
  cpf: string,
  resolveTrust: (leaf: Uint8Array, certificates: readonly Uint8Array[]) => Promise<PadesTrust>,
  at = new Date(),
) {
  return verifyDetachedClinicalCms(content, cms, cpf, resolveTrust, at, "pades");
}

async function verifyDetachedClinicalCms(
  content: Uint8Array,
  cms: Uint8Array,
  cpf: string,
  resolveTrust: (leaf: Uint8Array, certificates: readonly Uint8Array[]) => Promise<PadesTrust>,
  at: Date,
  format: "cades" | "pades",
) {
  const now = at.getTime();
  if (
    !Number.isFinite(now) ||
    (format === "cades"
      ? now >= Date.parse("2029-03-02T00:00:00Z")
      : now < padesPolicy.validFrom || now >= padesPolicy.validUntil)
  )
    return invalid();
  const info = new ContentInfo({ schema: decode(cms) });
  if (info.contentType !== ContentInfo.SIGNED_DATA) return invalid();
  const data = new SignedData({ schema: info.content }),
    signer = data.signerInfos[0];
  if (
    data.signerInfos.length !== 1 ||
    !signer ||
    data.encapContentInfo.eContent !== undefined ||
    data.encapContentInfo.eContentType !== oid.data
  )
    return invalid();
  const attrs = signer.signedAttrs?.attributes ?? [];
  const attribute = (type: string) => {
    const matches = attrs.filter((item) => item.type === type);
    if (matches.length !== 1 || matches[0]!.values.length !== 1) return invalid();
    return matches[0]!.values[0];
  };
  const alg = signer.digestAlgorithm.algorithmId;
  const algorithm =
    alg === oid.sha256 ? "sha256" : alg === "2.16.840.1.101.3.4.2.3" ? "sha512" : null;
  const digest = attribute(oid.digest);
  if (
    !algorithm ||
    !(digest instanceof asn1.OctetString) ||
    !Buffer.from(digest.getValue()).equals(createHash(algorithm).update(content).digest()) ||
    oidText(attribute(oid.contentType)) !== oid.data
  )
    return invalid();
  const policy = children(attribute(oid.policy)),
    policyOid = oidText(policy[0]);
  if (
    format === "pades"
      ? policyOid !== padesPolicy.oid || algorithm !== "sha256"
      : policyOid !== "2.16.76.1.7.1.1.2.2" && policyOid !== "2.16.76.1.7.1.1.2.3"
  )
    return invalid();
  const expected = format === "pades" ? padesPolicy.internalSha256 : cadesPolicies.get(policyOid);
  const policyHash = children(policy[1]),
    policyAlgorithm = children(policyHash[0]),
    digestValue = policyHash[1];
  if (
    !expected ||
    oidText(policyAlgorithm[0]) !== oid.sha256 ||
    !(digestValue instanceof asn1.OctetString) ||
    Buffer.from(digestValue.getValue()).toString("hex") !== expected
  )
    return invalid();
  const verified = await data.verify({
    signer: 0,
    data: ab(content),
    checkChain: false,
    extendedMode: true,
  });
  if (!verified.signatureVerified || !verified.signerCertificate) return invalid();
  const cert = Buffer.from(verified.signerCertificate.toSchema().toBER());
  const ess = children(children(children(attribute(oid.ess))[0])[0]);
  const explicit = ess[0] instanceof asn1.Sequence;
  if (explicit && oidText(children(ess[0])[0]) !== oid.sha256) return invalid();
  const certDigest = ess[explicit ? 1 : 0];
  if (
    !(certDigest instanceof asn1.OctetString) ||
    !Buffer.from(certDigest.getValue()).equals(hash(cert))
  )
    return invalid();
  const candidates = (data.certificates ?? [])
    .filter((item) => item instanceof Certificate)
    .map((item) => Buffer.from(item.toSchema().toBER()));
  const trust = await resolveTrust(cert, candidates);
  const chain = await trustedChain(cert, cpf, trust, at);
  return {
    certificateSha256: hash(cert).toString("hex"),
    contentSha256: hash(content).toString("hex"),
    policyOid:
      policyOid === padesPolicy.oid
        ? padesPolicy.oid
        : policyOid === "2.16.76.1.7.1.1.2.2"
          ? ("2.16.76.1.7.1.1.2.2" as const)
          : ("2.16.76.1.7.1.1.2.3" as const),
    verifiedAt: at.toISOString(),
    evidence: {
      chain: chain.path.map((item) => Buffer.from(item.toSchema().toBER()).toString("base64")),
      crls: [...chain.used].map((item) => Buffer.from(item.toSchema().toBER()).toString("base64")),
    },
  };
}
