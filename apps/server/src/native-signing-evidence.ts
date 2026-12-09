import { maxPatientDocumentBytes } from "@medsuite/contracts/patient-document";

type Evidence = { chain: readonly string[]; crls: readonly string[] };
type Archive = (fileName: string, title: string, bytes: Buffer) => string;

/** Preserve the original JSON without constructing an unbounded combined string. */
export function archiveSigningEvidence(
  metadata: Record<string, unknown>,
  evidence: Evidence,
  archive: Archive,
) {
  const title = "Evidência de validação de assinatura ICP-Brasil";
  const prefix = JSON.stringify({ ...metadata, chain: evidence.chain }).slice(0, -1) + ',"crls":[';
  const length =
    Buffer.byteLength(prefix) +
    2 +
    evidence.crls.reduce((sum, crl, i) => sum + crl.length + 2 + (i ? 1 : 0), 0);
  if (length <= maxPatientDocumentBytes) {
    const bytes = Buffer.from(JSON.stringify({ ...metadata, ...evidence }));
    try {
      return { documentId: archive("evidencia-assinatura.txt", title, bytes), partIds: [] };
    } finally {
      bytes.fill(0);
    }
  }
  // Large revocation lists remain lossless and each attachment stays within the existing limit.
  const partIds: string[] = [];
  const limit = 8 * 1024 * 1024;
  const buffer = Buffer.alloc(limit);
  let offset = 0;
  const flush = () => {
    const part = partIds.length + 1;
    partIds.push(
      archive(
        "evidencia-assinatura-parte-" + part + ".txt",
        title + " · parte " + part,
        buffer.subarray(0, offset),
      ),
    );
    offset = 0;
  };
  const append = (text: string) => {
    const bytes = Buffer.from(text);
    try {
      for (let start = 0; start < bytes.length;) {
        const copied = bytes.copy(buffer, offset, start, start + limit - offset);
        offset += copied;
        start += copied;
        if (offset === limit) flush();
      }
    } finally {
      bytes.fill(0);
    }
  };
  try {
    append(prefix);
    for (const [i, crl] of evidence.crls.entries()) {
      append((i ? "," : "") + JSON.stringify(crl));
    }
    append("]}");
    if (offset) flush();
    const manifest = Buffer.from(
      JSON.stringify({ version: 2, format: "utf8-json-parts", parts: partIds }),
    );
    try {
      return { documentId: archive("evidencia-assinatura.txt", title, manifest), partIds };
    } finally {
      manifest.fill(0);
    }
  } finally {
    buffer.fill(0);
  }
}
