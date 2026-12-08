import { Schema, SchemaGetter, Struct } from "effect";

import { NonEmptyString, UrlString } from "./schema";

export const deploymentModeSchema = Schema.Literals(["local", "self-hosted", "hosted-staging"]);
export type DeploymentMode = typeof deploymentModeSchema.Type;

const PepPlatformOsSchema = Schema.Literals(["windows", "linux", "darwin", "unknown"]);
const PepPlatformArchSchema = Schema.Literals(["x64", "arm64", "other"]);
const PepAccessProviderSchema = Schema.Literals(["loopback", "lan", "tailscale", "manual"]);
const PepEndpointReachabilitySchema = Schema.Literals(["loopback", "lan", "tailnet"]);
const PepEndpointStatusSchema = Schema.Literals(["available", "unavailable", "unknown"]);
const PepServerStatusSchema = Schema.Literals([
  "starting",
  "ready",
  "degraded",
  "locked",
  "stopping",
  "failed",
]);

const PepEnvironmentSchema = Schema.Struct({
  deploymentMode: Schema.optional(deploymentModeSchema),
  environmentId: NonEmptyString,
  label: NonEmptyString,
  serverVersion: NonEmptyString,
  databaseLabel: Schema.optional(Schema.NullOr(Schema.String)),
  platform: Schema.Struct({
    os: PepPlatformOsSchema,
    arch: PepPlatformArchSchema,
  }),
  capabilities: Schema.Struct({
    encryptedDatabase: Schema.Literal(true),
    localOnly: Schema.Boolean,
    lanAccess: Schema.Boolean,
    tailscaleAccess: Schema.Boolean,
    backup: Schema.Boolean,
    restore: Schema.Boolean,
    localAi: Schema.Boolean,
    desktopShell: Schema.Boolean,
    googleSignIn: Schema.optional(Schema.Boolean),
  }),
});

const accessEndpointFields = {
  id: NonEmptyString,
  label: NonEmptyString,
  provider: PepAccessProviderSchema,
  httpBaseUrl: UrlString,
  wsBaseUrl: UrlString,
  reachability: PepEndpointReachabilitySchema,
  status: PepEndpointStatusSchema,
  isDefault: Schema.optional(Schema.Boolean),
};
const PepAccessEndpointSchema = Schema.Struct(accessEndpointFields);

export const PepEnvironmentResponseSchema = Schema.Struct({
  environment: PepEnvironmentSchema,
  endpoints: Schema.Array(PepAccessEndpointSchema),
  status: PepServerStatusSchema,
});

export const pepServerStatusSchema = PepServerStatusSchema;
export const pepEnvironmentSchema = PepEnvironmentSchema;
const normalizedUrl = UrlString.pipe(
  Schema.decodeTo(UrlString, {
    decode: SchemaGetter.transform((value) => value.trim().replace(/[\t\n\r]/gu, "")),
    encode: SchemaGetter.passthrough(),
  }),
);
export const pepEnvironmentResponseSchema = Schema.Struct({
  ...PepEnvironmentResponseSchema.fields,
  endpoints: Schema.Array(
    Schema.Struct({
      ...accessEndpointFields,
      httpBaseUrl: normalizedUrl,
      wsBaseUrl: normalizedUrl,
    }),
  ).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type PepEnvironment = Schema.Schema.Type<typeof PepEnvironmentSchema>;
export type PepAccessEndpoint = Schema.Schema.Type<typeof PepAccessEndpointSchema>;
export type PepServerStatus = Schema.Schema.Type<typeof PepServerStatusSchema>;
export type PepEnvironmentResponse = Schema.Schema.Type<typeof PepEnvironmentResponseSchema>;
