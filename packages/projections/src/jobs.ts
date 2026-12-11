import { Schema } from "effect";
import { NativeJobStateSchema } from "@pluma/contracts/vault-jobs";
import type { NativeJobState } from "@pluma/contracts/vault-jobs";
import { reduceNativeJob } from "@pluma/clinical-facts/jobs";
import { jsonValueSchema } from "@pluma/contracts/shared";
import { ClinicalFactError } from "@pluma/clinical-facts/patient";
import type { ProjectionReducer, Vault } from "@pluma/vault-store";
export const nativeJobReducer: ProjectionReducer = {
  version: 1,
  reduce(previous, record) {
    const state = reduceNativeJob(
      previous ? Schema.decodeUnknownSync(NativeJobStateSchema)(previous.value) : null,
      record,
    );
    return {
      value: Schema.decodeUnknownSync(jsonValueSchema)(state),
      lookups: [
        { namespace: "native-job-kind/v1", value: "job", unique: false },
        { namespace: "native-job-id/v1", value: state.job.id, unique: true },
      ],
    };
  },
};
export function readNativeJobs(vault: Vault): NativeJobState[] {
  return vault
    .readProjections("native-job-kind/v1", "job")
    .map(({ streamId, projection }) => {
      const state = Schema.decodeUnknownSync(NativeJobStateSchema, { onExcessProperty: "error" })(
        projection.value,
      );
      if (state.streamId !== streamId) throw new ClinicalFactError("invalid-fact");
      return state;
    })
    .toSorted((a, b) => b.job.createdAt.localeCompare(a.job.createdAt));
}
export function readNativeJob(vault: Vault, id: string): NativeJobState | null {
  const rows = vault.readProjections("native-job-id/v1", id);
  if (rows.length > 1) throw new ClinicalFactError("invalid-fact");
  const row = rows[0];
  if (!row) return null;
  const state = Schema.decodeUnknownSync(NativeJobStateSchema)(row.projection.value);
  if (state.job.id !== id || state.streamId !== row.streamId)
    throw new ClinicalFactError("invalid-fact");
  return state;
}
