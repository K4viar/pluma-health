import { professionalDocumentProfileSchema } from "./clinical/document-identity";
import { Struct, Schema } from "effect";
import { ActorIdString, UrlString } from "./schema";
import { isoDateTimeSchema } from "./shared";
import { roleSchema } from "./permissions";

export const pinCodeSchema = Schema.String.check(Schema.isPattern(/^\d{4,6}$/u));

const optionalEmailSchema = Schema.String.check(
  Schema.isMaxLength(254),
  Schema.makeFilter((value) => value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)),
);

const optionalProfileText = Schema.NullOr(Schema.Trim.check(Schema.isMaxLength(120)));

export const userSessionSchema = Schema.Struct({
  professionalDocumentProfile: Schema.optionalKey(Schema.NullOr(professionalDocumentProfileSchema)),
  documentProfileRevision: Schema.optionalKey(Schema.NonEmptyString),
  id: Schema.String,
  name: Schema.String,
  email: optionalEmailSchema,
  crm: optionalProfileText,
  specialty: optionalProfileText,
  role: roleSchema,
  hasPin: Schema.Boolean,
  pinLocked: Schema.Boolean,
  pinAttemptsRemaining: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: 5 }),
  ),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const publicAuthProfileSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  crm: optionalProfileText,
  specialty: optionalProfileText,
  role: roleSchema,
  hasPin: Schema.Boolean,
  pinLocked: Schema.Boolean,
  pinAttemptsRemaining: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: 5 }),
  ),
}).mapFields(Struct.map(Schema.mutableKey));

export const publicAuthProfileListSchema = Schema.Struct({
  profiles: Schema.Array(publicAuthProfileSchema).pipe(Schema.mutable),
  profileSelectorEnabled: Schema.Boolean,
}).mapFields(Struct.map(Schema.mutableKey));

export const sessionStatusSchema = Schema.Struct({
  authenticated: Schema.Boolean,
  user: Schema.NullOr(userSessionSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export const setupStatusSchema = Schema.Struct({
  needsSetup: Schema.Boolean,
}).mapFields(Struct.map(Schema.mutableKey));

export const setupAdminInputSchema = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(120)),
  email: Schema.optional(optionalEmailSchema),
  crm: Schema.optional(optionalProfileText),
  specialty: Schema.optional(optionalProfileText),
  password: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(128)),
  pin: Schema.optional(pinCodeSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export const createUserInputSchema = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(120)),
  email: Schema.optional(optionalEmailSchema),
  crm: Schema.optional(optionalProfileText),
  specialty: Schema.optional(optionalProfileText),
  password: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(128)),
  pin: Schema.optional(pinCodeSchema),
  role: roleSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const updateUserRoleInputSchema = Schema.Struct({
  role: roleSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const updateMyProfileInputSchema = Schema.Struct({
  professionalDocumentProfile: Schema.optionalKey(Schema.NullOr(professionalDocumentProfileSchema)),
  name: Schema.optional(Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(120))),
  crm: Schema.optional(optionalProfileText),
  specialty: Schema.optional(optionalProfileText),
}).mapFields(Struct.map(Schema.mutableKey));

export const signInWithPinInputSchema = Schema.Struct({
  userId: ActorIdString,
  pin: pinCodeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const signInWithPasswordInputSchema = Schema.Struct({
  userId: Schema.optional(ActorIdString),
  email: Schema.optional(optionalEmailSchema),
  identifier: Schema.optional(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(254))),
  password: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
}).mapFields(Struct.map(Schema.mutableKey));

export const changePasswordInputSchema = Schema.Struct({
  currentPassword: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  newPassword: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(128)),
  revokeOtherSessions: Schema.optional(Schema.Boolean),
}).mapFields(Struct.map(Schema.mutableKey));

export const setUserPinInputSchema = Schema.Struct({
  currentPassword: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  pin: pinCodeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const removeUserPinInputSchema = Schema.Struct({
  currentPassword: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
}).mapFields(Struct.map(Schema.mutableKey));

export const resetUserPasswordInputSchema = Schema.Struct({
  newPassword: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(128)),
  reason: Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
  clearPinLock: Schema.optional(Schema.Boolean),
}).mapFields(Struct.map(Schema.mutableKey));

export const userListOutputSchema = Schema.Struct({
  users: Schema.Array(userSessionSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

const sessionListItemSchema = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  expiresAt: isoDateTimeSchema,
  ipAddress: Schema.NullOr(Schema.String),
  userAgent: Schema.NullOr(Schema.String),
  createdAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const sessionListOutputSchema = Schema.Struct({
  sessions: Schema.Array(sessionListItemSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type UserSession = Schema.Schema.Type<typeof userSessionSchema>;
const base64UrlToken43Schema = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));

export const googleHandoffClientSchema = Schema.Literals(["desktop", "android"]);

export const googleHandoffStartInputSchema = Schema.Struct({
  challenge: base64UrlToken43Schema,
  client: googleHandoffClientSchema,
});

export const googleHandoffStartOutputSchema = Schema.Struct({
  handoffId: base64UrlToken43Schema,
  authorizeUrl: UrlString,
  expiresAt: isoDateTimeSchema,
});

export const googleHandoffExchangeInputSchema = Schema.Struct({
  handoffId: base64UrlToken43Schema,
  verifier: base64UrlToken43Schema,
});

export const googleHandoffExchangeOutputSchema = Schema.Struct({
  status: Schema.Literals(["pending", "authenticated", "failed"]),
});

export const googleHandoffCancelOutputSchema = Schema.Struct({
  ok: Schema.Literal(true),
});

export type PublicAuthProfile = Schema.Schema.Type<typeof publicAuthProfileSchema>;
export type SessionStatus = Schema.Schema.Type<typeof sessionStatusSchema>;
export type SetupAdminInput = Schema.Schema.Type<typeof setupAdminInputSchema>;
export type CreateUserInput = Schema.Schema.Type<typeof createUserInputSchema>;
export type UpdateUserRoleInput = Schema.Schema.Type<typeof updateUserRoleInputSchema>;
export type UpdateMyProfileInput = Schema.Schema.Type<typeof updateMyProfileInputSchema>;
export type SignInWithPinInput = Schema.Schema.Type<typeof signInWithPinInputSchema>;
export type SignInWithPasswordInput = Schema.Schema.Type<typeof signInWithPasswordInputSchema>;
export type ChangePasswordInput = Schema.Schema.Type<typeof changePasswordInputSchema>;
export type SetUserPinInput = Schema.Schema.Type<typeof setUserPinInputSchema>;
export type RemoveUserPinInput = Schema.Schema.Type<typeof removeUserPinInputSchema>;
export type ResetUserPasswordInput = Schema.Schema.Type<typeof resetUserPasswordInputSchema>;
