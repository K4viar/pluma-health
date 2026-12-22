export { VaultCryptoError, canonicalBytes } from "./encoding";
export {
  newKey,
  seal,
  open,
  parseEnvelope,
  deriveSubkey,
  blindIndex,
  hashEnvelope,
} from "./envelope";
export type { EncryptedEnvelope, KeyPurpose } from "./envelope";
export {
  createRecovery,
  unlockRecovery,
  rewrapRecovery,
  wrapPatientKey,
  unwrapPatientKey,
  unwrapPatientKeyWithKey,
} from "./keys";
export type { RecoveryEnvelope, RecoveryKdf, PatientKeyHeader, WrappedPatientKey } from "./keys";
export {
  createDeviceSigner,
  createDeviceVerifier,
  decodeDeviceSignature,
  deviceSignatureBytes,
  devicePublicKeyLength,
  generateDeviceKeys,
  signBytes,
  verifyBytes,
} from "./signing";
export { formatRecoveryKey, generateRecoveryKey, normalizeRecoveryKey } from "./recovery-key";
export {
  parseArgon2Kdf,
  wrapKeyWithPassword,
  unwrapKeyWithPassword,
  wrapKeyWithSecretKey,
  unwrapKeyWithSecretKey,
  hashPasswordOrPin,
  verifyPasswordOrPin,
} from "./envelopes";
export type {
  Argon2KdfParams,
  PasswordKeyEnvelope,
  RawKeyEnvelope,
  StoredSecretHash,
  SecretValidationBounds,
} from "./envelopes";

export {
  createTimestampRequest,
  verifyTimestampResponse,
  requestTimestamp,
} from "./trusted-timestamp";
