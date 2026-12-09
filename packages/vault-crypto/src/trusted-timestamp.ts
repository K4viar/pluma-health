import { createHash, randomBytes } from "node:crypto";
import * as asn1 from "asn1js";
import {
  AlgorithmIdentifier,
  Certificate,
  ContentInfo,
  ExtKeyUsage,
  MessageImprint,
  PKIStatus,
  SignedData,
  TimeStampReq,
  TimeStampResp,
  TSTInfo,
} from "pkijs";

const sha256Oid = "2.16.840.1.101.3.4.2.1";
const strongDigests = new Set([sha256Oid, "2.16.840.1.101.3.4.2.2", "2.16.840.1.101.3.4.2.3"]);
const sha1Oid = "1.3.14.3.2.26";
const timestampOid = "1.3.6.1.5.5.7.3.8";
const tstInfoOid = "1.2.840.113549.1.9.16.1.4";
const signingCertificateOid = "1.2.840.113549.1.9.16.2.12";
const signingCertificateV2Oid = "1.2.840.113549.1.9.16.2.47";
const maximumResponse = 128 * 1024;
const hash = (value: Uint8Array, algorithm = "sha256") =>
  createHash(algorithm).update(value).digest();
const arrayBuffer = (value: Uint8Array): ArrayBuffer => Uint8Array.from(value).buffer;

function invalid(): never {
  throw new Error("Invalid or untrusted RFC 3161 timestamp");
}

function decodeDer(value: Uint8Array, maximum: number) {
  if (!value.length || value.length > maximum) return invalid();
  const result = asn1.fromBER(arrayBuffer(value));
  if (result.offset !== value.length) return invalid();
  return result.result;
}

export function createTimestampRequest(commitment: Uint8Array, policy?: string): Buffer {
  if (!commitment.length || commitment.length > 65536 || (policy && !/^\d+(\.\d+)+$/u.test(policy)))
    return invalid();
  const nonce = randomBytes(16);
  nonce[0] = (nonce[0]! & 0x7f) | 0x40;
  const request = new TimeStampReq({
    version: 1,
    messageImprint: new MessageImprint({
      hashAlgorithm: new AlgorithmIdentifier({
        algorithmId: sha256Oid,
        algorithmParams: new asn1.Null(),
      }),
      hashedMessage: new asn1.OctetString({ valueHex: arrayBuffer(hash(commitment)) }),
    }),
    nonce: new asn1.Integer({ valueHex: arrayBuffer(nonce) }),
    certReq: true,
    ...(policy ? { reqPolicy: policy } : {}),
  });
  return Buffer.from(request.toSchema().toBER());
}

function checkImprint(imprint: MessageImprint, commitment: Uint8Array): void {
  if (
    imprint.hashAlgorithm.algorithmId !== sha256Oid ||
    !Buffer.from(imprint.hashedMessage.getValue()).equals(hash(commitment))
  )
    invalid();
}

function verifyEssBinding(token: SignedData, certificate: Certificate): void {
  const attributes = token.signerInfos[0]?.signedAttrs?.attributes ?? [];
  const signing = attributes.filter(
    (attribute) =>
      attribute.type === signingCertificateOid || attribute.type === signingCertificateV2Oid,
  );
  if (!signing.length || signing.length > 2) invalid();
  const der = Buffer.from(certificate.toSchema().toBER());
  for (const attribute of signing) {
    if (attribute.values.length !== 1) invalid();
    const sequence = attribute.values[0];
    if (!(sequence instanceof asn1.Sequence)) invalid();
    const certs = sequence.valueBlock.value[0];
    if (!(certs instanceof asn1.Sequence)) invalid();
    const first = certs.valueBlock.value[0];
    if (!(first instanceof asn1.Sequence)) invalid();
    const fields = first.valueBlock.value;
    let algorithm = attribute.type === signingCertificateOid ? "sha1" : "sha256";
    let expected = fields[0];
    if (attribute.type === signingCertificateV2Oid && expected instanceof asn1.Sequence) {
      const oid = new AlgorithmIdentifier({ schema: expected }).algorithmId;
      if (oid !== sha256Oid && oid !== sha1Oid) invalid();
      algorithm = oid === sha256Oid ? "sha256" : "sha1";
      expected = fields[1];
    }
    if (
      !(expected instanceof asn1.OctetString) ||
      !Buffer.from(expected.getValue()).equals(hash(der, algorithm))
    )
      invalid();
  }
}

