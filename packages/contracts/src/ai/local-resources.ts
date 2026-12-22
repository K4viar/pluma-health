import { Schema } from "effect";

export const LocalResourceId = Schema.Literals([
  "assistant",
  "transcription",
  "ocr",
  "scores",
  "deidentification",
]);
export type LocalResourceId = typeof LocalResourceId.Type;

export const LocalResourceAction = Schema.Literals([
  "install",
  "reinstall",
  "update",
  "rollback",
  "remove",
  "test",
]);
export type LocalResourceAction = typeof LocalResourceAction.Type;

export const LocalResourceVerification = Schema.Struct({
  at: Schema.String,
  ready: Schema.Boolean,
  message: Schema.String,
});

export const LocalResourceJob = Schema.Struct({
  action: LocalResourceAction,
  phase: Schema.Literals([
    "preparing",
    "downloading",
    "verifying",
    "extracting",
    "installing",
    "testing",
    "removing",
    "failed",
  ]),
  completedBytes: Schema.Number,
  totalBytes: Schema.Number,
  bytesPerSecond: Schema.NullOr(Schema.Number),
  message: Schema.String,
});
export type LocalResourceJob = typeof LocalResourceJob.Type;

export const LocalResourceStatus = Schema.Struct({
  id: LocalResourceId,
  installed: Schema.Boolean,
  enabled: Schema.Boolean,
  version: Schema.NullOr(Schema.String),
  update: Schema.NullOr(Schema.String),
  rollback: Schema.NullOr(Schema.String),
  occupiedBytes: Schema.Number,
  downloadBytes: Schema.Number,
  remainingDownloadBytes: Schema.optionalKey(Schema.Number),
  requiredFreeBytes: Schema.Number,
  hardwareWarning: Schema.NullOr(Schema.String),
  verification: Schema.NullOr(LocalResourceVerification),
  job: Schema.NullOr(LocalResourceJob),
});
export type LocalResourceStatus = typeof LocalResourceStatus.Type;

export const LocalResourcesStatus = Schema.Struct({
  directory: Schema.NullOr(Schema.String),
  availableDiskBytes: Schema.NullOr(Schema.Number),
  supported: Schema.Boolean,
  installingAll: Schema.Boolean,
  // Unique catalog artifacts across every stable resource (shared runtimes
  // counted once). Excludes Python venv wheels, which uv resolves at
  // install time and the catalog does not size.
  catalogDownloadBytes: Schema.optionalKey(Schema.Number),
  batchIds: Schema.optionalKey(Schema.Array(LocalResourceId)),
  cancelling: Schema.optionalKey(Schema.Boolean),
  resources: Schema.Array(LocalResourceStatus),
});
export type LocalResourcesStatus = typeof LocalResourcesStatus.Type;

const StrataModelId = Schema.Literals(["SQ-10", "SQ-15", "SQ-20"]);
export const StrataModelCatalog = Schema.Struct({
  hardware: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("nvidia"), vramGiB: Schema.Number }),
    Schema.Struct({ kind: Schema.Literal("unknown") }),
  ]),
  models: Schema.Array(
    Schema.Struct({
      id: StrataModelId,
      downloadBytes: Schema.Number,
      recommendedVramGiB: Schema.Number,
    }),
  ),
  recommendedModel: Schema.NullOr(StrataModelId),
});
export type StrataModelCatalog = typeof StrataModelCatalog.Type;

export const LocalResourceCommand = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("installAll"),
    ids: Schema.optionalKey(Schema.Array(LocalResourceId)),
  }),
  Schema.Struct({
    kind: Schema.Literal("operation"),
    id: LocalResourceId,
    action: LocalResourceAction,
  }),
  Schema.Struct({ kind: Schema.Literal("enable"), id: LocalResourceId, enabled: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("cancel"), id: LocalResourceId }),
  Schema.Struct({
    kind: Schema.Literal("importInkling"),
    file: Schema.String.check(Schema.isMaxLength(1024)),
  }),
  Schema.Struct({
    kind: Schema.Literal("directory"),
    directory: Schema.String.check(Schema.isMaxLength(200)),
  }),
]);
export type LocalResourceCommand = typeof LocalResourceCommand.Type;
