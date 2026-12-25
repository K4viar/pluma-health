import { stableJsonStringify } from "@pluma/shared/json";
import type { DocumentTemplate } from "@pluma/contracts/clinical/library";
import type { PurposeTemplateKind } from "@pluma/contracts/clinical/document-purpose-fields";

const catalog: ReadonlyArray<{
  key: number;
  purpose?: PurposeTemplateKind;
  id?: string;
  title: string;
  category: string;
  specialty: string;
  description: string;
  headings: string[];
}> = [
  {
    key: 1,
    title: "SOAP",
    category: "Evolução",
    specialty: "Geral",
    description: "Registra o relato, os achados objetivos, a avaliação e o plano.",
    headings: ["Subjetivo", "Objetivo", "Avaliação", "Plano"],
  },
  {
    key: 2,
    title: "Anamnese padrão",
    category: "Anamnese",
    specialty: "Geral",
    description: "Roteiro geral para caracterizar a queixa e levantar antecedentes.",
    headings: [
      "Queixa principal e duração",
      "História da doença atual",
      "Antecedentes pessoais e familiares",
      "Medicamentos e alergias",
      "Hábitos e contexto social",
      "Revisão de sistemas",
      "Exame físico",
      "Avaliação e plano",
    ],
  },
  {
    key: 3,
    id: "22222222-2222-4222-8222-222222222222",
    title: "Primeira consulta - Clínica Médica",
    category: "Anamnese",
    specialty: "Clínica Médica",
    description: "Avaliação inicial com história, antecedentes e plano de seguimento.",
    headings: [
      "Motivo da consulta",
      "História clínica",
      "Antecedentes / medicamentos / alergias",
      "Exame físico",
      "Avaliação e plano",
    ],
  },
  {
    key: 4,
    id: "11111111-1111-4111-8111-111111111111",
    title: "Retorno - Clínica Médica",
    category: "Evolução",
    specialty: "Clínica Médica",
    description: "Revisão da evolução clínica e das condutas em andamento.",
    headings: [
      "Queixa principal",
      "HDA / evolução",
      "Exame físico",
      "Hipóteses diagnósticas",
      "Conduta",
    ],
  },
  {
    key: 5,
    title: "Consulta de retorno",
    category: "Evolução",
    specialty: "Geral",
    description: "Reavalia sintomas, exames, resposta ao tratamento e pendências.",
    headings: [
      "Motivo do retorno",
      "Evolução desde a última consulta",
      "Adesão e efeitos adversos",
      "Resultados revisados",
      "Achados do exame",
      "Plano e próximo contato",
    ],
  },
  {
    key: 6,
    title: "Atestado Médico",
    category: "Documento",
    specialty: "Geral",
    description:
      "Campos para registrar a finalidade e o período de afastamento definido na consulta.",
    headings: [
      "Identificação da pessoa atendida",
      "Data do atendimento e finalidade",
      "Período de afastamento",
      "Local, data e identificação profissional",
    ],
  },
  {
    key: 7,
    title: "Encaminhamento Médico",
    category: "Documento",
    specialty: "Geral",
    description: "Comunica a pergunta clínica, os achados e a prioridade ao serviço de destino.",
    headings: [
      "Serviço de destino",
      "Motivo e pergunta clínica",
      "Resumo e achados relevantes",
      "Exames e tratamentos realizados",
      "Prioridade e contato",
    ],
  },
  {
    key: 8,
    title: "Avaliação Pré-Anestésica",
    category: "Avaliação",
    specialty: "Anestesiologia",
    description: "Reúne dados da cirurgia, experiências anestésicas e planejamento perioperatório.",
    headings: [
      "Procedimento planejado",
      "Comorbidades e capacidade funcional",
      "Anestesias anteriores e complicações",
      "Medicamentos e alergias",
      "Via aérea e exame físico",
      "Exames revisados e avaliação",
      "Plano perioperatório e orientações",
    ],
  },
  {
    key: 9,
    title: "Cardiologia",
    category: "Anamnese",
    specialty: "Cardiologia",
    description: "Caracteriza sintomas cardiovasculares, capacidade funcional e fatores de risco.",
    headings: [
      "Sintomas e capacidade funcional",
      "Fatores de risco e história familiar",
      "Medicamentos e adesão",
      "Pressão arterial e exame cardiovascular",
      "ECG e exames revisados",
      "Avaliação e seguimento",
    ],
  },
  {
    key: 10,
    title: "Dermatologia",
    category: "Anamnese",
    specialty: "Dermatologia",
    description: "Descreve lesões cutâneas, exposições e tratamentos anteriores.",
    headings: [
      "Início e evolução das lesões",
      "Sintomas, exposições e produtos usados",
      "Antecedentes e tratamentos prévios",
      "Morfologia e distribuição das lesões",
      "Achados complementares",
      "Avaliação e plano",
    ],
  },
  {
    key: 11,
    title: "Endocrinologia",
    category: "Anamnese",
    specialty: "Endocrinologia",
    description: "Organiza sintomas endócrinos, evolução metabólica e acompanhamento laboratorial.",
    headings: [
      "Sintomas e evolução ponderal",
      "História endócrina e familiar",
      "Medicamentos e automonitoramento",
      "Exame físico e medidas",
      "Resultados laboratoriais e de imagem",
      "Avaliação, metas e retorno",
    ],
  },
  {
    key: 12,
    title: "Cirurgia Geral",
    category: "Avaliação",
    specialty: "Cirurgia Geral",
    description: "Documenta a avaliação cirúrgica, os achados e a decisão compartilhada.",
    headings: [
      "Queixa e evolução",
      "Cirurgias prévias e comorbidades",
      "Medicamentos e alergias",
      "Exame direcionado",
      "Exames e indicação clínica",
      "Opções discutidas e planejamento",
    ],
  },
  {
    key: 13,
    title: "Coloproctologia",
    category: "Anamnese",
    specialty: "Coloproctologia",
    description: "Detalha hábito intestinal, sintomas anorretais e histórico de rastreamento.",
    headings: [
      "Hábito intestinal e sintomas",
      "Sangramento, dor e continência",
      "História pessoal e familiar",
      "Rastreamento e exames prévios",
      "Exame direcionado",
      "Avaliação e plano",
    ],
  },
  {
    key: 14,
    title: "Cuidados Paliativos",
    category: "Avaliação",
    specialty: "Cuidados Paliativos",
    description: "Registra carga de sintomas, valores da pessoa e decisões de cuidado.",
    headings: [
      "Contexto clínico e funcionalidade",
      "Sintomas e sofrimento",
      "Preferências e objetivos de cuidado",
      "Rede de apoio e cuidadores",
      "Decisões compartilhadas",
      "Plano de acompanhamento",
    ],
  },
  {
    key: 15,
    title: "Pediatria",
    category: "Anamnese",
    specialty: "Pediatria",
    description: "Documenta história com responsáveis, crescimento, desenvolvimento e vacinação.",
    headings: [
      "Queixa e relato do responsável",
      "História perinatal e antecedentes",
      "Alimentação e sono",
      "Crescimento e desenvolvimento",
      "Vacinação",
      "Exame físico",
      "Orientações e seguimento",
    ],
  },
  {
    key: 16,
    title: "Ginecologia e Obstetrícia",
    category: "Anamnese",
    specialty: "Ginecologia e Obstetrícia",
    description:
      "Reúne história menstrual, ginecológica e obstétrica conforme o motivo da consulta.",
    headings: [
      "Motivo da consulta e sintomas",
      "História menstrual e reprodutiva",
      "Gestações, partos e intercorrências",
      "Contracepção, prevenção e rastreamento",
      "Exame e resultados revisados",
      "Avaliação e plano",
    ],
  },
  {
    key: 17,
    title: "Psiquiatria",
    category: "Anamnese",
    specialty: "Psiquiatria",
    description: "Integra sintomas, história, exame do estado mental e avaliação de segurança.",
    headings: [
      "Motivo e história dos sintomas",
      "História psiquiátrica e tratamentos",
      "Sono, substâncias e contexto psicossocial",
      "Exame do estado mental",
      "Risco e fatores de proteção",
      "Plano compartilhado e acompanhamento",
    ],
  },
  {
    key: 18,
    title: "Neurologia",
    category: "Anamnese",
    specialty: "Neurologia",
    description:
      "Caracteriza o início e a progressão dos sintomas e documenta o exame neurológico.",
    headings: [
      "Queixa, início e curso temporal",
      "Sintomas associados e impacto funcional",
      "Antecedentes e medicamentos",
      "Exame neurológico",
      "Exames revisados",
      "Impressão clínica e plano",
    ],
  },
  {
    key: 19,
    title: "Ortopedia",
    category: "Anamnese",
    specialty: "Ortopedia",
    description: "Registra mecanismo, limitações e achados musculoesqueléticos e neurovasculares.",
    headings: [
      "Região, lateralidade e mecanismo",
      "Dor e limitação funcional",
      "Tratamentos e lesões anteriores",
      "Inspeção, palpação e amplitude",
      "Exame neurovascular e imagem",
      "Avaliação e reabilitação",
    ],
  },
  {
    key: 20,
    title: "Pneumologia",
    category: "Anamnese",
    specialty: "Pneumologia",
    description: "Organiza sintomas respiratórios, exposições e dados de função pulmonar.",
    headings: [
      "Sintomas respiratórios e limitação",
      "Tabagismo e exposições",
      "Exacerbações e tratamentos",
      "Sinais vitais e exame respiratório",
      "Função pulmonar e imagem",
      "Avaliação e seguimento",
    ],
  },
  {
    key: 21,
    title: "Gastroenterologia",
    category: "Anamnese",
    specialty: "Gastroenterologia",
    description: "Caracteriza sintomas digestivos, relação com alimentação e sinais associados.",
    headings: [
      "Sintomas e evolução",
      "Alimentação, peso e hábito intestinal",
      "Antecedentes, medicamentos e exposições",
      "Exame abdominal",
      "Exames laboratoriais, endoscópicos e de imagem",
      "Avaliação e plano",
    ],
  },
  {
    key: 22,
    title: "Nefrologia",
    category: "Anamnese",
    specialty: "Nefrologia",
    description: "Acompanha função renal, sintomas urinários e estado volêmico.",
    headings: [
      "Motivo do encaminhamento",
      "História renal e sintomas urinários",
      "Comorbidades, medicamentos e exposições",
      "Pressão arterial e estado volêmico",
      "Evolução da função renal e exames urinários",
      "Avaliação e monitoramento",
    ],
  },
  {
    key: 23,
    title: "Relatório Médico",
    category: "Documento",
    specialty: "Geral",
    description: "Resume o acompanhamento clínico para uma finalidade definida.",
    headings: [
      "Identificação e finalidade",
      "Histórico clínico relevante",
      "Achados e exames",
      "Tratamentos e evolução",
      "Situação atual e recomendações",
      "Data e identificação profissional",
    ],
  },
  {
    key: 24,
    title: "Orientações ao Paciente",
    category: "Documento",
    specialty: "Geral",
    description: "Registra os cuidados combinados, sinais de alerta e como buscar atendimento.",
    headings: [
      "Orientações de cuidado",
      "Plano combinado",
      "Sinais de alerta e onde buscar ajuda",
      "Próximos passos e retorno",
    ],
  },
  {
    key: 25,
    title: "Avaliação geriátrica",
    category: "Avaliação",
    specialty: "Geriatria",
    description: "Investiga funcionalidade, cognição, mobilidade, medicações e apoio social.",
    headings: [
      "Queixa e prioridades da pessoa",
      "Atividades de vida diária",
      "Mobilidade, quedas e sentidos",
      "Cognição, humor e sono",
      "Nutrição e revisão de medicamentos",
      "Rede de apoio e plano",
    ],
  },
  {
    key: 26,
    title: "Revisão de medicamentos",
    category: "Avaliação",
    specialty: "Geral",
    description:
      "Concilia medicamentos prescritos e em uso, incluindo suplementos e produtos de venda livre.",
    headings: [
      "Fontes conferidas",
      "Medicamentos em uso e indicação",
      "Alergias e reações",
      "Divergências e barreiras de adesão",
      "Plano acordado e acompanhamento",
    ],
  },
  {
    key: 101,
    purpose: "attendance",
    title: "Comparecimento médico",
    category: "Documento estruturado",
    specialty: "Geral",
    description:
      "Seleção explícita da finalidade; o formulário estruturado exige conferência, revisão e validação antes da emissão.",
    headings: ["Data de comparecimento", "Entrada e saída opcionais", "Identificação conferida"],
  },
  {
    key: 102,
    purpose: "medical_leave",
    title: "Afastamento médico",
    category: "Documento estruturado",
    specialty: "Geral",
    description:
      "Seleção explícita da finalidade; o formulário estruturado exige conferência, revisão e validação antes da emissão.",
    headings: ["Data inicial", "Dias de afastamento", "Diagnóstico somente com base declarada"],
  },
  {
    key: 103,
    purpose: "accompaniment",
    title: "Acompanhamento médico",
    category: "Documento estruturado",
    specialty: "Geral",
    description:
      "Seleção explícita da finalidade; o formulário estruturado exige conferência, revisão e validação antes da emissão.",
    headings: ["Data e dias de acompanhamento", "Identificação distinta do acompanhante"],
  },
  {
    key: 104,
    purpose: "health_statement",
    title: "Atestado de saúde (não ocupacional)",
    category: "Documento estruturado",
    specialty: "Geral",
    description:
      "Seleção explícita da finalidade; o formulário estruturado exige conferência, revisão e validação antes da emissão.",
    headings: ["Data de avaliação", "Finalidade concreta", "Condição avaliada pelo médico"],
  },
  {
    key: 105,
    purpose: "exam_request",
    title: "Solicitação de exames",
    category: "Documento estruturado",
    specialty: "Geral",
    description:
      "Seleção explícita da finalidade; o formulário estruturado exige conferência, revisão e validação antes da emissão.",
    headings: ["Exames", "Indicação clínica", "Notas pertinentes"],
  },
  {
    key: 106,
    purpose: "referral",
    title: "Encaminhamento médico estruturado",
    category: "Documento estruturado",
    specialty: "Geral",
    description:
      "Seleção explícita da finalidade; o formulário estruturado exige conferência, revisão e validação antes da emissão.",
    headings: ["Destino", "Pergunta clínica", "Resumo e prioridade"],
  },
  {
    key: 107,
    purpose: "circumstantial_report",
    title: "Relatório circunstanciado estruturado",
    category: "Documento estruturado",
    specialty: "Geral",
    description:
      "Seleção explícita da finalidade; o formulário estruturado exige conferência, revisão e validação antes da emissão.",
    headings: [
      "Destinatário e finalidade",
      "Início do acompanhamento",
      "Evolução, terapêutica e prognóstico",
    ],
  },
  {
    key: 108,
    purpose: "specialized_report",
    title: "Relatório especializado estruturado",
    category: "Documento estruturado",
    specialty: "Geral",
    description:
      "Seleção explícita da finalidade; o formulário estruturado exige conferência, revisão e validação antes da emissão.",
    headings: [
      "Destinatário e finalidade",
      "Acompanhamento e diagnóstico autorizado",
      "Exames, discussão, referências, legislação e conclusão",
    ],
  },
  {
    key: 109,
    purpose: "guidance",
    title: "Orientações ao paciente estruturadas",
    category: "Documento estruturado",
    specialty: "Geral",
    description:
      "Seleção explícita da finalidade; o formulário estruturado exige conferência, revisão e validação antes da emissão.",
    headings: ["Orientações", "Retorno e sinais de alerta"],
  },
];

