/**
 * User-facing message for auth/vault failures. Server and runtime errors can
 * be technical or in English; only messages that already read as pt-BR
 * guidance pass through, everything else maps to a fact plus a next action.
 * The raw message stays available in logs/support, never as the only copy.
 */
const portugueseGuidance =
  /(não|senha|perfil|tentativa|inválid|bloquead|expir|cofre|chave|conexão|servidor|tente|verifique|selecione|aguarde|recupera)/iu;
const technicalLeak =
  /(undefined|null|stack|exception|econn|enoent|http \d{3}|status \d{3}|\bat \w+\s*\(|error:)/iu;

export function authErrorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message.trim() : "";
  const message = raw.toLowerCase();
  if (!raw) return fallback;
  if (
    message.includes("locked") ||
    message.includes("too many") ||
    message.includes("rate limit")
  ) {
    return "Acesso temporariamente bloqueado após várias tentativas. Aguarde e tente novamente.";
  }
  if (message.includes("already") || message.includes("already configured")) {
    return "A configuração inicial já foi concluída. Selecione um perfil existente.";
  }
  if (message.includes("expired") || message.includes("expirado")) {
    return "O token expirou. Gere um novo token no computador principal.";
  }
  if (
    message.includes("network") ||
    message.includes("fetch") ||
    message.includes("failed to connect") ||
    message.includes("econnrefused")
  ) {
    return "Sem conexão com o servidor local. Verifique o endereço e tente novamente.";
  }
  if (
    message.includes("invalid password") ||
    message.includes("incorrect password") ||
    message.includes("invalid credentials") ||
    message.includes("unauthorized") ||
    message.includes("wrong password") ||
    message.includes("invalid pin")
  ) {
    return "Credenciais inválidas. Confira a senha ou o PIN e tente novamente.";
  }
  if (
    message.includes("invalid recovery") ||
    message.includes("recovery key") ||
    message.includes("decrypt") ||
    message.includes("unwrap")
  ) {
    return "Não foi possível abrir o cofre com os dados informados. Confira a senha ou a chave de recuperação e tente novamente.";
  }
  if (message.includes("timeout") || message.includes("timed out") || message.includes("abort")) {
    return "A operação demorou demais e foi interrompida. Tente novamente.";
  }
  if (
    message.includes("internal server") ||
    message.includes("server error") ||
    message.includes("unexpected")
  ) {
    return "O servidor local encontrou um erro. Tente novamente; se persistir, reinicie o Pluma Health neste computador.";
  }
  if (portugueseGuidance.test(raw) && !technicalLeak.test(raw)) return raw;
  return fallback;
}
