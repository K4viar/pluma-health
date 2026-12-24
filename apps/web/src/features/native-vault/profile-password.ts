/**
 * No onboarding, a senha mestra também vira a senha do perfil inicial
 * (avisado na tela). A senha de perfil aceita no máximo 128 caracteres,
 * então o onboarding limita a mestra a esse tamanho em vez de truncar
 * silenciosamente uma senha maior.
 */
export const onboardingMasterPasswordMaxLength = 128;

export function profilePasswordFromMaster(masterPassword: string): string {
  if (masterPassword.length > onboardingMasterPasswordMaxLength) {
    throw new Error(
      `A senha mestra do onboarding pode ter no máximo ${onboardingMasterPasswordMaxLength} caracteres, pois ela também será a senha do seu perfil.`,
    );
  }
  return masterPassword;
}
