import {
  LocalResourceId,
  type LocalResourceId as ResourceId,
} from "@pluma/contracts/ai/local-resources";
import { Schema } from "effect";
import source from "./catalog.json";

export interface Artifact {
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly name: string;
  readonly unpack?: string;
}

export interface ResourcePackage {
  readonly path: string;
  readonly files: readonly Artifact[];
}

const release = Schema.Struct({
  version: Schema.String,
  runtime: Schema.Literals([
    "strata",
    "python-current",
    "python-previous",
    "llama-current",
    "llama-previous",
  ]),
  model: Schema.Literals(["inkling", "nemotron", "tesseract", "d1", "openmed"]),
  ramGib: Schema.Number,
  vramMib: Schema.Number,
  workingBytes: Schema.Number,
});

export type ResourceRelease = typeof release.Type;
export const catalog: Readonly<
  Record<ResourceId, { stable: ResourceRelease; previous?: ResourceRelease }>
> = Schema.decodeUnknownSync(
  Schema.Record(
    LocalResourceId,
    Schema.Struct({
      stable: release,
      previous: Schema.optionalKey(release),
    }),
  ),
)(source.resources);
export const resourcePackages: Readonly<Record<keyof typeof source.packages, ResourcePackage>> =
  source.packages;
