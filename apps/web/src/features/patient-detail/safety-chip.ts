import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";

export type SafetyChipAppearance = "plain" | "alert" | "neutral";

/**
 * Aparência dos chips de segurança do cabeçalho (B-11): estado vazio é
 * texto comum, sem selo nem cor de alerta — o negativo clínico explícito
 * ("Alergias: sem registro") permanece, mas não treina o olho a ignorar
 * vermelho/âmbar. Alergia/alerta ativos mantêm destaque; problemas e
 * medicamentos ativos são texto neutro.
 */
export function safetyChipAppearance(
  category: PatientSafetyEntry["category"],
  activeCount: number,
): SafetyChipAppearance {
  if (activeCount === 0) return "plain";
  if (category === "allergy" || category === "alert") return "alert";
  return "neutral";
}
