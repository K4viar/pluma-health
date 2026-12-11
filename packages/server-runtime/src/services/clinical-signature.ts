import type { UserSession } from "@pluma/contracts/auth";

export function makeSymbolicSignature(
  actor: Pick<UserSession, "name" | "role">,
  timestamp: string,
): string {
  return `Assinado eletronicamente por ${actor.name} (${actor.role}) em ${timestamp}. Assinatura simbólica do MVP, sem validade ICP-Brasil.`;
}
