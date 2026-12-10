import { createHmac, randomBytes } from "node:crypto";
import type { CloudZdrProvider } from "@medsuite/contracts/ai/provider-config";

export interface PromptCacheScope {
  readonly vaultId: string;
  readonly actorId: string;
  readonly kind: "encounter" | "assistant-thread" | "document" | "patient-overview";
  readonly subjectId: string;
  readonly patientId?: string | null | undefined;
}

/** Ephemeral opaque routing affinity. No cache contents or clinical data are stored here.
 * A different vault opening, actor, subject, model or credential reference gets a new key. */
export function makePromptCacheAffinity() {
  // Credential references index independent random keys; they are not passwords
  // and are never part of a hash input or transmitted to the gateway.
  const keys = new Map<string, Buffer>();
  return (scope: PromptCacheScope, provider: CloudZdrProvider) => {
    let key = keys.get(provider.apiKeyRef);
    if (!key) {
      key = randomBytes(32);
      if (keys.size >= 128) {
        const oldest = keys.keys().next();
        if (!oldest.done) keys.delete(oldest.value);
      }
      keys.set(provider.apiKeyRef, key);
    }
    return createHmac("sha256", key)
      .update(
        JSON.stringify([
          scope.vaultId,
          scope.actorId,
          scope.kind,
          scope.subjectId,
          scope.patientId ?? null,
          provider.providerId,
          provider.baseUrl,
          provider.model,
          provider.zdrAllowlistId,
          provider.requireDeidentification,
        ]),
      )
      .digest("hex");
  };
}