export async function verifyTimestampResponse(
  commitment: Uint8Array,
  requestDer: Uint8Array,
  responseDer: Uint8Array,
  trustedCertificates: readonly Uint8Array[],
  options: { receivedAt?: Date; requireRevocationEvidence?: boolean } = {},
) {
  if (!trustedCertificates.length || trustedCertificates.length > 16) return invalid();
  const request = new TimeStampReq({ schema: decodeDer(requestDer, 4096) });
  if (request.version !== 1 || !request.nonce || !request.certReq) return invalid();
  checkImprint(request.messageImprint, commitment);
  const response = new TimeStampResp({ schema: decodeDer(responseDer, maximumResponse) });
  if (
    (response.status.status !== PKIStatus.granted &&
      response.status.status !== PKIStatus.grantedWithMods) ||
    response.timeStampToken?.contentType !== ContentInfo.SIGNED_DATA
  )
    return invalid();
  const token = new SignedData({ schema: response.timeStampToken.content });
  if (options.requireRevocationEvidence && !token.crls?.length && !token.ocsps?.length)
    return invalid();
  if (
    token.signerInfos.length !== 1 ||
    !strongDigests.has(token.signerInfos[0]!.digestAlgorithm.algorithmId) ||
    token.encapContentInfo.eContentType !== tstInfoOid ||
    !(token.encapContentInfo.eContent instanceof asn1.OctetString)
  )
    return invalid();
  const info = new TSTInfo({
    schema: decodeDer(new Uint8Array(token.encapContentInfo.eContent.getValue()), 8192),
  });
  if (
    info.version !== 1 ||
    !info.nonce?.isEqual(request.nonce) ||
    (request.reqPolicy && info.policy !== request.reqPolicy) ||
    !Number.isFinite(info.genTime.getTime()) ||
    (options.receivedAt && info.genTime.getTime() > options.receivedAt.getTime() + 300000)
  )
    return invalid();
  checkImprint(info.messageImprint, commitment);
  const trustedCerts = trustedCertificates.map(
    (value) => new Certificate({ schema: decodeDer(value, 32768) }),
  );
  const result = await token.verify({
    signer: 0,
    data: arrayBuffer(commitment),
    trustedCerts,
    checkChain: true,
    checkDate: info.genTime,
    extendedMode: true,
    passedWhenNotRevValues: !options.requireRevocationEvidence,
  });
  if (!result.signatureVerified || !result.signerCertificateVerified || !result.signerCertificate)
    return invalid();
  const certificate = result.signerCertificate;
  const usages =
    certificate.extensions?.filter((extension) => extension.extnID === "2.5.29.37") ?? [];
  if (usages.length !== 1 || !usages[0]?.critical) return invalid();
  const eku = new ExtKeyUsage({
    schema: decodeDer(new Uint8Array(usages[0].extnValue.getValue()), 4096),
  });
  if (eku.keyPurposes.length !== 1 || eku.keyPurposes[0] !== timestampOid) return invalid();
  verifyEssBinding(token, certificate);
  return {
    generatedAt: info.genTime.toISOString(),
    policy: info.policy,
    signerSha256: hash(Buffer.from(certificate.toSchema().toBER())).toString("hex"),
    // Chain and CMS signature verification is not a claim of current ICP-Brasil accreditation.
    revocationEvidenceRequired: options.requireRevocationEvidence === true,
  };
}

export async function requestTimestamp(
  endpoint: string,
  commitment: Uint8Array,
  trustedCertificates: readonly Uint8Array[],
  options: { policy?: string; signal?: AbortSignal; requireRevocationEvidence?: boolean } = {},
) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return invalid();
  const request = createTimestampRequest(commitment, options.policy);
  const timeout = AbortSignal.timeout(20000);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/timestamp-query",
      accept: "application/timestamp-reply",
    },
    body: new Uint8Array(request),
    redirect: "error",
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  });
  if (
    !response.ok ||
    !response.body ||
    !/^application\/timestamp-reply(?:;|$)/iu.test(response.headers.get("content-type") ?? "")
  )
    return invalid();
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- Read bounded response chunks in order.
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > maximumResponse) return invalid();
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const responseDer = Buffer.concat(chunks);
  const receipt = await verifyTimestampResponse(
    commitment,
    request,
    responseDer,
    trustedCertificates,
    {
      receivedAt: new Date(),
      requireRevocationEvidence: options.requireRevocationEvidence === true,
    },
  );
  return { request, response: responseDer, ...receipt };
}
