import { createHash, X509Certificate } from "node:crypto";
import type { NativeBackupPolicy } from "@pluma/contracts/vault-jobs";
import { AppError } from "@pluma/shared/errors";
import { canonicalBytes, requestTimestamp } from "@pluma/vault-crypto";
import type { Vault } from "@pluma/vault-store";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import { nativeSystemAuditReducer, readNativeSystemAudit } from "@pluma/projections/system-audit";
import { newId } from "@pluma/shared/ids";

type Policy = NonNullable<NativeBackupPolicy["timestamp"]>;
export function validateTimestampPolicy(policy: Policy): Buffer[] {
  try {
    const endpoint = new URL(policy.endpoint);
    if (
      endpoint.protocol !== "https:" ||
      endpoint.username ||
      endpoint.password ||
      endpoint.hash ||
      endpoint.search
    )
      throw new Error("invalid endpoint");
    return policy.trustedCertificates.map((pem) => {
      if (
        !/^-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/u.test(pem)
      )
        throw new Error("invalid certificate");
      return new X509Certificate(pem).raw;
    });
  } catch {
    throw new AppError(
      "Informe uma URL HTTPS e certificados de confiança válidos da autoridade de carimbo.",
      400,
    );
  }
}

function period(now: number, timezone: string, frequency: Policy["frequency"]): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  const date = part("year") + "-" + part("month") + "-" + part("day");
  if (frequency === "monthly") return date.slice(0, 7);
  if (frequency === "weekly") {
    const utc = new Date(date + "T00:00:00Z");
    utc.setUTCDate(utc.getUTCDate() - ((utc.getUTCDay() + 6) % 7));
    return utc.toISOString().slice(0, 10);
  }
  return date;
}

export function selectArchiveEvidence(vault: Vault, policy: Policy, timezone: string, now: number) {
  const prior = readNativeSystemAudit(vault).find(
    ({ event }) =>
      event.type === "ArchiveTimestampVerified.v1" &&
      event.data.checkpoint.signerDeviceId === vault.deviceId,
  );
  const previous = prior?.event.type === "ArchiveTimestampVerified.v1" ? prior.event.data : null;
  const sequence = vault.lastFactSequence([
    "ConsultationCompleted.v1",
    "EncounterDocumentCertified.v1",
    "EncounterDocumentAmended.v1",
    "PatientDocumentArchived.v1",
    "PatientDocumentHistoricalImported.v1",
    "PatientDocumentHistoricalReassociated.v1",
    "PatientDocumentRetentionReviewed.v1",
    "PatientDocumentLegalHoldPlaced.v1",
    "PatientDocumentLegalHoldReleased.v1",
  ]);
  if (!sequence || (previous && previous.clinicalSequence >= sequence)) return null;
  if (
    previous &&
    policy.frequency !== "consultation" &&
    period(now, timezone, policy.frequency) ===
      period(Date.parse(previous.requestedAt), timezone, policy.frequency)
  )
    return null;
  if (policy.frequency !== "consultation") {
    // Batch only after 20:00 local time; a later first run catches up the next evening.
    const hour = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now);
    if (Number(hour) < 20) return null;
  }
  const checkpoint = vault.verify().checkpoint;
  return { checkpoint, clinicalSequence: sequence, requestedAt: new Date(now).toISOString() };
}

type Selection = NonNullable<ReturnType<typeof selectArchiveEvidence>>;
export async function acquireArchiveEvidence(
  selection: Selection,
  policy: Policy,
  signal?: AbortSignal,
) {
  const certificates = validateTimestampPolicy(policy);
  const commitment = canonicalBytes({
    purpose: "pluma/clinical-archive-timestamp/v1",
    checkpoint: selection.checkpoint,
  });
  const receipt = await requestTimestamp(policy.endpoint, commitment, certificates, {
    ...(policy.policyOid ? { policy: policy.policyOid } : {}),
    ...(signal ? { signal } : {}),
    requireRevocationEvidence: policy.requireRevocationEvidence,
  });
  return {
    ...selection,
    generatedAt: receipt.generatedAt,
    policy: receipt.policy,
    signerSha256: receipt.signerSha256,
    request: receipt.request.toString("base64"),
    response: receipt.response.toString("base64"),
    trustAnchorSha256: certificates.map((cert) => createHash("sha256").update(cert).digest("hex")),
    revocationEvidenceRequired: receipt.revocationEvidenceRequired,
  };
}
export function saveArchiveEvidence(
  vault: Vault,
  actor: NativeActor,
  evidence: Awaited<ReturnType<typeof acquireArchiveEvidence>>,
) {
  // A restoration may have replaced the live vault during the network operation.
  // Verify that the exact checkpoint is still an ancestor of the current vault.
  vault.verifyCheckpoint(evidence.checkpoint);
  vault.appendSystem(
    prepareSystemAudit({ type: "ArchiveTimestampVerified.v1", actor, data: evidence }, newId()),
    nativeSystemAuditReducer,
  );
}
