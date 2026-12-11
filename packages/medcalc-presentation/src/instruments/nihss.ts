import type { NihssAssessmentInput } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/schema";
import type { NihssScore } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/types";

export type NihssAssessment = Omit<NihssAssessmentInput, "untestableJustification">;

export const NIHSS_SECTIONS = [
  {
    title: "Seção 1 — Consciência e Olhar",
    items: [
      {
        id: "item1a",
        label: "1a. Nível de Consciência",
        options: [
          { value: 0, label: "0 - Alerta" },
          { value: 1, label: "1 - Sonolento" },
          { value: 2, label: "2 - Estuporoso" },
          { value: 3, label: "3 - Coma" },
        ],
      },
      {
        id: "item1b",
        label: "1b. Perguntas (Mês e Idade)",
        options: [
          { value: 0, label: "0 - Ambas corretas" },
          { value: 1, label: "1 - Uma correta" },
          { value: 2, label: "2 - Nenhuma correta" },
        ],
      },
      {
        id: "item1c",
        label: "1c. Comandos (Abrir/fechar olhos e mão)",
        options: [
          { value: 0, label: "0 - Ambos corretos" },
          { value: 1, label: "1 - Um correto" },
          { value: 2, label: "2 - Nenhum correto" },
        ],
      },
      {
        id: "item2",
        label: "2. Melhor olhar conjugado",
        options: [
          { value: 0, label: "0 - Normal" },
          { value: 1, label: "1 - Paralisia parcial do olhar" },
          { value: 2, label: "2 - Desvio forçado" },
        ],
      },
      {
        id: "item3",
        label: "3. Campos visuais",
        options: [
          { value: 0, label: "0 - Sem perda visual" },
          { value: 1, label: "1 - Hemianopsia parcial" },
          { value: 2, label: "2 - Hemianopsia completa" },
          { value: 3, label: "3 - Hemianopsia bilateral" },
        ],
      },
      {
        id: "item4",
        label: "4. Paralisia facial",
        options: [
          { value: 0, label: "0 - Movimento normal" },
          { value: 1, label: "1 - Paralisia leve" },
          { value: 2, label: "2 - Paralisia parcial" },
          { value: 3, label: "3 - Paralisia completa" },
        ],
      },
    ],
  },
  {
    title: "Seção 2 — Motor",
    items: [
      {
        id: "item5a",
        label: "5a. Braço esquerdo",
        options: [
          { value: 0, label: "0 - Mantém 90°/45° por 10 s, sem queda" },
          { value: 1, label: "1 - Deriva antes de 10 s, sem tocar o apoio" },
          {
            value: 2,
            label: "2 - Cai ao apoio antes de 10 s, com algum esforço contra a gravidade",
          },
          { value: 3, label: "3 - Cai imediatamente, sem esforço contra a gravidade" },
          { value: 4, label: "4 - Sem movimento" },
          { value: "UNTESTABLE", label: "NT - Amputação ou fusão articular no ombro; justificar" },
        ],
      },
      {
        id: "item5b",
        label: "5b. Braço direito",
        options: [
          { value: 0, label: "0 - Mantém 90°/45° por 10 s, sem queda" },
          { value: 1, label: "1 - Deriva antes de 10 s, sem tocar o apoio" },
          {
            value: 2,
            label: "2 - Cai ao apoio antes de 10 s, com algum esforço contra a gravidade",
          },
          { value: 3, label: "3 - Cai imediatamente, sem esforço contra a gravidade" },
          { value: 4, label: "4 - Sem movimento" },
          { value: "UNTESTABLE", label: "NT - Amputação ou fusão articular no ombro; justificar" },
        ],
      },
      {
        id: "item6a",
        label: "6a. Perna esquerda",
        options: [
          { value: 0, label: "0 - Mantém 30° por 5 s, sem queda" },
          { value: 1, label: "1 - Deriva antes de 5 s, sem tocar o apoio" },
          {
            value: 2,
            label: "2 - Cai ao apoio antes de 5 s, com algum esforço contra a gravidade",
          },
          { value: 3, label: "3 - Cai imediatamente, sem esforço contra a gravidade" },
          { value: 4, label: "4 - Sem movimento" },
          {
            value: "UNTESTABLE",
            label: "NT - Amputação ou fusão articular no quadril; justificar",
          },
        ],
      },
      {
        id: "item6b",
        label: "6b. Perna direita",
        options: [
          { value: 0, label: "0 - Mantém 30° por 5 s, sem queda" },
          { value: 1, label: "1 - Deriva antes de 5 s, sem tocar o apoio" },
          {
            value: 2,
            label: "2 - Cai ao apoio antes de 5 s, com algum esforço contra a gravidade",
          },
          { value: 3, label: "3 - Cai imediatamente, sem esforço contra a gravidade" },
          { value: 4, label: "4 - Sem movimento" },
          {
            value: "UNTESTABLE",
            label: "NT - Amputação ou fusão articular no quadril; justificar",
          },
        ],
      },
      {
        id: "item7",
        label: "7. Ataxia",
        options: [
          { value: 0, label: "0 - Ausente" },
          { value: 1, label: "1 - Presente em um membro" },
          { value: 2, label: "2 - Presente em dois membros" },
          { value: "UNTESTABLE", label: "NT - Apenas amputação/fusão articular; justificar" },
        ],
      },
    ],
  },
  {
    title: "Seção 3 — Linguagem e Sensório",
    items: [
      {
        id: "item8",
        label: "8. Sensibilidade",
        options: [
          { value: 0, label: "0 - Normal" },
          { value: 1, label: "1 - Perda leve a moderada" },
          { value: 2, label: "2 - Perda grave a total" },
        ],
      },
      {
        id: "item9",
        label: "9. Melhor linguagem",
        options: [
          { value: 0, label: "0 - Normal" },
          { value: 1, label: "1 - Afasia leve a moderada" },
          { value: 2, label: "2 - Afasia grave" },
          { value: 3, label: "3 - Global / Mutismo" },
        ],
      },
      {
        id: "item10",
        label: "10. Disartria",
        options: [
          { value: 0, label: "0 - Normal" },
          { value: 1, label: "1 - Leve a moderada" },
          { value: 2, label: "2 - Grave" },
          { value: "UNTESTABLE", label: "NT - Intubação/barreira física; justificar" },
        ],
      },
      {
        id: "item11",
        label: "11. Extinção / desatenção",
        options: [
          { value: 0, label: "0 - Sem anormalidade" },
          { value: 1, label: "1 - Inatenção visual, tátil, auditiva, espacial ou pessoal" },
          { value: 2, label: "2 - Heminegligência profunda" },
        ],
      },
    ],
  },
] satisfies {
  title: string;
  items: {
    id: keyof NihssAssessment;
    label: string;
    options: { value: NihssScore; label: string }[];
  }[];
}[];