// Only canonical, content-free template blocks may be inserted without clinician selection.
const safeBlocks = new Set([
  stableJsonStringify({ type: "paragraph" }),
  ...catalog
    .filter((item) => !item.purpose)
    .flatMap((item) =>
      item.headings.map((text) =>
        stableJsonStringify({
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text }],
        }),
      ),
    ),
]);
export function structureOnlyTemplate(content: DocumentTemplate["contentJson"]): boolean {
  return (
    content.type === "doc" &&
    Object.keys(content).every((k) => k === "type" || k === "content") &&
    !!content.content?.length &&
    content.content.every((block) => safeBlocks.has(stableJsonStringify(block)))
  );
}

export function builtinDocumentTemplates(createdAt: string): DocumentTemplate[] {
  return catalog.map(({ key, id, headings, title, category, specialty, description, purpose }) => ({
    title,
    category,
    specialty,
    description,
    id: id ?? `6c1a1000-0000-4000-8000-${String(key).padStart(12, "0")}`,
    scope: "organization",
    isBuiltin: true,
    ...(purpose && { purposeTemplate: { kind: purpose, version: 1 as const } }),
    isFavorite: false,
    isDefault: false,
    usageCount: 0,
    ownerUserId: null,
    contentJson: {
      type: "doc",
      content: headings.flatMap((text): NonNullable<DocumentTemplate["contentJson"]["content"]> => [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text }] },
        { type: "paragraph" },
      ]),
    },
    createdAt,
    updatedAt: createdAt,
  }));
}
