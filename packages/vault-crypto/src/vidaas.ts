import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { verifyVidaasCms } from "./vidaas-cms";
import { createPadesCms, type PadesTrust } from "./pades-cms";

const origin = "https://services.integraicp.com.br";
const limit = 1024 * 1024;
const sha256 = (value: Uint8Array) => createHash("sha256").update(value).digest();

function invalid(): never {
  throw new Error("VIDaaS authorization or signature could not be verified");
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return Object.fromEntries(Object.entries(value));
}
function string(value: unknown): string {
  if (typeof value !== "string" || !value.length || value.length > limit) return invalid();
  return value;
}
function identifier(value: unknown): string {
  const id = string(value);
  if (!/^[A-Za-z0-9_-]{1,200}$/u.test(id)) return invalid();
  return id;
}
function binary(value: unknown): Buffer {
  const encoded = string(value);
  const decoded = Buffer.from(encoded, "base64");
  if (decoded.toString("base64").replace(/=+$/u, "") !== encoded.replace(/=+$/u, ""))
    return invalid();
  return decoded;
}
function certificate(data: Record<string, unknown>, expectedCpf: string) {
  const identity = record(data.subjectIdentification);
  if (identity.identificationType !== "CPF" || identity.identificationKey !== expectedCpf)
    return invalid();
  const info = record(data.certificateInformation);
  const cert = new X509Certificate(string(info.encodedX509));
  if (
    sha256(cert.raw).toString("hex") !==
    string(info.fingerprint256).replace(/:/gu, "").toLowerCase()
  )
    return invalid();
  return cert;
}
function status(data: Record<string, unknown>) {
  return record(data.executionStatus).currentStatus;
}

/** Single-use, in-memory authorization bound to one immutable document and clinician identity. */
export class VidaasSigningAttempt {
  readonly #channel: string;
  readonly #cpf: string;
  readonly #callback: string;
  readonly #verifier = randomBytes(32).toString("base64url");
  readonly #content: Buffer;
  readonly #contentId = randomUUID();
  readonly #expires = Date.now() + 5 * 60_000;
  readonly #fetch: (url: URL, init: RequestInit) => Promise<Response>;
  #state: "new" | "pending" | "consumed" = "new";

  constructor(config: {
    channel: string;
    physicianCpf: string;
    callbackUri: string;
    content: Uint8Array;
    fetcher?: (url: URL, init: RequestInit) => Promise<Response>;
  }) {
    this.#channel = identifier(config.channel);
    if (!/^\d{11}$/u.test(config.physicianCpf)) invalid();
    this.#cpf = config.physicianCpf;
    const callback = new URL(config.callbackUri);
    if (callback.protocol !== "https:" || callback.username || callback.password || callback.hash)
      invalid();
    this.#callback = config.callbackUri;
    if (!config.content.length || config.content.length > 32 * 1024 * 1024) invalid();
    this.#content = Buffer.from(config.content);
    this.#fetch = config.fetcher ?? fetch;
  }

