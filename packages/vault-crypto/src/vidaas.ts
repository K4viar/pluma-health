import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import type { RemoteSigningAttempt } from "./remote-signing";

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
export class VidaasSigningAttempt implements RemoteSigningAttempt {
  readonly #channel: string;
  readonly #cpf: string;
  readonly #callback: string;
  #verifier = randomBytes(32).toString("base64url");
  readonly #contentId = randomUUID();
  readonly #expires = Date.now() + 5 * 60_000;
  readonly #fetch: (url: URL, init: RequestInit) => Promise<Response>;
  #cleared = false;
  #state: "new" | "pending" | "consumed" = "new";

  constructor(config: {
    channel: string;
    physicianCpf: string;
    callbackUri: string;
    fetcher?: (url: URL, init: RequestInit) => Promise<Response>;
  }) {
    this.#channel = identifier(config.channel);
    if (!/^\d{11}$/u.test(config.physicianCpf)) invalid();
    this.#cpf = config.physicianCpf;
    const callback = new URL(config.callbackUri);
    if (callback.protocol !== "https:" || callback.username || callback.password || callback.hash)
      invalid();
    this.#callback = config.callbackUri;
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

  async beginAuthorization() {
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
    return { kind: "redirect" as const, authorizationUrl: endpoint.href };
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

  async #sign(credentialId: string, cert: X509Certificate, digest: Uint8Array) {
    if (this.#cleared || Date.now() >= this.#expires || digest.length !== 32) return invalid();
    const response = await this.#request("signatures", undefined, {
      credentialId,
      secretType: "code_verifier",
      secretData: this.#verifier,
      requests: [
        {
          contentId: this.#contentId,
          contentDigest: Buffer.from(digest).toString("base64"),
          contentDescription: "Documento clínico",
          signaturePolicy: "RAW",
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

  async authorize(credential?: string) {
    if (!credential) return invalid();
    const { credentialId, cert } = await this.#credential(credential);
    let used = false;
    return {
      certificate: cert.raw,
      signDigest: (digest: Uint8Array) => {
        if (used) return invalid();
        used = true;
        return this.#sign(credentialId, cert, digest);
      },
    };
  }

  clear() {
    this.#cleared = true;
    this.#verifier = "";
    this.#state = "consumed";
  }
}
