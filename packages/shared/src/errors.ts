export class AppError extends Error {
  public readonly status: number;

  public constructor(message: string, status = 400) {
    super(message);
    this.name = "AppError";
    this.status = status;
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return "Unknown error";
}

const networkErrorPattern =
  /^(?:Failed to fetch|Network request failed|Load failed|fetch failed|The Internet connection appears to be offline)/iu;
const parseErrorPattern = /^(?:JSON Parse error|Unexpected token|Unexpected end of JSON)/iu;
const rawSchemaPattern =
  /^(?:Expected |Missing key\b|Invalid (?:type|input)\b|Unexpected (?:key|property)\b|Excess property\b|is missing$)/iu;

export function formatUserError(
  error: unknown,
  fallback = "Não foi possível concluir a operação.",
): string {
  if (!(error instanceof Error)) return fallback;
  const firstLine = error.message
    .split(/\r?\n/u)[0]
    ?.replace(/\s+at\s+\[.*$/u, "")
    .trim();
  if (!firstLine) return fallback;
  if (error.name === "AbortError" || /^The operation was aborted/iu.test(firstLine)) {
    return "Operação cancelada.";
  }
  if (networkErrorPattern.test(firstLine)) {
    return "Não foi possível conectar ao servidor. Verifique a rede e tente novamente.";
  }
  if (parseErrorPattern.test(firstLine)) {
    return "Resposta inválida do servidor.";
  }
  if (rawSchemaPattern.test(firstLine) || /\bis missing$/u.test(firstLine)) {
    return fallback;
  }
  return firstLine;
}
