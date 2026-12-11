import type { PrescriptionProposal } from "@pluma/contracts/rx/proposal";

export function rxReviewAvailability(proposal: PrescriptionProposal, ready: boolean) {
  const blocked =
    proposal.blocked || proposal.alerts.some(({ severity }) => severity === "blocking");
  return { blocked, canReview: ready && !blocked && !proposal.pendingReview?.length };
}
