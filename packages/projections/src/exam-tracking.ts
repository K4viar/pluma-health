import { createHash } from "node:crypto";
export function examOccurrenceId(order: string, head: string, index: number) {
  const bytes = createHash("sha256")
    .update(JSON.stringify(["pluma/exam-order-item/v1", order, head, index]))
    .digest();
  // RFC 9562 application-defined UUID: namespaces the immutable issued occurrence.
  bytes[6] = ((bytes[6] ?? 0) & 15) | 128;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = bytes.subarray(0, 16).toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
