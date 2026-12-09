import { Struct, Schema } from "effect";

export const networkModeSchema = Schema.Literals(["localhost", "lan", "tailscale", "custom"]);

const databaseStatusSchema = Schema.Struct({
  encrypted: Schema.Literal(true),
  path: Schema.String,
  driver: Schema.String,
  sqliteHeaderIsPlaintext: Schema.Boolean,
}).mapFields(Struct.map(Schema.mutableKey));

const networkStatusSchema = Schema.Struct({
  host: Schema.String,
  port: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThan(0)),
  mode: networkModeSchema,
  origin: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));

export const settingsStatusSchema = Schema.Struct({
  database: databaseStatusSchema,
  network: networkStatusSchema,
  websocketPath: Schema.Literal("/ws"),
}).mapFields(Struct.map(Schema.mutableKey));

export const updateSettingsInputSchema = Schema.Struct({
  clinicName: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
  physicianName: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  crmUf: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
  clinicAddress: Schema.optional(Schema.String.check(Schema.isMaxLength(300))),
  clinicPhone: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
  documentFooter: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
}).mapFields(Struct.map(Schema.mutableKey));

export const unsignedDocumentFooter =
  "Assinatura simbólica do MVP. Este documento não usa ICP-Brasil e deve ser conferido pelo profissional.";

export const appSettingsSchema = Schema.Struct({
  clinicName: Schema.String,
  physicianName: Schema.String,
  crmUf: Schema.String,
  clinicAddress: Schema.String,
  clinicPhone: Schema.String,
  documentFooter: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));

export type NetworkMode = Schema.Schema.Type<typeof networkModeSchema>;
export type AppSettings = Schema.Schema.Type<typeof appSettingsSchema>;

export const telemetryPreferencesSchema = Schema.Struct({
  localDiagnostics: Schema.Boolean,
  usage: Schema.Boolean,
  performance: Schema.Boolean,
  errors: Schema.Boolean,
});
export type TelemetryPreferences = typeof telemetryPreferencesSchema.Type;
export const telemetryFeatureSchema = Schema.Literals([
  "startup",
  "vault_setup",
  "assistant",
  "scribe",
  "scores",
  "prescriptions",
  "ocr",
  "backup",
  "restore",
  "pairing",
  "model_setup",
  "inference",
  "sidecar_exit",
  "unclean_shutdown",
]);
export type TelemetryFeature = typeof telemetryFeatureSchema.Type;
export const telemetryProcessSchema = Schema.Literals([
  "nemotron",
  "openmed_pii",
  "d1_2b",
  "strata",
  "ocr",
]);
export type TelemetryProcess = typeof telemetryProcessSchema.Type;
export const telemetryProcessSampleSchema = Schema.Struct({
  component: telemetryProcessSchema,
  processCount: Schema.Number,
  rssBytes: Schema.Number,
  cpuPercent: Schema.Number,
  gpuMemoryMib: Schema.NullOr(Schema.Number),
});
export const telemetryGpuSchema = Schema.Struct({
  totalMib: Schema.NullOr(Schema.Number),
  freeMib: Schema.NullOr(Schema.Number),
  swaps: Schema.Number,
  evictions: Schema.Number,
  slots: Schema.Array(
    Schema.Struct({
      component: Schema.Literals([
        "nemotron",
        "openmed_pii",
        "d1_2b",
        "heavy_llm",
        "ocr",
        "resource_test",
      ]),
      loaded: Schema.Boolean,
      reservedMib: Schema.Number,
      activeLeases: Schema.Number,
    }),
  ),
});
export const telemetryDaySchema = Schema.Struct({
  day: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  operations: Schema.Array(
    Schema.Struct({
      feature: telemetryFeatureSchema,
      count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      failures: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      totalMs: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  ).check(Schema.isMaxLength(16)),
  peakRssBytes: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  peakCpuPercent: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type TelemetryDay = typeof telemetryDaySchema.Type;
export const telemetryStatusSchema = Schema.Struct({
  preferences: telemetryPreferencesSchema,
  configured: Schema.Boolean,
  otlpConfigured: Schema.Boolean,
  queued: Schema.Number,
  dropped: Schema.Number,
  operations: Schema.Array(
    Schema.Struct({
      feature: telemetryFeatureSchema,
      count: Schema.Number,
      failures: Schema.Number,
      meanMs: Schema.Number,
    }),
  ),
  history: Schema.Array(telemetryDaySchema),
  historyWritable: Schema.Boolean,
  processes: Schema.Array(telemetryProcessSampleSchema),
  gpu: Schema.NullOr(telemetryGpuSchema),
  resources: Schema.NullOr(
    Schema.Struct({
      rssBytes: Schema.Number,
      heapUsedBytes: Schema.Number,
      hostMemoryBytes: Schema.Number,
      hostFreeBytes: Schema.Number,
      cpuPercent: Schema.Number,
    }),
  ),
});
export type TelemetryStatus = typeof telemetryStatusSchema.Type;
