import { assistantHistoryHead, type ClinicalEntity } from "@pluma/clinical-facts/record";
import {
  assistantMessageSchema,
  type AssistantMessage,
  type AssistantThread,
} from "@pluma/contracts/ai/assistant";
import { UuidString } from "@pluma/contracts/schema";
import { AppError } from "@pluma/shared/errors";
import type { Vault } from "@pluma/vault-store";
import { Schema } from "effect";

export const assistantSegmentMaxBytes = 8 * 1024 * 1024;
const segmentSchema = Schema.Struct({
  version: Schema.Literal(1),
  threadId: UuidString,
  ownerUserId: Schema.String,
  patientId: Schema.NullOr(UuidString),
  consultationId: Schema.NullOr(UuidString),
  previous: Schema.NullOr(assistantHistoryHead),
  messages: Schema.Array(assistantMessageSchema).check(Schema.isMinLength(2)),
});
export type AssistantSegment = typeof segmentSchema.Type;
const segmentJson = Schema.fromJsonString(segmentSchema);
export const encodeAssistantSegment = Schema.encodeSync(segmentJson, { onExcessProperty: "error" });
const decodeSegment = Schema.decodeUnknownSync(segmentJson, {
  onExcessProperty: "error",
});
type StoredThread = ClinicalEntity<"assistantThread">;
const invalid = () => new AppError("Histórico da conversa inválido no cofre.", 503);

function readSegment(
  vault: Vault,
  scopeId: string,
  thread: StoredThread,
  head: typeof assistantHistoryHead.Type,
) {
  const info = vault.blobInfo(head.blobId);
  if (
    info.retentionPolicy !== "durable" ||
    info.scopeId !== scopeId ||
    info.bytes > assistantSegmentMaxBytes
  )
    throw invalid();
  const bytes = vault.readBlob(head.blobId, assistantSegmentMaxBytes);
  let segment: AssistantSegment;
  try {
    segment = decodeSegment(bytes.toString("utf8"));
  } catch {
    throw invalid();
  } finally {
    bytes.fill(0);
  }
  const { previous, messages } = segment;
  // Counts strictly decrease. A link cannot cycle, skip a block, or cross a thread/owner/scope.
  if (
    segment.threadId !== thread.id ||
    segment.ownerUserId !== thread.ownerUserId ||
    segment.patientId !== thread.patientId ||
    segment.consultationId !== thread.consultationId ||
    head.previousBlobId !== (previous?.blobId ?? null) ||
    head.count !== (previous?.count ?? 0) + messages.length ||
    (previous && messages.length !== 2) ||
    messages.at(-2)?.role !== "user" ||
    messages.at(-1)?.role !== "assistant"
  )
    throw invalid();
  return segment;
}

function* newestSegments(vault: Vault, scopeId: string, thread: StoredThread) {
  let head = thread.history;
  while (head) {
    const segment = readSegment(vault, scopeId, thread, head);
    yield segment.messages;
    head = segment.previous ?? undefined;
  }
}

const sameMessage = Schema.toEquivalence(assistantMessageSchema);
const sameHead = Schema.toEquivalence(assistantHistoryHead);
export function verifyAssistantAppend(previous: StoredThread, segment: AssistantSegment) {
  if (previous.history) {
    if (
      !segment.previous ||
      !sameHead(previous.history, segment.previous) ||
      segment.messages.length !== 2
    )
      throw invalid();
  } else if (
    segment.previous ||
    segment.messages.length !== previous.messages.length + 2 ||
    previous.messages.some((message, index) => !sameMessage(message, segment.messages[index]!))
  ) {
    // Count alone cannot establish that IDs, clinical text, attachments and citations survived migration.
    throw invalid();
  }
}

export function verifyAssistantAppendBlob(
  vault: Vault,
  scopeId: string,
  previous: StoredThread,
  current: StoredThread,
) {
  if (!current.history) throw invalid();
  verifyAssistantAppend(previous, readSegment(vault, scopeId, current, current.history));
}

export function assistantHistoryMessages(
  vault: Vault,
  scopeId: string,
  thread: StoredThread,
  limit = Infinity,
): AssistantMessage[] {
  if (limit <= 0) return [];
  if (!thread.history)
    return Number.isFinite(limit) ? thread.messages.slice(-limit) : thread.messages;
  const blocks: AssistantMessage[][] = [];
  for (const messages of newestSegments(vault, scopeId, thread)) {
    const block = messages.slice(-limit);
    blocks.push(block);
    limit -= block.length;
    if (limit <= 0) break;
  }
  return blocks.toReversed().flat();
}

export function publicAssistantThread(
  { history: _head, ...thread }: StoredThread,
  messages: AssistantMessage[],
): AssistantThread {
  return { ...thread, messages };
}
