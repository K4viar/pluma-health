import { Schema } from "effect";
import type { AppendCommand, ProjectionReducer } from "../src/index";
import { newId } from "@pluma/shared/ids";

export const passphrase = "VAULT_RECOVERY_SENTINEL_6c7f4c79";
export const sentinels: readonly [string, string, string, string, string] = [
  "CLINICAL_SENTINEL_JOÃO_9f5e4d7c",
  "93541134780",
  "NOTE_SENTINEL_çã_4b6f8a22",
  passphrase,
  "PatientRegistered.v1",
];
const Person = Schema.Struct({ fullName: Schema.String, cpf: Schema.String, note: Schema.String });
export const reducer: ProjectionReducer = {
  version: 1,
  reduce(previous, fact) {
    if (fact.content.type === "PatientRegistered.v1" && previous !== null)
      throw new Error("Duplicate registration");
    if (
      fact.content.type !== "PatientRegistered.v1" &&
      fact.content.type !== "PatientDemographicsCorrected.v1"
    )
      throw new Error("Unsupported fixture fact");
    const value = Schema.decodeUnknownSync(Person)(fact.content.payload);
    return {
      value: { patientId: fact.header.scopeId, ...value },
      lookups: [{ namespace: "cpf/v1", value: value.cpf, unique: true }],
    };
  },
};
export function command(overrides: Partial<AppendCommand> = {}): AppendCommand {
  return {
    scopeId: null,
    streamId: null,
    expectedHead: null,
    type: "PatientRegistered.v1",
    schemaVersion: 1,
    requestId: newId(),
    actorId: newId(),
    payload: { fullName: sentinels[0], cpf: sentinels[1], note: sentinels[2] },
    ...overrides,
  };
}
