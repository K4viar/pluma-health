import { createHmac, randomBytes } from "node:crypto";
import type { CloudZdrProvider } from "@medsuite/contracts/ai/provider-config";

export interface PromptCacheScope {
  readonly vaultId: string;
  readonly actorId: string;
  readonly kind: "encounter" | "assistant-thread" | "document";
  readonly subjectId: string;
  readonly patientId?: string | null | undefined;
}

/** Ephemeral opaque routing affinity. No cache contents or clinical data are stored here.
 * A different vault opening, actor, subject, model or credential reference gets a new key. */
export function makePromptCacheAffinity() {
  const key = randomBytes(32);
  return (scope: PromptCacheScope, provider: CloudZdrProvider) =>
    createHmac("sha256", key)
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
          provider.apiKeyRef,
          provider.zdrAllowlistId,
        ]),
      )
      .digest("hex");
}
