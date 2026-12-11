import { UuidString } from "@pluma/contracts/schema";
import { Schema } from "effect";
import { NativeSystemEventSchema } from "@pluma/contracts/native-audit";
import { ClinicalFactError } from "./patient";

export function decodeSystemEvent(value: unknown) {
  try {
    return Schema.decodeUnknownSync(NativeSystemEventSchema, { onExcessProperty: "error" })(value);
  } catch {
    throw new ClinicalFactError("invalid-fact");
  }
}
export function prepareSystemAudit(value: unknown, requestId: string) {
  const event = decodeSystemEvent(value);
  try {
    Schema.decodeUnknownSync(UuidString)(requestId);
  } catch {
    throw new ClinicalFactError("invalid-fact");
  }
  return {
    type: event.type,
    schemaVersion: 1,
    requestId,
    actorId: event.actor?.id ?? "system:vault",
    scopeId: null,
    streamId: null,
    expectedHead: null,
    payload: { actor: event.actor, data: event.data },
  };
}
