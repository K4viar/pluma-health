import type {
  EncounterClientRole,
  EncounterRecordingPhase,
} from "@pluma/contracts/realtime/protocol";
import type { DateTimeString } from "@pluma/contracts/schema";
import type { YjsPresenceState } from "@pluma/contracts/realtime/yjs-sync";

export interface PresenceDetails {
  readonly status: Exclude<YjsPresenceState["status"], "disconnected">;
  readonly cursor: {
    /** Encoded Yjs relative selection positions. */
    readonly anchor: Uint8Array;
    readonly head: Uint8Array;
  } | null;
  readonly isRecordingAudio: boolean;
  readonly recordingPhase?: EncounterRecordingPhase;
  readonly recordingStartedAt?: typeof DateTimeString.Type | null;
  readonly audioLevel?: number | null;
}

export type RoomPresence = YjsPresenceState &
  Omit<PresenceDetails, "status"> & {
    readonly deviceKind: "desktop" | "mobile";
    readonly clientRole?: EncounterClientRole;
  };
