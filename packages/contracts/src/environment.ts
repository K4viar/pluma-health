import { Schema, SchemaGetter, Struct } from "effect";

import { NonEmptyString, UrlString } from "./schema";

export const deploymentModeSchema = Schema.Literals(["local", "self-hosted", "hosted-staging"]);
export type DeploymentMode = typeof deploymentModeSchema.Type;

const PlumaPlatformOsSchema = Schema.Literals(["windows", "linux", "darwin", "unknown"]);
const PlumaPlatformArchSchema = Schema.Literals(["x64", "arm64", "other"]);
const PlumaAccessProviderSchema = Schema.Literals(["loopback", "lan", "tailscale", "manual"]);
const PlumaEndpointReachabilitySchema = Schema.Literals(["loopback", "lan", "tailnet"]);
const PlumaEndpointStatusSchema = Schema.Literals(["available", "unavailable", "unknown"]);
const PlumaServerStatusSchema = Schema.Literals([
  "starting",
  "ready",
  "degraded",
  "locked",
  "stopping",
  "failed",
]);

const PlumaEnvironmentSchema = Schema.Struct({
  deploymentMode: Schema.optional(deploymentModeSchema),
  environmentId: NonEmptyString,
  label: NonEmptyString,
  serverVersion: NonEmptyString,
  databaseLabel: Schema.optional(Schema.NullOr(Schema.String)),
  platform: Schema.Struct({
    os: PlumaPlatformOsSchema,
    arch: PlumaPlatformArchSchema,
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
  provider: PlumaAccessProviderSchema,
  httpBaseUrl: UrlString,
  wsBaseUrl: UrlString,
  reachability: PlumaEndpointReachabilitySchema,
  status: PlumaEndpointStatusSchema,
  isDefault: Schema.optional(Schema.Boolean),
};
const PlumaAccessEndpointSchema = Schema.Struct(accessEndpointFields);

export const PlumaEnvironmentResponseSchema = Schema.Struct({
  environment: PlumaEnvironmentSchema,
  endpoints: Schema.Array(PlumaAccessEndpointSchema),
  status: PlumaServerStatusSchema,
});

export const plumaServerStatusSchema = PlumaServerStatusSchema;
export const plumaEnvironmentSchema = PlumaEnvironmentSchema;
const normalizedUrl = UrlString.pipe(
  Schema.decodeTo(UrlString, {
    decode: SchemaGetter.transform((value) => value.trim().replace(/[\t\n\r]/gu, "")),
    encode: SchemaGetter.passthrough(),
  }),
);
export const plumaEnvironmentResponseSchema = Schema.Struct({
  ...PlumaEnvironmentResponseSchema.fields,
  endpoints: Schema.Array(
    Schema.Struct({
      ...accessEndpointFields,
      httpBaseUrl: normalizedUrl,
      wsBaseUrl: normalizedUrl,
    }),
  ).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type PlumaEnvironment = Schema.Schema.Type<typeof PlumaEnvironmentSchema>;
export type PlumaAccessEndpoint = Schema.Schema.Type<typeof PlumaAccessEndpointSchema>;
export type PlumaServerStatus = Schema.Schema.Type<typeof PlumaServerStatusSchema>;
export type PlumaEnvironmentResponse = Schema.Schema.Type<typeof PlumaEnvironmentResponseSchema>;
