/** Strip Unicode combining diacritical marks after NFD decomposition. */
export function stripDiacritics(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "");
}

/** Strip diacritics and lowercase in Brazilian Portuguese for accent-insensitive matching. */
export function foldPtBr(value: string): string {
  return stripDiacritics(value).toLocaleLowerCase("pt-BR");
}
