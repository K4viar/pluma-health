import type { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import type { JsonValue } from "@pluma/contracts/shared";
import { stableJsonStringify } from "@pluma/shared/json";
import {
  countClinicalTemplateFields,
  hasClinicalTemplatePolicy,
  clinicalTemplateFieldKey,
  readClinicalTemplateField,
  richTextToPlainText,
} from "@pluma/shared/rich-text";
import { XmlElement, XmlText, type XmlFragment, type Doc } from "yjs";
import { readYjsNote, yjsChildren } from "@pluma/realtime-sync/browser";
import { scribeSectionBlocks } from "./acoustic-review";
import type { DecisionResult } from "./scribe-review";

type Scope = { epoch: number; choiceAt: string | null };
type Binding = Scope & { active: () => boolean; close: () => void };
const applied = new WeakMap<Doc, Map<string, Binding>>();
const tainted = new WeakMap<Doc, Set<string>>();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
function markTainted(doc: Doc, id: string) {
  let set = tainted.get(doc);
  if (!set) {
    set = new Set();
    tainted.set(doc, set);
  }
  set.add(id);
}
export function noteReceiptIds(doc: Doc, scope: Scope) {
  const live: string[] = [];
  for (const [id, b] of applied.get(doc) ?? []) {
    if (b.epoch !== scope.epoch || b.choiceAt !== scope.choiceAt || !b.active()) {
      finishNoteReceipts(doc, [id]);
    } else if (live.length < 32) live.push(id);
  }
  return live;
}
/** Recover tagged receipt IDs still present in a freshly synced Yjs doc while excluding locally invalidated IDs. */
export function syncedReceiptIds(doc: Doc, scope: Scope): string[] {
  if (scope.choiceAt === null) return [];
  const invalidated = tainted.get(doc);
  const tracked = applied.get(doc);
  const found: string[] = [];
  const seen = new Set<string>();
  descendants(doc.getXmlFragment("default"), (node) => {
    if (!(node instanceof XmlElement) || node.nodeName !== "paragraph") return;
    const id = node.getAttribute("scribeDecisionId");
    if (
      typeof id !== "string" ||
      !uuidPattern.test(id) ||
      invalidated?.has(id) ||
      tracked?.has(id) ||
      seen.has(id)
    )
      return;
    seen.add(id);
    if (found.length < 32) found.push(id);
  });
  return found;
}
export function finishNoteReceipts(doc: Doc, ids: readonly string[]) {
  const entries = applied.get(doc);
  for (const id of ids) {
    entries?.get(id)?.close();
    entries?.delete(id);
    markTainted(doc, id);
  }
}

export async function collectPendingScribeReceiptIds(
  doc: Doc,
  scope: Scope | null,
  consultationId: string,
  patientId: string,
  fetchReceipts: () => Promise<{
    receipts: readonly {
      readonly id: string;
      readonly status: string;
      readonly consultationId: string;
      readonly patientId: string;
    }[];
  }>,
): Promise<string[]> {
  if (!scope) return [];
  let receiptIds = noteReceiptIds(doc, scope);
  const synced = syncedReceiptIds(doc, scope);
  if (synced.length) {
    const { receipts } = await fetchReceipts();
    const draftOnly = new Set(
      receipts
        .filter(
          (r) =>
            r.status === "draft_only" &&
            r.consultationId === consultationId &&
            r.patientId === patientId,
        )
        .map((r) => r.id),
    );
    receiptIds = [...new Set([...receiptIds, ...synced.filter((id) => draftOnly.has(id))])].slice(
      0,
      32,
    );
  }
  return receiptIds;
}

function descendants(
  fragment: XmlFragment,
  visit: (node: XmlText | XmlElement, parent: XmlFragment, index: number) => void,
) {
  fragment.toArray().forEach((node, index) => {
    if (!(node instanceof XmlText) && !(node instanceof XmlElement)) return;
    visit(node, fragment, index);
    if (node instanceof XmlElement) descendants(node, visit);
  });
}
export function scribeNoteVersion(doc: Doc, manual: Readonly<Record<string, string>>) {
  return stableJsonStringify([readYjsNote(doc), manual]);
}

/** Apply only host-authorized insertions, atomically, to still-empty destinations. */
export function insertScribeDecision(
  doc: Doc,
  draft: ScribeDraftProposal,
  result: DecisionResult,
  manual: Readonly<Record<string, string>>,
  scope: Scope,
) {
  const { receipt, insertions } = result;
  if (
    result.replayed ||
    !insertions.length ||
    receipt.status !== "draft_only" ||
    receipt.proposalId !== draft.proposalId ||
    receipt.patientId !== draft.patientId ||
    receipt.consultationId !== draft.encounterId ||
    draft.aiChoiceAt !== scope.choiceAt ||
    applied.get(doc)?.has(receipt.id)
  )
    return false;
  const fragment = doc.getXmlFragment("default");
  const original = readYjsNote(doc);
  const groups = new Map<string, string[]>();
  for (const { section, text } of insertions) {
    const lines = text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!lines.length) return false;
    groups.set(section, [...(groups.get(section) ?? []), ...lines]);
  }
  const added: XmlText[] = [];
  const operations: (() => void)[] = [];
  const fieldsOnly =
    countClinicalTemplateFields(original) > 0 || hasClinicalTemplatePolicy(original);
  if (fieldsOnly) {
    const targets = new Map<string, { parent: XmlFragment; index: number }[]>();
    descendants(fragment, (node, parent, index) => {
      if (!(node instanceof XmlElement)) return;
      const field = readClinicalTemplateField({ type: node.nodeName, attrs: node.getAttributes() });
      if (!field) return;
      const key = clinicalTemplateFieldKey(field);
      targets.set(key, [...(targets.get(key) ?? []), { parent, index }]);
    });
    // Descending indices keep sibling ranges stable. Duplicate or removed fields are not targets.
    for (const [key, matches] of [...targets].toReversed()) {
      const lines = groups.get(key);
      if (!lines) continue;
      if (matches.length !== 1) return false;
      const { parent, index } = matches[0]!;
      const nodes = yjsChildren(
        lines.flatMap((text, i): JsonValue[] => [
          ...(i ? [{ type: "hardBreak" }] : []),
          { type: "text", text },
        ]),
      );
      for (const node of nodes) if (node instanceof XmlText) added.push(node);
      operations.push(() => {
        parent.delete(index, 1);
        parent.insert(index, nodes);
      });
    }
    if (operations.length !== groups.size) return false;
  } else {
    if ([...groups.keys()].some((key) => / \[campo:[0-9a-f-]{36}\]$/iu.test(key))) return false;
    const sections = Object.fromEntries([...groups].map(([key, lines]) => [key, lines.join("\n")]));
    const blocks = scribeSectionBlocks(
      { sections, conflicts: draft.conflicts },
      { ...manual, evolução: richTextToPlainText(original) },
    );
    // Do not associate a batch receipt with a silently shortened or duplicate insertion.
    if (
      blocks.length !== groups.size ||
      blocks.some((b) => b.paragraphs.length !== groups.get(b.title)?.length)
    )
      return false;
    let previousSection: string | undefined;
    for (const insertion of insertions) {
      const nodes = yjsChildren([
        ...(previousSection === insertion.section
          ? []
          : [
              {
                type: "heading",
                attrs: { level: 2 },
                content: [{ type: "text", text: insertion.section }],
              },
            ]),
        {
          type: "paragraph",
          attrs: { scribeDecisionId: receipt.id, scribeClaimId: insertion.claimId },
          content: insertion.text
            .split(/\r?\n/u)
            .flatMap((line, index): JsonValue[] => [
              ...(index ? [{ type: "hardBreak" }] : []),
              ...(line ? [{ type: "text", text: line }] : []),
            ]),
        },
      ]);
      previousSection = insertion.section;
      operations.push(() => {
        fragment.push(nodes);
        for (const node of nodes)
          if (node instanceof XmlElement && node.nodeName === "paragraph")
            descendants(node, (child) => {
              if (child instanceof XmlText) added.push(child);
            });
      });
    }
  }
  doc.transact(() => {
    for (const op of operations) op();
  }, "scribe-review");
  const entries = applied.get(doc) ?? new Map<string, Binding>();
  applied.set(doc, entries);
  // Editing or deleting these runs ends this attribution, even if identical text is retyped.
  const close = () => {
    for (const text of added) text.unobserve(invalidate);
  };
  const invalidate = () => {
    close();
    entries.delete(receipt.id);
    markTainted(doc, receipt.id);
  };
  for (const text of added) text.observe(invalidate);
  const active = () => {
    const visible = new Set<XmlText>();
    descendants(fragment, (node) => {
      if (node instanceof XmlText) visible.add(node);
    });
    return !fieldsOnly && added.length > 0 && added.every((n) => visible.has(n));
  };
  entries.set(receipt.id, { ...scope, active, close });
  return true;
}
