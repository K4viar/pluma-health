import { UuidString } from "./schema";
import { Data, Schema } from "effect";
import { pinCodeSchema, userSessionSchema } from "./auth";
import { roleSchema } from "./permissions";

export const VaultInactivityTimeoutSchema = Schema.NullOr(Schema.Literals([5, 15, 30]));
export type VaultInactivityTimeout = Schema.Schema.Type<typeof VaultInactivityTimeoutSchema>;

export const VaultPublicProfileSchema = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  initials: Schema.String,
  role: roleSchema,
  hasPin: Schema.Boolean,
  pinLocked: Schema.Boolean,
  pinAttemptsRemaining: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: 5 }),
  ),
});
export type VaultPublicProfile = Schema.Schema.Type<typeof VaultPublicProfileSchema>;

export const VaultMethodsSchema = Schema.Struct({
  masterPassword: Schema.Boolean,
  recoveryKey: Schema.Boolean,
  osKeyring: Schema.Boolean,
  osKeyringAvailable: Schema.Boolean,
  osKeyringUnavailableReason: Schema.NullOr(Schema.String),
});
export type VaultMethods = Schema.Schema.Type<typeof VaultMethodsSchema>;

export const VaultPassphraseInputSchema = Schema.Struct({
  passphrase: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(1024)),
});

export const VaultCreateProfileInputSchema = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(120)),
  crm: Schema.optional(Schema.NullOr(Schema.Trim.check(Schema.isMaxLength(120)))),
  specialty: Schema.optional(Schema.NullOr(Schema.Trim.check(Schema.isMaxLength(120)))),
  email: Schema.optional(
    Schema.String.check(
      Schema.isMaxLength(254),
      Schema.makeFilter((value) => value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)),
    ),
  ),
  password: Schema.optional(Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(128))),
  pin: Schema.optional(pinCodeSchema),
});
export type VaultCreateProfileInput = Schema.Schema.Type<typeof VaultCreateProfileInputSchema>;

export const VaultCreateInputSchema = Schema.Struct({
  masterPassword: Schema.optional(
    Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(1024)),
  ),
  passphrase: Schema.optional(
    Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(1024)),
  ),
  profile: Schema.optional(VaultCreateProfileInputSchema),
  enableOsUnlock: Schema.optional(Schema.Boolean),
  inactivityTimeoutMinutes: Schema.optional(VaultInactivityTimeoutSchema),
  exposeProfilesOnLan: Schema.optional(Schema.Boolean),
});
export type VaultCreateInput = Schema.Schema.Type<typeof VaultCreateInputSchema>;

export const VaultUnlockMasterInputSchema = Schema.Struct({
  password: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024))),
  passphrase: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024))),
});
export type VaultUnlockMasterInput = Schema.Schema.Type<typeof VaultUnlockMasterInputSchema>;

export const VaultUnlockRecoveryInputSchema = Schema.Struct({
  recoveryKey: Schema.Trim.check(Schema.isMinLength(16), Schema.isMaxLength(128)),
  newMasterPassword: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(1024)),
});
export type VaultUnlockRecoveryInput = Schema.Schema.Type<typeof VaultUnlockRecoveryInputSchema>;

export const VaultRecoveryChangeInputSchema = Schema.Struct({
  currentPassphrase: VaultPassphraseInputSchema.fields.passphrase,
  newPassphrase: VaultPassphraseInputSchema.fields.passphrase,
});

export const VaultRotateMasterInputSchema = Schema.Struct({
  currentPassword: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(1024)),
  newPassword: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(1024)),
});

export const VaultSetOsUnlockInputSchema = Schema.Struct({
  currentPassword: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(1024)),
  enabled: Schema.Boolean,
});

export const VaultRegenerateRecoveryInputSchema = Schema.Struct({
  currentPassword: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(1024)),
});

export const VaultSecuritySettingsInputSchema = Schema.Struct({
  inactivityTimeoutMinutes: Schema.optional(VaultInactivityTimeoutSchema),
  exposeProfilesOnLan: Schema.optional(Schema.Boolean),
});
export type VaultSecuritySettingsInput = Schema.Schema.Type<
  typeof VaultSecuritySettingsInputSchema
>;

export const VaultRecoveryKeyOutputSchema = Schema.Struct({
  recoveryKey: Schema.String,
});

export const VaultStatusSchema = Schema.Union([
  Schema.Struct({
    managed: Schema.optional(Schema.Boolean),
    state: Schema.Literal("restoring"),
    vaultId: UuidString,
  }),
  Schema.Struct({
    managed: Schema.optional(Schema.Boolean),
    state: Schema.Literal("uninitialized"),
    initialized: Schema.Literal(false),
    methods: VaultMethodsSchema,
    publicProfiles: Schema.Array(VaultPublicProfileSchema),
    inactivityTimeoutMinutes: VaultInactivityTimeoutSchema,
    exposeProfilesOnLan: Schema.Boolean,
  }),
  Schema.Struct({
    managed: Schema.optional(Schema.Boolean),
    state: Schema.Literal("locked"),
    initialized: Schema.Boolean,
    vaultId: Schema.NullOr(UuidString),
    metaMissing: Schema.Boolean,
    manuallyLocked: Schema.Boolean,
    methods: VaultMethodsSchema,
    publicProfiles: Schema.Array(VaultPublicProfileSchema),
    inactivityTimeoutMinutes: VaultInactivityTimeoutSchema,
    exposeProfilesOnLan: Schema.Boolean,
  }),
  Schema.Struct({
    managed: Schema.optional(Schema.Boolean),
    state: Schema.Literal("unlocked"),
    vaultId: UuidString,
    methods: VaultMethodsSchema,
    publicProfiles: Schema.Array(VaultPublicProfileSchema),
    inactivityTimeoutMinutes: VaultInactivityTimeoutSchema,
    exposeProfilesOnLan: Schema.Boolean,
  }),
]);
export type VaultStatus = Schema.Schema.Type<typeof VaultStatusSchema>;

export const VaultCreateOutputSchema = Schema.Struct({
  status: VaultStatusSchema,
  recoveryKey: Schema.String,
  user: Schema.optional(Schema.NullOr(userSessionSchema)),
});
export type VaultCreateOutput = Schema.Schema.Type<typeof VaultCreateOutputSchema>;

export class VaultLifecycleError extends Data.TaggedError("VaultLifecycleError")<{
  code:
    | "locked"
    | "restoring"
    | "already-unlocked"
    | "unavailable"
    | "disposed"
    | "meta-missing"
    | "invalid-credentials"
    | "os-keyring-unavailable";
  message: string;
}> {}
