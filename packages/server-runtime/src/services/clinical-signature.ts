import type { UserSession } from "@pluma/contracts/auth";

const roleLabels: Record<UserSession["role"], string> = {
  admin: "Administrador",
  clinician: "Clínico",
  reception: "Recepção",
  viewer: "Visualizador",
};

function formatSignatureTimestamp(timestamp: string): string {
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return timestamp;
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(parsed);
}

export function makeSymbolicSignature(
  actor: Pick<UserSession, "name" | "role">,
  timestamp: string,
): string {
  const roleLabel = roleLabels[actor.role] ?? actor.role;
  const formattedTime = formatSignatureTimestamp(timestamp);
  return `Assinado eletronicamente por ${actor.name} (${roleLabel}) em ${formattedTime}. Assinatura simbólica, sem validade ICP-Brasil.`;
}
