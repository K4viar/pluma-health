export type LoadState = "error" | "loading" | "empty" | "ready";

/**
 * Estado único de carregamento (regra #10 da auditoria de UI): erro nunca
 * se disfarça de "carregando" nem de vazio. Erro vence loading, que vence
 * vazio — só há vazio depois de uma resposta bem-sucedida sem itens.
 */
export function resolveLoadState(input: {
  isError: boolean;
  isPending: boolean;
  isEmpty?: boolean;
}): LoadState {
  if (input.isError) return "error";
  if (input.isPending) return "loading";
  if (input.isEmpty) return "empty";
  return "ready";
}
