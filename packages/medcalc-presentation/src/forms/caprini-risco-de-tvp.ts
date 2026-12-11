import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  capriniInputSchema,
  type CapriniInput,
} from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/caprini-risco-de-tvp/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    section: "Dados gerais e mobilidade",
    label: "Idade",
    helper: "Informe a idade em anos completos (18 anos ou mais).",
    placeholder: "35",
    min: 18,
    unit: "anos",
  },
  {
    kind: "number",
    name: "bmi",
    section: "Dados gerais e mobilidade",
    label: "IMC",
    placeholder: "24",
    min: 0,
    step: 0.1,
    unit: "kg/m²",
  },
  {
    kind: "select",
    name: "mobility",
    section: "Dados gerais e mobilidade",
    label: "Duração do episódio de mobilidade restrita",
    helper:
      "Considere a capacidade de caminhar cerca de 9 m sem pausa e o uso das duas panturrilhas. Muletas sem apoio de uma perna contam, mesmo se a pessoa andar mais. Bengala ou andador para equilíbrio com apoio bilateral preservado não bastam.",
    options: [
      { value: "unrestricted", label: "Sem restrição de mobilidade" },
      { value: "under72", label: "Menos de 72 horas" },
      { value: "atLeast72", label: "72 horas ou mais" },
    ],
  },
  {
    kind: "yes-no",
    name: "immobilizingCast",
    section: "Dados gerais e mobilidade",
    label: "Imobilização de membro inferior no último mês",
    helper:
      "Inclua gesso, órtese ou muletas sem apoio que impeçam a bomba da panturrilha. Andador para equilíbrio com apoio bilateral preservado não basta.",
  },
  {
    kind: "select",
    name: "indexProcedure",
    section: "Cirurgia e trauma",
    label: "Procedimento cirúrgico em avaliação",
    helper:
      "A Figura 2 considera operações com anestesia geral ou regional. Inclua o tempo de anestesia. Antes da cirurgia use a duração prevista. A parcela por mais de duas horas exige a duração real. Escolha a artroplastia mesmo se a duração for conhecida.",
    options: [
      { value: "none", label: "Nenhuma cirurgia elegível" },
      { value: "under45", label: "Menos de 45 minutos" },
      { value: "exact45", label: "Exatamente 45 minutos" },
      {
        value: "over45",
        label: "Mais de 45 minutos, sem duração real acima de 2 horas confirmada",
      },
      { value: "over120", label: "Duração real acima de 2 horas" },
      { value: "jointReplacement", label: "Artroplastia de quadril ou joelho" },
    ],
  },
  {
    kind: "yes-no",
    name: "pastMajorSurgeryWithinMonth",
    section: "Cirurgia e trauma",
    label: "Outra cirurgia com anestesia geral ou regional >45 min no último mês",
    helper: "Considere o antecedente cirúrgico separadamente do procedimento em avaliação.",
  },
  {
    kind: "integer",
    name: "arthroplastyCount",
    section: "Cirurgia e trauma",
    label: "Artroplastias de quadril ou joelho",
    helper:
      "Conte as cirurgias atuais, programadas ou no último mês. Conte os dois lados e as etapas separadamente. Inclua a hemiartroplastia feita por fratura. Uma artroplastia anterior permite pontuar a duração de outra cirurgia atual.",
    placeholder: "0",
    min: 0,
    step: 1,
  },
  {
    kind: "yes-no",
    name: "hipPelvisLegFracture",
    section: "Cirurgia e trauma",
    label: "Fratura de quadril, pelve ou membro inferior no último mês",
    helper:
      "O exemplo da fonte inclui tornozelo. Some o reparo cirúrgico e a imobilização quando seus critérios próprios forem preenchidos.",
  },
  {
    kind: "yes-no",
    name: "majorTrauma",
    section: "Cirurgia e trauma",
    label: "Trauma grave no último mês",
    helper: "Por exemplo, múltiplas fraturas após queda ou acidente.",
  },
  {
    kind: "yes-no",
    name: "acuteSpinalCordInjury",
    section: "Cirurgia e trauma",
    label: "Lesão medular aguda com paralisia no último mês",
  },
  {
    kind: "yes-no",
    name: "bloodTransfusion",
    section: "Cirurgia e trauma",
    label: "Uma ou mais transfusões de sangue no último mês",
  },
  {
    kind: "yes-no",
    name: "centralVenousAccess",
    section: "Cirurgia e trauma",
    label: "Acesso venoso central atual ou no último mês",
    helper: "Inclua cateter venoso central, PICC e reservatório implantado (port).",
  },
  {
    kind: "integer",
    name: "vteEventCount",
    section: "Histórico trombótico e vascular",
    label:
      "Episódios pessoais de trombose venosa profunda, embolia pulmonar ou trombose venosa superficial",
    helper:
      "TVP e embolia pulmonar simultâneas formam um episódio. Conte episódios separados individualmente. Exclua trombose arterial isolada. Em AVC por embolia paradoxal, esta parcela exige TVP documentada objetivamente.",
    placeholder: "0",
    min: 0,
    step: 1,
  },
  {
    kind: "yes-no",
    name: "familyHistoryVte",
    section: "Histórico trombótico e vascular",
    label: "História familiar de trombose venosa superficial ou profunda, ou embolia pulmonar",
    helper:
      "Conte uma vez se houver parente consanguíneo até o terceiro grau conforme a folha, incluindo primos.",
  },
  {
    kind: "integer",
    name: "geneticThrombophiliaCount",
    section: "Histórico trombótico e vascular",
    label: "Marcadores hereditários de trombofilia",
    helper:
      "Conte cada marcador hereditário pessoal ou comprovado em parente consanguíneo, salvo se o paciente testou negativo para ele. Inclua, por exemplo, fator V Leiden ou deficiências de proteínas C, S ou antitrombina. Conte o mesmo marcador uma vez.",
    placeholder: "0",
    min: 0,
    step: 1,
  },
  {
    kind: "integer",
    name: "acquiredThrombophiliaCount",
    section: "Histórico trombótico e vascular",
    label: "Trombofilias adquiridas documentadas no paciente",
    helper:
      "Exemplos incluem síndrome antifosfolípide, trombocitemia essencial e trombocitopenia induzida por heparina. Registre o HIV só no campo próprio. A fonte não define como somar múltiplas trombofilias adquiridas distintas.",
    placeholder: "0",
    min: 0,
    step: 1,
  },
  {
    kind: "yes-no",
    name: "swollenLegs",
    section: "Histórico trombótico e vascular",
    label: "Edema atual em uma ou ambas as pernas",
    helper: "Inclua edema depressível, contornos ósseos apagados ou marca persistente da meia.",
  },
  {
    kind: "yes-no",
    name: "varicoseVeins",
    section: "Histórico trombótico e vascular",
    label: "Varizes salientes visíveis",
    helper: "Telangiectasias isoladas ou apenas história de varizes já removidas não pontuam.",
  },
  {
    kind: "yes-no",
    name: "recentStroke",
    section: "Histórico trombótico e vascular",
    label: "AVC isquêmico, AVC hemorrágico ou ataque isquêmico transitório no último mês",
  },
  {
    kind: "yes-no",
    name: "pregnantOrPostpartum",
    section: "Gestação e fatores hormonais",
    label: "Gestação atual ou parto no último mês",
  },
  {
    kind: "yes-no",
    name: "estrogenTherapy",
    section: "Gestação e fatores hormonais",
    label: "Uso atual de contracepção hormonal, reposição hormonal ou fármaco elegível",
    helper:
      "A Figura 2 inclui pílula, implante, adesivo, DIU hormonal e injetável. A orientação aos profissionais também inclui tamoxifeno, raloxifeno, anastrozol e letrozol. Exclua métodos de barreira, DIU de cobre, exemestano e testosterona.",
  },
  {
    kind: "yes-no",
    name: "obstetricComplicationHistory",
    section: "Gestação e fatores hormonais",
    label:
      "História de natimorto inexplicado, ≥3 abortos espontâneos, parto prematuro com pré-eclâmpsia ou bebê pequeno para a idade gestacional",
  },
  {
    kind: "yes-no",
    name: "recentSeriousInfection",
    section: "Comorbidades e fatores adicionais",
    label:
      "Infecção grave no último mês que exigiu internação e antibiótico IV, incluindo pneumonia ou sepse",
  },
  {
    kind: "integer",
    name: "lungDiagnosisCount",
    section: "Comorbidades e fatores adicionais",
    label: "Diagnósticos pulmonares distintos",
    helper:
      "Conte cada diagnóstico elegível uma vez. Inclui DPOC, doença intersticial e alteração de função pulmonar. Um exame da mesma doença não acrescenta outro ponto. Exclua asma e restrição por obesidade.",
    placeholder: "0",
    min: 0,
    step: 1,
  },
  {
    kind: "yes-no",
    name: "hivInfection",
    section: "Comorbidades e fatores adicionais",
    label: "Infecção pelo HIV (Figura 2)",
  },
  {
    kind: "yes-no",
    name: "recentMi",
    section: "Comorbidades e fatores adicionais",
    label: "IAM no último mês",
  },
  {
    kind: "yes-no",
    name: "recentOrTreatedHeartFailure",
    section: "Comorbidades e fatores adicionais",
    label: "Episódio de insuficiência cardíaca no último mês ou tratamento atual",
    helper:
      "O tratamento medicamentoso atual conta mesmo sem episódio recente. Fração de ejeção isolada não estabelece o critério.",
  },
  {
    kind: "yes-no",
    name: "inflammatoryBowelDisease",
    section: "Comorbidades e fatores adicionais",
    label: "História de doença inflamatória intestinal",
    helper:
      "Inclua doença de Crohn ou retocolite ulcerativa, inclusive em remissão. Exclua síndrome do intestino irritável e diverticulose.",
  },
  {
    kind: "yes-no",
    name: "smokingWithinMonth",
    section: "Comorbidades e fatores adicionais",
    label: "Fumo ou vaporização no último mês",
    helper: "Inclua tabaco, cannabis e cigarros eletrônicos.",
  },
  {
    kind: "yes-no",
    name: "insulinDiabetes",
    section: "Comorbidades e fatores adicionais",
    label: "Diabetes em uso de insulina",
  },
  {
    kind: "integer",
    name: "malignancyEpisodeCount",
    section: "Comorbidades e fatores adicionais",
    label: "Episódios de câncer atual/prévio",
    helper:
      "Conte cada câncer distinto, mesmo remoto, incluindo melanoma e carcinoma ductal in situ. Exclua câncer de pele não melanoma. Conte síndrome mielodisplásica se requer quimioterapia, registrando também o tratamento quando aplicável.",
    placeholder: "0",
    min: 0,
    step: 1,
  },
  {
    kind: "yes-no",
    name: "chemotherapy",
    section: "Comorbidades e fatores adicionais",
    label: "Quimioterapia atual ou no último mês",
    helper:
      "Inclua indicação não oncológica, como metotrexato para artrite reumatoide ou hidroxiureia para trombocitemia essencial. A doença mieloproliferativa conta também como trombofilia pessoal.",
  },
];

export function buildInput(form: SimpleFormState): CapriniInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, capriniInputSchema);
}
