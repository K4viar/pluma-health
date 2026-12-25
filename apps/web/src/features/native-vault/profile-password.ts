/**
 * Onboarding asks for two distinct secrets: the vault master password
 * (unlocks the encrypted vault) and the initial profile password (signs
 * in to the chart). The create contract already carries them separately
 * (`masterPassword` 12-1024, `profile.password` 8-128 in
 * `@pluma/contracts/vault`) and the server hashes/wraps them
 * independently, so existing vaults and profiles are untouched. The
 * equality check keeps the separation real instead of nominal: one
 * leaked secret must not open both doors.
 */
export const onboardingMasterPasswordMinLength = 12;
export const onboardingMasterPasswordMaxLength = 1024;
export const onboardingProfilePasswordMinLength = 8;
export const onboardingProfilePasswordMaxLength = 128;

export type OnboardingPasswordIssues = {
  masterTooShort: boolean;
  masterTooLong: boolean;
  masterConfirmationMismatch: boolean;
  profileTooShort: boolean;
  profileTooLong: boolean;
  profileConfirmationMismatch: boolean;
  /** Profile password equals the master password. */
  sameAsMaster: boolean;
  valid: boolean;
};

export function onboardingPasswordIssues({
  masterPassword,
  masterConfirmation,
  profilePassword,
  profileConfirmation,
}: {
  masterPassword: string;
  masterConfirmation: string;
  profilePassword: string;
  profileConfirmation: string;
}): OnboardingPasswordIssues {
  const issues = {
    masterTooShort: masterPassword.length < onboardingMasterPasswordMinLength,
    masterTooLong: masterPassword.length > onboardingMasterPasswordMaxLength,
    masterConfirmationMismatch:
      masterConfirmation.length > 0 && masterPassword !== masterConfirmation,
    profileTooShort: profilePassword.length < onboardingProfilePasswordMinLength,
    profileTooLong: profilePassword.length > onboardingProfilePasswordMaxLength,
    profileConfirmationMismatch:
      profileConfirmation.length > 0 && profilePassword !== profileConfirmation,
    sameAsMaster: profilePassword.length > 0 && profilePassword === masterPassword,
  };
  return {
    ...issues,
    valid:
      !issues.masterTooShort &&
      !issues.masterTooLong &&
      masterPassword === masterConfirmation &&
      !issues.profileTooShort &&
      !issues.profileTooLong &&
      profilePassword === profileConfirmation &&
      !issues.sameAsMaster,
  };
}
