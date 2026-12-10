import { X509Certificate } from "node:crypto";
import * as asn1 from "asn1js";
import { Certificate, ContentInfo, SignedData, InfoAccess, CRLDistributionPoints } from "pkijs";
import type { PadesTrust } from "./pades-cms";
import rootCertificates from "./icp-roots.json";

// ITI official root repository: https://www.gov.br/iti/pt-br/assuntos/repositorio/certificados-das-acs-da-icp-brasil
// v2 is expired; v10 and v11 are SSL/code-signing roots, not added as clinical signing anchors.
const officialRoots = rootCertificates.map((value) => Buffer.from(value, "base64"));
// Only public authority repositories, never arbitrary certificate-supplied URLs.
// HTTP is allowed for signed PKI objects; cryptographic validation remains mandatory.
const hosts = new Set([
  "acraiz.icpbrasil.gov.br",
  "repositorio.iti.gov.br",
  "repositorio.icpbrasil.gov.br",
  "repositorio.validcertificadora.com.br",
  "repositorio.valid.com",
  "icp.validcertificadora.com.br",
  "certificados.validcertificadora.com.br",
  "repositorio.serpro.gov.br",
  "certificados2.serpro.gov.br",
  "certificados.serpro.gov.br",
  "repositorio.certisign.com.br",
  "crl.certisign.com.br",
  "repositorio.soluti.com.br",
  "repositorio.safeweb.com.br",
  "repositorio.acsoluti.com.br",
]);
function invalid(): never {
  throw new Error("Não foi possível obter a cadeia ou LCR oficial ICP-Brasil.");
}
function asn(bytes: Uint8Array) {
  const parsed = asn1.fromBER(Uint8Array.from(bytes).buffer);
  if (parsed.offset !== bytes.length) return invalid();
  return parsed.result;
}
function extension(cert: X509Certificate, oid: string) {
  return new Certificate({ schema: asn(cert.raw) }).extensions?.find((item) => item.extnID === oid);
}
function urls(cert: X509Certificate, kind: "issuer" | "crl"): string[] {
  const ext = extension(cert, kind === "issuer" ? "1.3.6.1.5.5.7.1.1" : "2.5.29.31");
  if (!ext) return [];
  const schema = asn(new Uint8Array(ext.extnValue.getValue()));
  const values =
    kind === "issuer"
      ? new InfoAccess({ schema }).accessDescriptions
          .filter((item) => item.accessMethod === "1.3.6.1.5.5.7.48.2")
          .map((item) => item.accessLocation)
      : new CRLDistributionPoints({ schema }).distributionPoints
          .filter((item) => !item.reasons && !item.cRLIssuer)
          .flatMap((item) => (Array.isArray(item.distributionPoint) ? item.distributionPoint : []));
  return [
    ...new Set(
      values.flatMap((item) =>
        item.type === 6 && typeof item.value === "string" ? [item.value] : [],
      ),
    ),
  ].slice(0, 4);
}
function officialUrl(value: string) {
  const u = new URL(value);
  if (
    !hosts.has(u.hostname) ||
    !["http:", "https:"].includes(u.protocol) ||
    u.port ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !/^\/[A-Za-z0-9_./%-]+$/u.test(u.pathname)
  )
    return invalid();
  return u;
}
async function retrieve(value: string, max: number, fetcher: typeof fetch) {
  const url = officialUrl(value);
  const response = await fetcher(url, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    cache: "no-store",
  });
  if (!response.ok || !response.body) return invalid();
  const reader = response.body.getReader(),
    parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- bounded response streaming
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > max) return invalid();
      parts.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(parts);
}
function certificates(bytes: Buffer) {
  try {
    return [new X509Certificate(bytes)];
  } catch {
    const info = new ContentInfo({ schema: asn(bytes) });
    if (info.contentType !== ContentInfo.SIGNED_DATA) return invalid();
    const data = new SignedData({ schema: info.content });
    return (data.certificates ?? [])
      .filter((item) => item instanceof Certificate)
      .map((item) => new X509Certificate(Buffer.from(item.toSchema().toBER())));
  }
}
export async function discoverIcpTrust(
  leafBytes: Uint8Array,
  supplied: readonly Uint8Array[] = [],
  fetcher: typeof fetch = fetch,
): Promise<PadesTrust> {
  if (supplied.length > 32) return invalid();
  const roots = officialRoots.map((value) => new X509Certificate(value));
  const candidates = [
    ...roots,
    ...supplied.map((value) => new X509Certificate(Buffer.from(value))),
  ];
  const leaf = new X509Certificate(Buffer.from(leafBytes)),
    path = [leaf];
  // The candidates are never trusted solely because they were supplied or downloaded.
  // Only a signature-verified path terminating at a pinned root is accepted.
  for (let depth = 0; depth < 7; depth++) {
    const current = path[path.length - 1]!;
    if (roots.some((root) => root.raw.equals(current.raw))) break;
    const match = (candidate: X509Certificate) =>
      !path.some((item) => item.raw.equals(candidate.raw)) &&
      current.checkIssued(candidate) &&
      current.verify(candidate.publicKey);
    let issuer = candidates.find(match);
    if (!issuer) {
      // eslint-disable-next-line no-await-in-loop -- issuer discovery is sequential
      const fetched = await Promise.allSettled(
        urls(current, "issuer").map(async (url) =>
          certificates(await retrieve(url, 1024 * 1024, fetcher)),
        ),
      );
      issuer = fetched
        .flatMap((item) => (item.status === "fulfilled" ? item.value : []))
        .find(match);
    }
    if (!issuer) return invalid();
    path.push(issuer);
  }
  const anchor = path[path.length - 1]!;
  if (path.length < 2 || !roots.some((root) => root.raw.equals(anchor.raw))) return invalid();
  const lists = await Promise.all(
    path.slice(0, -1).map(async (cert) => {
      const results = await Promise.allSettled(
        urls(cert, "crl").map((url) => retrieve(url, 16 * 1024 * 1024, fetcher)),
      );
      const values = results.flatMap((item) => (item.status === "fulfilled" ? [item.value] : []));
      if (!values.length) return invalid();
      return values;
    }),
  );
  return {
    roots: [anchor.raw],
    intermediates: path.slice(1, -1).map((cert) => cert.raw),
    crls: lists.flat(),
  };
}
