import { createHash, X509Certificate } from "node:crypto";
import * as asn1 from "asn1js";
import { Certificate, ContentInfo, SignedData } from "pkijs";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();

function decode(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > 1024 * 1024) throw new Error("Invalid CMS data");
  const result = asn1.fromBER(Uint8Array.from(bytes).buffer);
  if (result.offset !== bytes.length) throw new Error("Invalid CMS data");
  return result.result;
}

function invalid(): never {
  throw new Error("Untrusted VIDaaS signature");
}

/** Verify detached CMS bytes, not a provider's claim of successful signing. */
export async function verifyVidaasCms(
  content: Uint8Array,
  cms: Uint8Array,
  expectedCertificate: Uint8Array,
  trustedRoots: readonly Uint8Array[],
  options: { at?: Date; requireRevocationEvidence?: boolean } = {},
) {
  if (!trustedRoots.length || trustedRoots.length > 16) return invalid();
  const info = new ContentInfo({ schema: decode(cms) });
  if (info.contentType !== ContentInfo.SIGNED_DATA) return invalid();
  const data = new SignedData({ schema: info.content });
  const signer = data.signerInfos[0];
  const attrs = signer?.signedAttrs?.attributes ?? [];
  const digests = attrs.filter((attr) => attr.type === "1.2.840.113549.1.9.4");
  const digest = digests[0]?.values[0];
  if (
    data.signerInfos.length !== 1 ||
    data.encapContentInfo.eContentType !== "1.2.840.113549.1.7.1" ||
    data.encapContentInfo.eContent !== undefined ||
    signer?.digestAlgorithm.algorithmId !== "2.16.840.1.101.3.4.2.1" ||
    digests.length !== 1 ||
    digests[0]?.values.length !== 1 ||
    !(digest instanceof asn1.OctetString) ||
    !Buffer.from(digest.getValue()).equals(sha256(content))
  )
    return invalid();
  const requireRevocation = options.requireRevocationEvidence !== false;
  if (requireRevocation && !data.crls?.length && !data.ocsps?.length) return invalid();
  const at = options.at ?? new Date();
  if (!Number.isFinite(at.getTime())) return invalid();
  const result = await data.verify({
    signer: 0,
    data: Uint8Array.from(content).buffer,
    trustedCerts: trustedRoots.map((root) => new Certificate({ schema: decode(root) })),
    checkChain: true,
    checkDate: at,
    extendedMode: true,
    passedWhenNotRevValues: !requireRevocation,
  });
  if (!result.signatureVerified || !result.signerCertificateVerified || !result.signerCertificate)
    return invalid();
  const actual = new X509Certificate(Buffer.from(result.signerCertificate.toSchema().toBER()));
  if (actual.ca || !actual.raw.equals(new X509Certificate(Buffer.from(expectedCertificate)).raw))
    return invalid();
  const usage = result.signerCertificate.extensions?.find((ext) => ext.extnID === "2.5.29.15");
  const bits = usage && decode(new Uint8Array(usage.extnValue.getValue()));
  if (!(bits instanceof asn1.BitString) || !(bits.valueBlock.valueHexView[0]! & 0x80))
    return invalid();
  return {
    certificateSha256: sha256(actual.raw).toString("hex"),
    contentSha256: sha256(content).toString("hex"),
  };
}
