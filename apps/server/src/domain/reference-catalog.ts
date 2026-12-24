export const source =
  "Catálogo local MVP, não substitui CID-10/bulário oficial nem revisão clínica profissional.";
export const cidReferences = [
  { code: "I10", description: "Hipertensão essencial primária" },
  { code: "E11", description: "Diabetes mellitus não-insulino-dependente" },
  { code: "J06.9", description: "Infecção aguda das vias aéreas superiores não especificada" },
  { code: "M54.5", description: "Dor lombar baixa" },
  { code: "N39.0", description: "Infecção do trato urinário de localização não especificada" },
  { code: "F41.1", description: "Ansiedade generalizada" },
  { code: "K21.9", description: "Doença de refluxo gastroesofágico sem esofagite" },
] as const;
export function filterReferences<T extends Record<string, string>>(
  items: readonly T[],
  search: string,
): T[] {
  const term = normalize(search);
  return items.filter((item) =>
    Object.values(item).some((value) => normalize(value).includes(term)),
  );
}
function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}
