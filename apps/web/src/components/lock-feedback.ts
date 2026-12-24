/** Mensagem de falha ao bloquear sessão/trancar cofre (A-06). */
export function lockErrorMessage(kind: "session" | "vault"): string {
  return kind === "vault"
    ? "Não foi possível trancar o cofre. Ele continua aberto — tente novamente."
    : "Não foi possível bloquear a sessão. Ela continua ativa — tente novamente.";
}
