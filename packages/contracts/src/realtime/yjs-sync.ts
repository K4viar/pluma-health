import { Schema } from "effect";
import { BlobId, ClinicianId, EncounterId, PatientId, RevisionId } from "../primitives/ids";
import { NonEmptyString, UuidString } from "../schema";
import { isoDateTimeSchema } from "../shared";

export const YjsRoomMetadata = Schema.Struct({
  roomId: NonEmptyString,
  encounterId: EncounterId,
  patientId: PatientId,
});
export type YjsRoomMetadata = Schema.Schema.Type<typeof YjsRoomMetadata>;

export const YjsSyncFrame = Schema.Struct({
  roomId: NonEmptyString,
  kind: Schema.Literals(["sync_step_1", "sync_step_2", "update", "awareness"]),
  payload: Schema.Uint8Array,
});
export type YjsSyncFrame = Schema.Schema.Type<typeof YjsSyncFrame>;

export const YjsPresenceState = Schema.Struct({
  roomId: NonEmptyString,
  clinicianId: ClinicianId,
  clientId: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  status: Schema.Literals(["active", "idle", "disconnected"]),
  updatedAt: isoDateTimeSchema,
});
export type YjsPresenceState = Schema.Schema.Type<typeof YjsPresenceState>;

export const YjsSnapshotCommit = Schema.Struct({
  room: YjsRoomMetadata,
  revisionId: RevisionId,
  previousRevisionId: Schema.NullOr(RevisionId),
  snapshotBlobId: BlobId,
  committedByClinicianId: ClinicianId,
  committedAt: isoDateTimeSchema,
  recordedScribeReceiptIds: Schema.optionalKey(Schema.Array(UuidString)),
});
export type YjsSnapshotCommit = Schema.Schema.Type<typeof YjsSnapshotCommit>;
