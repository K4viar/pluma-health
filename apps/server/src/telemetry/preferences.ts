import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import {
  telemetryPreferencesSchema,
  type TelemetryPreferences,
} from "@medsuite/contracts/settings";
import { UuidString } from "@medsuite/contracts/schema";

const stateSchema = Schema.Struct({ id: UuidString, preferences: telemetryPreferencesSchema });
const decode = Schema.decodeUnknownSync(stateSchema, { onExcessProperty: "error" });
export function defaultPreferences(enabled = false): TelemetryPreferences {
  return {
    localDiagnostics: true,
    usage: enabled,
    performance: enabled,
    errors: enabled,
  };
}

export function loadTelemetryPreferences(directory: string, enabled: boolean) {
  const path = join(directory, "telemetry.json");
  let state: typeof stateSchema.Type;
  function persist(value: typeof stateSchema.Type) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = path + "." + randomUUID();
    try {
      writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      renameSync(temporary, path);
    } finally {
      try {
        unlinkSync(temporary);
      } catch {
        /* Already renamed or not created. */
      }
    }
  }
  try {
    state = decode(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
    state = { id: randomUUID(), preferences: defaultPreferences(missing && enabled) };
    if (missing) {
      try {
        persist(state);
      } catch {
        state = { ...state, preferences: defaultPreferences() };
      }
    }
  }
  return {
    id: state.id,
    get: () => state.preferences,
    save(preferences: TelemetryPreferences) {
      const next = { id: state.id, preferences };
      persist(next);
      state = next;
    },
  };
}
