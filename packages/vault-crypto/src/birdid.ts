import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { icpCertificateCpf } from "./pades-cms";
import type { RemoteSigningAttempt, RemoteAuthorization } from "./remote-signing";

const base = (config: BirdIdConfig) =>
  config.provider === "safeid"
    ? "https://pscsafeweb.safewebpss.com.br/Service/Microservice/OAuth/api/v0/oauth/"
    : "https://api.birdid.com.br/v0/oauth/";
const invalid = (): never => {
  throw new Error("PSC authorization or signature could not be verified");
};
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return Object.fromEntries(Object.entries(value));
}
function text(value: unknown, max = 4096): string {
  if (typeof value !== "string" || !value.length || value.length > max || /[\r\n\0]/u.test(value))
    return invalid();
  return value;
}
export interface BirdIdConfig {
  provider?: "safeid";
  clientId: string;
  clientSecret: string;
  callbackUri: string;
  fetcher?: (url: URL, init: RequestInit) => Promise<Response>;
}
/** Documented Bird ID OAuth authorization-code + PKCE, single-signature by default.
 * No token or client secret is returned to the browser. QR webhook commissioning is separate. */
export class BirdIdSigningAttempt implements RemoteSigningAttempt {
  #state = randomBytes(32).toString("base64url");
  #verifier = randomBytes(32).toString("base64url");
  #token = "";
  #phase: "new" | "pending" | "consumed" = "new";
  #expires = Date.now() + 300000;
  #cleared = false;
  constructor(
    private readonly config: BirdIdConfig,
    private readonly cpf: string,
  ) {
    if (!/^\d{11}$/u.test(cpf)) invalid();
    text(config.clientId, 200);
    text(config.clientSecret);
    const callback = new URL(config.callbackUri);
    if (
      callback.protocol !== "https:" ||
      callback.username ||
      callback.password ||
      callback.search ||
      callback.hash
    )
      invalid();
  }
  async beginAuthorization(): Promise<RemoteAuthorization> {
    if (this.#phase !== "new" || this.#cleared || Date.now() >= this.#expires) return invalid();
    this.#phase = "pending";
    const url = new URL(base(this.config) + "authorize");
    url.search = new URLSearchParams({
      login_hint: this.cpf,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(this.#verifier).digest("base64url"),
      response_type: "code",
      client_id: this.config.clientId,
      redirect_uri: this.config.callbackUri,
      state: this.#state,
      scope: "single_signature",
      lifetime: "300",
    }).toString();
    return { kind: "redirect", authorizationUrl: url.href, credentialFormat: "oauth" };
  }
  async authorize(credential?: string) {
    if (this.#phase !== "pending" || this.#cleared || Date.now() >= this.#expires) return invalid();
    this.#phase = "consumed";
    const match = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{1,200})$/u.exec(credential ?? "");
    if (!match || match[1] !== this.#state) return invalid();
    const token = await request(this.config, "token", {
      grant_type: "authorization_code",
      code: match[2],
      code_verifier: this.#verifier,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      redirect_uri: this.config.callbackUri,
      ...(this.config.provider === "safeid" ? {} : { lifetime: 300 }),
    });
    if (
      String(token.token_type).toLowerCase() !== "bearer" ||
      token.authorized_identification_type !== "CPF" ||
      token.authorized_identification !== this.cpf ||
      typeof token.expires_in !== "number" ||
      !Number.isSafeInteger(token.expires_in) ||
      token.expires_in <= 0 ||
      (token.scope !== undefined && token.scope !== "single_signature") ||
      this.#cleared ||
      Date.now() >= this.#expires
    )
      return invalid();
    const accessToken = text(token.access_token);
    this.#expires = Math.min(this.#expires, Date.now() + token.expires_in * 1000);
    this.#verifier = "";
    this.#state = "";
    const found = await request(this.config, "certificate-discovery", undefined, accessToken);
    if (this.#cleared || Date.now() >= this.#expires) return invalid();
    if (
      found.status !== "S" ||
      !Array.isArray(found.certificates) ||
      found.certificates.length !== 1
    )
      return invalid();
    const item = object(found.certificates[0]);
    const alias = text(item.alias, 512);
    if (
      typeof item.certificate !== "string" ||
      item.certificate.length > 45000 ||
      !item.certificate.length
    )
      return invalid();
    const encodedCert = item.certificate;
    const der = encodedCert.startsWith("-----BEGIN CERTIFICATE-----")
      ? encodedCert
      : Buffer.from(encodedCert, "base64");
    if (typeof der !== "string" && der.toString("base64") !== encodedCert) return invalid();
    const certificate = new X509Certificate(der).raw;
    if (icpCertificateCpf(certificate) !== this.cpf) return invalid();
    this.#token = accessToken;
    let used = false;
    return {
      certificate,
      signDigest: async (digest: Uint8Array) => {
        if (
          used ||
          this.#cleared ||
          !this.#token ||
          Date.now() >= this.#expires ||
          digest.length !== 32
        )
          return invalid();
        used = true;
        try {
          const id = randomUUID();
          const result = await request(
            this.config,
            "signature",
            {
              certificate_alias: alias,
              hashes: [
                {
                  id,
                  alias: "Documento clínico",
                  hash: Buffer.from(digest).toString(
                    this.config.provider === "safeid" ? "base64" : "hex",
                  ),
                  hash_algorithm: "2.16.840.1.101.3.4.2.1",
                  signature_format: "RAW",
                },
              ],
              ...(this.config.provider === "safeid" ? {} : { include_chain: false }),
            },
            this.#token,
          );
          if (this.#cleared || Date.now() >= this.#expires) return invalid();
          if (
            result.certificate_alias !== alias ||
            !Array.isArray(result.signatures) ||
            result.signatures.length !== 1
          )
            return invalid();
          const sig = object(result.signatures[0]);
          if (sig.id !== id) return invalid();
          const encoded = text(sig.raw_signature, 16384),
            signature = Buffer.from(encoded, "base64");
          if (!signature.length || signature.toString("base64") !== encoded) return invalid();
          return { signature, signatureId: id };
        } finally {
          this.#token = "";
        }
      },
    };
  }
  clear() {
    this.#cleared = true;
    this.#phase = "consumed";
    this.#token = "";
    this.#verifier = "";
    this.#state = "";
  }
}

async function request(config: BirdIdConfig, path: string, body?: unknown, token?: string) {
  const form = config.provider === "safeid" && path === "token";
  const response = await (config.fetcher ?? fetch)(new URL(base(config) + path), {
    method: body === undefined ? "GET" : "POST",
    headers: {
      accept: "application/json",
      ...(body === undefined
        ? {}
        : { "content-type": form ? "application/x-www-form-urlencoded" : "application/json" }),
      ...(config.provider === "safeid" && path === "certificate-discovery"
        ? { from_authorization: "true" }
        : {}),
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    ...(body === undefined
      ? {}
      : {
          body: form
            ? new URLSearchParams(
                Object.entries(object(body)).map(([k, v]) => [k, text(v)]),
              ).toString()
            : JSON.stringify(body),
        }),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok || !response.body) return invalid();
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- bounded provider response.
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > 1024 * 1024) return invalid();
      chunks.push(next.value);
    }
    return object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
