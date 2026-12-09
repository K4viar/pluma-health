import { createHash } from "node:crypto";
import { createPadesCms, type PadesTrust } from "./pades-cms";

export type RemoteAuthorization =
  | { kind: "redirect"; authorizationUrl: string; credentialFormat?: "oauth" }
  | { kind: "qr"; payload: string };
export type RemoteAuthorizationStatus = "pending" | "authorized" | "denied";

/** Provider adapters own authorization secrets and the provider-specific wire protocol.
 * The signing boundary accepts only a SHA-256 digest, never a clinical document. */
export interface RemoteSigningAttempt {
  beginAuthorization(): Promise<RemoteAuthorization>;
  pollAuthorization?(): Promise<RemoteAuthorizationStatus>;
  authorize(credential?: string): Promise<{
    certificate: Uint8Array;
    signDigest(digest: Uint8Array): Promise<{ signature: Uint8Array; signatureId: string }>;
  }>;
  /** Idempotent; revoke local authorization state and release secrets. */
  clear(): void;
}

export async function finishRemotePades(
  attempt: RemoteSigningAttempt,
  credential: string | undefined,
  content: Uint8Array,
  cpf: string,
  trust: PadesTrust | ((leaf: Uint8Array) => Promise<PadesTrust>),
  beforeSign?: () => Promise<unknown>,
) {
  try {
    const authorized = await attempt.authorize(credential);
    const certificate = Uint8Array.from(authorized.certificate);
    let signatureId = "";
    const result = await createPadesCms(
      content,
      certificate,
      cpf,
      typeof trust === "function" ? await trust(certificate) : trust,
      async (attributes) => {
        await beforeSign?.();
        const signed = await authorized.signDigest(
          createHash("sha256").update(attributes).digest(),
        );
        if (!/^[A-Za-z0-9_-]{1,200}$/u.test(signed.signatureId))
          throw new Error("Invalid remote signature identifier");
        signatureId = signed.signatureId;
        return signed.signature;
      },
    );
    return { ...result, signatureId };
  } finally {
    attempt.clear();
  }
}
