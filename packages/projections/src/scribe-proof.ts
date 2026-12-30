// This verifier attributes only explicitly tagged, newly inserted whole paragraphs.
// Unmarked text (even an exact copy) is never evidence of a Scribe-assisted save.
import { createHash } from "node:crypto";
import type { ScribeDecisionReceipt } from "@pluma/contracts/ai/scribe-decision";
import { richTextToPlainText } from "@pluma/shared/rich-text";

export const scribeTextDigest = (text: string) => createHash("sha256").update(text).digest("hex");
type ClaimOrigin = Pick<
  ScribeDecisionReceipt["items"][number],
  "claimId" | "section" | "support" | "proposedDigest" | "evidence"
>;
export function scribeOriginDigest(claim: ClaimOrigin) {
  return scribeTextDigest(
    JSON.stringify([
      claim.claimId,
      claim.section,
      claim.support,
      claim.proposedDigest,
      claim.evidence.map((e) => [e.sourceKind, e.sourceId, e.sourceSnapshot]),
    ]),
  );
}

function paragraphs(value: unknown) {
  const out: { decision: unknown; claim: unknown; text: string; section: string | null }[] = [];
  const visit = (node: unknown, section: string | null = null) => {
    if (!node || typeof node !== "object" || !("type" in node)) return;
    if (node.type === "paragraph") {
      const a = "attrs" in node && node.attrs && typeof node.attrs === "object" ? node.attrs : {};
      out.push({
        section,
        decision: "scribeDecisionId" in a ? a.scribeDecisionId : null,
        claim: "scribeClaimId" in a ? a.scribeClaimId : null,
        text: richTextToPlainText(node),
      });
    } else if ("content" in node && Array.isArray(node.content)) {
      // Nested paragraphs and semantic-template replacements have no proven section destination.
      for (const child of node.content) visit(child);
    }
  };
  if (
    !value ||
    typeof value !== "object" ||
    !("type" in value) ||
    value.type !== "doc" ||
    !("content" in value) ||
    !Array.isArray(value.content)
  )
    return out;
  let section: string | null = null;
  for (const block of value.content) {
    if (!block || typeof block !== "object") {
      section = null;
      continue;
    }
    if (block.type === "heading")
      section = block.attrs?.level === 2 ? richTextToPlainText(block) : null;
    else if (block.type !== "paragraph") section = null;
    visit(block, section);
  }
  return out;
}
export function provesScribeRecording(
  receipt: ScribeDecisionReceipt,
  before: unknown,
  after: unknown,
) {
  const wanted = receipt.items.filter((i) => i.insertion);
  const prior = paragraphs(before),
    next = paragraphs(after),
    marked = next.filter((n) => n.decision === receipt.id);
  const previousText = richTextToPlainText(before),
    savedText = richTextToPlainText(after);
  return (
    wanted.length > 0 &&
    wanted.length === marked.length &&
    !prior.some((n) => n.decision === receipt.id) &&
    wanted.every((item, i) => {
      const node = marked[i];
      if (
        !node ||
        node.section !== item.section ||
        node.claim !== item.claimId ||
        !node.text ||
        !item.insertion
      )
        return false;
      const first = savedText.indexOf(node.text);
      return (
        scribeTextDigest(node.text) === item.insertion.digest &&
        node.text.split("\n").length === item.insertion.lines &&
        !previousText.includes(node.text) &&
        first >= 0 &&
        first === savedText.lastIndexOf(node.text)
      );
    })
  );
}
