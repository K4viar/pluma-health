import { GCS_GROUPS } from "@pluma/medcalc-presentation/instruments/gcs";
import type { GcsFormInput } from "./form";

export function getGcsReviewItems(input: GcsFormInput) {
  return GCS_GROUPS.filter((group) => input[group.field] === undefined).map((group) => ({
    controlId: `gcs-${group.field}`,
    label: group.title,
    kind: "missing" as const,
  }));
}