  async #request(path: string, query?: URLSearchParams, body?: unknown) {
    const url = new URL("/c/" + this.#channel + "/icp/v3/" + path, origin);
    if (query) url.search = query.toString();
    try {
      const response = await this.#fetch(url, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        cache: "no-store",
      });
      if (!response.ok || !response.body) return invalid();
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          // eslint-disable-next-line no-await-in-loop -- Read bounded response chunks.
          const next = await reader.read();
          if (next.done) break;
          size += next.value.length;
          if (size > limit) return invalid();
          chunks.push(next.value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      return record(record(JSON.parse(Buffer.concat(chunks).toString("utf8"))).data);
    } catch {
      return invalid();
    }
  }

  async begin(): Promise<string> {
    if (this.#state !== "new" || Date.now() >= this.#expires) return invalid();
    this.#state = "consumed";
    const data = await this.#request(
      "authentications",
      new URLSearchParams({
        subject_key: this.#cpf,
        subject_type: "CPF",
        secret_data: sha256(Buffer.from(this.#verifier)).toString("base64url"),
        secret_type: "code_challenge",
        callback_uri: this.#callback,
        autostart: "false",
        credential_lifetime: "300",
        clearance_lifetime: "300",
      }),
    );
    if (!Array.isArray(data.clearances)) return invalid();
    const matches = data.clearances
      .map(record)
      .filter(
        (entry) =>
          typeof entry.productName === "string" &&
          entry.productName.toLowerCase() === "vidaas" &&
          typeof entry.providerName === "string" &&
          entry.providerName.toLowerCase() === "valid",
      );
    if (matches.length !== 1) return invalid();
    const match = matches[0]!;
    const id = identifier(match.clearanceId);
    const endpoint = new URL(string(match.clearanceEndpoint));
    const path = "/" + this.#channel + "/icp/v3/clearances/" + id;
    if (
      endpoint.origin !== origin ||
      endpoint.username ||
      endpoint.password ||
      endpoint.hash ||
      (endpoint.pathname !== path && endpoint.pathname !== "/c" + path)
    )
      return invalid();
    this.#state = "pending";
    return endpoint.href;
  }

  async #credential(credential: string) {
    if (this.#state !== "pending" || Date.now() >= this.#expires) return invalid();
    this.#state = "consumed";
    const credentialId = identifier(credential);
    const data = await this.#request(
      "credentials/" + credentialId,
      new URLSearchParams({ secret_data: this.#verifier, secret_type: "code_verifier" }),
    );
    if (
      data.credentialId !== credentialId ||
      !["PENDING_SIGNATURE", "PENDING_SIGNATURES"].includes(String(status(data)))
    )
      return invalid();
    return { credentialId, cert: certificate(data, this.#cpf) };
  }

  async #sign(
    credentialId: string,
    cert: X509Certificate,
    content: Uint8Array,
    policy: "CMS" | "RAW",
  ) {
    if (Date.now() >= this.#expires) return invalid();
    const digest = sha256(content);
    const response = await this.#request("signatures", undefined, {
      credentialId,
      secretType: "code_verifier",
      secretData: this.#verifier,
      requests: [
        {
          contentId: this.#contentId,
          contentDigest: digest.toString("base64"),
          contentDescription: "Documento clínico",
          signaturePolicy: policy,
        },
      ],
    });
    if (
      status(response) !== "COMPLETED_WITH_SUCCESS" ||
      !certificate(response, this.#cpf).raw.equals(cert.raw) ||
      !Array.isArray(response.signatures) ||
      response.signatures.length !== 1
    )
      return invalid();
    const signed = record(response.signatures[0]);
    if (signed.contentId !== this.#contentId || !binary(signed.contentDigest).equals(digest))
      return invalid();
    return { signature: binary(signed.signedContent), signatureId: identifier(signed.signatureId) };
  }

  async finish(credential: string, trustedRoots: readonly Uint8Array[]) {
    try {
      if (!trustedRoots.length) return invalid();
      const { credentialId, cert } = await this.#credential(credential);
      const { signature: cms, signatureId } = await this.#sign(
        credentialId,
        cert,
        this.#content,
        "CMS",
      );
      const verified = await verifyVidaasCms(this.#content, cms, cert.raw, trustedRoots);
      return { ...verified, cms, signatureId };
    } finally {
      this.clear();
    }
  }

  async finishPades(credential: string, trust: PadesTrust) {
    try {
      const { credentialId, cert } = await this.#credential(credential);
      let signatureId = "";
      const signed = await createPadesCms(
        this.#content,
        cert.raw,
        this.#cpf,
        trust,
        async (attributes) => {
          const result = await this.#sign(credentialId, cert, attributes, "RAW");
          signatureId = result.signatureId;
          return result.signature;
        },
      );
      return { ...signed, signatureId };
    } finally {
      this.clear();
    }
  }

  clear() {
    this.#state = "consumed";
    this.#content.fill(0);
  }
}
