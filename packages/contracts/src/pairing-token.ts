import { NonEmptyString, UrlString, withFieldDefault } from "./schema";
import { Struct, Schema } from "effect";
import { idSchema, isoDateTimeSchema } from "./shared";

export const connectRouteProviderSchema = Schema.Literals([
  "tailscale",
  "lan",
  "loopback",
  "manual",
]);

export const connectRouteSchema = Schema.Struct({
  url: UrlString,
  provider: connectRouteProviderSchema,
  label: Schema.optional(NonEmptyString),
}).mapFields(Struct.map(Schema.mutableKey));

export const connectLinkSchema = Schema.Struct({
  v: Schema.Literal(1),
  token: Schema.optional(Schema.String.check(Schema.isMinLength(24), Schema.isMaxLength(200))),
  label: Schema.optional(NonEmptyString),
  environmentId: Schema.optional(NonEmptyString),
  origins: Schema.Array(UrlString).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
}).mapFields(Struct.map(Schema.mutableKey));

export const pairingTokenSchema = Schema.Struct({
  id: idSchema,
  label: Schema.NullOr(Schema.String),
  tokenLastFour: Schema.String,
  deviceName: Schema.NullOr(Schema.String),
  expiresAt: isoDateTimeSchema,
  consumedAt: Schema.NullOr(isoDateTimeSchema),
  revokedAt: Schema.NullOr(isoDateTimeSchema),
  createdByUserId: Schema.String,
  createdAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createPairingTokenInputSchema = Schema.Struct({
  label: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120))),
  ttlMinutes: withFieldDefault(
    Schema.Finite.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(60),
    ),
    () => 10,
  ),
}).mapFields(Struct.map(Schema.mutableKey));

export const createPairingTokenOutputSchema = Schema.Struct({
  pairingToken: pairingTokenSchema,
  token: Schema.String.check(Schema.isMinLength(24)),
  environmentId: Schema.optional(NonEmptyString),
  connectRoutes: Schema.optional(Schema.Array(connectRouteSchema).pipe(Schema.mutable)),
}).mapFields(Struct.map(Schema.mutableKey));

export const pairingTokenListOutputSchema = Schema.Struct({
  pairingTokens: Schema.Array(pairingTokenSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export const consumePairingTokenInputSchema = Schema.Struct({
  token: Schema.String.check(Schema.isMinLength(24), Schema.isMaxLength(200)),
  deviceName: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
}).mapFields(Struct.map(Schema.mutableKey));

export const consumePairingTokenOutputSchema = Schema.Struct({
  ok: Schema.Literal(true),
  tokenId: idSchema,
  message: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));

export type ConnectRouteProvider = Schema.Schema.Type<typeof connectRouteProviderSchema>;
export type ConnectRoute = Schema.Schema.Type<typeof connectRouteSchema>;
export type ConnectBundle = Omit<typeof connectLinkSchema.Type, "origins"> & {
  readonly endpoints: readonly ConnectRoute[];
};
export type PairingToken = Schema.Schema.Type<typeof pairingTokenSchema>;
export type CreatePairingTokenInput = Schema.Schema.Type<typeof createPairingTokenInputSchema>;
export type ConsumePairingTokenInput = Schema.Schema.Type<typeof consumePairingTokenInputSchema>;
