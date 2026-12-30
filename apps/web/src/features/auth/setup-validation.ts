/** PIN rápido é opcional; quando informado, são 4 a 6 dígitos numéricos. */
export function isValidOptionalPin(pin: string): boolean {
  return pin.length === 0 || /^\d{4,6}$/u.test(pin);
}

export function setupPasswordsMatch(password: string, confirmation: string): boolean {
  return password === confirmation;
}
