export async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    throw new Error("Não foi possível copiar. Selecione e copie o texto manualmente.");
  }
}
