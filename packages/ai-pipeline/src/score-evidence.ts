import type { LeanCalculatorCatalogEntry } from "@pluma/medcalc-core/lean/index";
import { fieldSchemas, type InputShape } from "@pluma/medcalc-core/calculator-fields";
import type { JsonValue } from "@pluma/contracts/shared";

export interface ScoreEvidenceOptions {
  readonly mode?: "strict" | "hybrid";
  readonly allRules?: ReturnType<typeof scoreEvidenceRules>;
}

const booleanLabels: Readonly<Record<string, readonly string[]>> = {
  confusion: ["confusão", "confusão mental"],
  guilty: ["culpa relacionada ao consumo de álcool"],
  activeCancer: ["câncer ativo"],
  isPregnant: ["gestante", "gestação", "gravidez"],
  pregnantOrPostpartum: ["gestante", "gestação", "gravidez"],
  hasUnstableCreatinine: ["creatinina instável", "lesão renal aguda"],
  kidneyReplacementTherapy: ["terapia renal substitutiva", "diálise"],
};

const cageStatements: Readonly<Record<string, RegExp>> = {
  cutDown:
    /^(?:ja )?(?:pensou em|sentiu (?:que deveria|necessidade de)) (?:reduzir|diminuir) (?:(?:o )?consumo de (?:alcool|bebida)|a bebida)$/u,
  annoyed:
    /^(?:sentiu irritacao|ficou (?:irritad[oa]|aborrecid[oa])) com (?:criticas ao consumo(?: de alcool)?|comentarios sobre (?:o|seu) modo de beber)$/u,
  guilty: /^(?:ja )?(?:sentiu culpa|sentiu-se culpad[oa]) (?:por beber|pelo consumo de alcool)$/u,
  eyeOpener: /^bebeu pela manha para (?:se sentir melhor|superar (?:a )?ressaca)$/u,
};

const measurements: Readonly<Record<string, RegExp>> = {
  ageYears: /^(?:idade[:= ]+(\d+)(?: anos)?|(\d+) anos|paciente de (\d+) anos(?: com .+)?)$/u,
  respiratoryRate:
    /^(?:fr|frequencia respiratoria)[:= ]+(\d+(?:[.,]\d+)?)(?: irpm| rpm| incursoes\/min)?$/u,
  heartRate: /^(?:fc|frequencia cardiaca)[:= ]+(\d+(?:[.,]\d+)?)(?: bpm)?$/u,
  systolicBloodPressure: /^(?:pas|pressao arterial sistolica)[:= ]+(\d+(?:[.,]\d+)?)(?: mmhg)?$/u,
  diastolicBloodPressure: /^(?:pad|pressao arterial diastolica)[:= ]+(\d+(?:[.,]\d+)?)(?: mmhg)?$/u,
  temperatureC: /^temperatura(?: corporal)?[:= ]+(\d+(?:[.,]\d+)?)\s*°c$/u,
  oxygenSaturation: /^(?:spo2|saturacao de oxigenio)[:= ]+(\d+(?:[.,]\d+)?)\s*%$/u,
  weightKg: /^peso[:= ]+(\d+(?:[.,]\d+)?)\s*kg$/u,
  heightCm: /^altura[:= ]+(\d+(?:[.,]\d+)?)\s*cm$/u,
  serumCreatinineMgDl:
    /^creatinina(?: serica)?(?: de |[:= ]+)(\d+(?:[.,]\d+)?)\s*mg\/dl(?: no exame de hoje)?$/u,
  eye: /^(?:glasgow[: ]+)?(?:abertura ocular|resposta ocular|eye)[:= ]+([1-4])$/u,
  motor: /^(?:resposta motora|motor)[:= ]+([1-6])$/u,
  verbal: /^(?:resposta verbal|verbal)[:= ]+([1-5])$/u,
  qrsDurationMs: /^(?:duracao (?:do )?qrs|qrs)[:= ]+(\d+(?:[.,]\d+)?)\s*ms$/u,
  hba1cPercent: /^(?:hba1c|hemoglobina glicada)(?: atual)?[:= ]+(\d+(?:[.,]\d+)?)\s*%$/u,
  rassScore: /^rass[:= ]+([-+]?\d+)$/u,
};

// Portuguese clinical aliases for numeric measurements across the 151 Lean calculators.
const numericFieldAliases: Readonly<Record<string, readonly string[]>> = {
  ageYears: ["idade"],
  age: ["idade"],
  respiratoryRate: ["fr", "frequencia respiratoria"],
  heartRate: ["fc", "frequencia cardiaca", "pulso"],
  systolicBloodPressure: ["pas", "pressao arterial sistolica", "pressao sistolica", "sistolica"],
  systolicBp: ["pas", "pressao arterial sistolica", "pressao sistolica", "sistolica"],
  systolicBpMmHg: ["pas", "pressao arterial sistolica", "pressao sistolica", "sistolica"],
  diastolicBloodPressure: [
    "pad",
    "pressao arterial diastolica",
    "pressao diastolica",
    "diastolica",
  ],
  diastolicBp: ["pad", "pressao arterial diastolica", "pressao diastolica", "diastolica"],
  diastolicBpMmHg: ["pad", "pressao arterial diastolica", "pressao diastolica", "diastolica"],
  temperatureC: ["temperatura", "temperatura corporal", "tax", "temp"],
  oxygenSaturation: ["spo2", "saturacao de oxigenio", "saturacao periferica", "saturacao", "sato2"],
  oxygenSaturationPercent: [
    "spo2",
    "saturacao de oxigenio",
    "saturacao periferica",
    "saturacao",
    "sato2",
  ],
  weightKg: ["peso", "peso atual", "peso corporal"],
  heightCm: ["altura", "estatura"],
  bmi: ["imc", "indice de massa corporal"],
  serumCreatinineMgDl: ["creatinina serica", "creatinina"],
  creatinine: ["creatinina serica", "creatinina"],
  creatinineMgDl: ["creatinina serica", "creatinina"],
  totalCholesterolMgDl: ["colesterol total", "ct"],
  hdlMgDl: ["hdl-c", "colesterol hdl", "hdl"],
  ldlMgDl: ["ldl-c", "colesterol ldl", "ldl"],
  triglyceridesMgDl: ["triglicerideos", "triglicerides", "tg"],
  hba1cPercent: ["hba1c", "hemoglobina glicada"],
  inr: ["inr", "rni"],
  plateletCount10e9L: ["plaquetas", "plq"],
  platelets: ["plaquetas", "plq"],
  bilirubin: ["bilirrubina total", "bilirrubina", "bt"],
  totalBilirubinMgDl: ["bilirrubina total", "bilirrubina", "bt"],
  albumin: ["albumina serica", "albumina"],
  albuminGDl: ["albumina serica", "albumina"],
  sodium: ["sodio serico", "sodio"],
  sodiumMmolL: ["sodio serico", "sodio"],
  potassium: ["potassio serico", "potassio"],
  potassiumMmolL: ["potassio serico", "potassio"],
  calcium: ["calcio total", "calcio serico", "calcio"],
  calciumMgDl: ["calcio total", "calcio serico", "calcio"],
  glucose: ["glicemia", "glicose"],
  glucoseMgDl: ["glicemia", "glicose"],
  hemoglobin: ["hemoglobina", "hb"],
  hemoglobinGDl: ["hemoglobina", "hb"],
  wbc: ["leucocitos", "leuco", "wbc"],
  qtMs: ["intervalo qt", "qt"],
  qrsDurationMs: ["duracao do qrs", "duracao qrs", "qrs"],
  rrMs: ["intervalo rr", "rr"],
  glasgow: ["glasgow", "escala de coma de glasgow", "gcs"],
  rassScore: ["rass"],
  sofaScore: ["escore sofa", "sofa"],
  cigarettesPerDay: ["cigarros por dia", "cigarros/dia", "cigarros dia"],
  yearsSmoked: ["anos fumados", "anos de tabagismo", "tempo de tabagismo"],
  pao2: ["pao2"],
  fio2: ["fio2"],
  pao2Fio2Ratio: ["pao2/fio2", "relacao pao2/fio2", "p/f", "relacao p/f"],
  meanArterialPressure: ["pam", "pressao arterial media"],
  mapMmHg: ["pam", "pressao arterial media"],
  urineOutputMlDay: ["diurese", "debito urinario"],
};

// Portuguese clinical concept stems for boolean & categorical/scale fields when Lean schemas omit PT titles.
const fieldConceptAliases: Readonly<Record<string, readonly string[]>> = {
  // Cardiovascular / CHA2DS2-VASc / HAS-BLED / Padua
  congestiveHeartFailure: [
    "insuficiencia cardiaca",
    "ic ",
    "icc",
    "disfuncao ventricular",
    "fracao de ejecao",
  ],
  hypertension: ["hipertensao", "has", "pressao alta", "hipertens"],
  diabetes: ["diabetes", "dm2", "dm1", "diabetico", "diabetica"],
  vascularDisease: [
    "doenca vascular",
    "infarto",
    "iam",
    "coronariana",
    "dac",
    "arterial periferica",
    "daop",
    "placa aortica",
    "angioplastia",
    "stent",
  ],
  strokeTia: ["avc", "ait", "ave", "acidente vascular", "ataque isquemico", "tromboembolismo"],
  priorStroke: ["avc", "ait", "ave", "acidente vascular"],
  abnormalRenalFunction: [
    "funcao renal",
    "doenca renal",
    "insuficiencia renal",
    "dialise",
    "transplante renal",
    "creatinina",
  ],
  abnormalLiverFunction: [
    "funcao hepatica",
    "doenca hepatica",
    "hepatopatia",
    "cirrose",
    "bilirrubina",
    "transaminase",
  ],
  bleedingHistoryOrPredisposition: ["sangramento", "hemorragia", "hemorragic", "anemia"],
  labileInr: ["inr", "rni", "faixa terapeutica", "ttr", "varfarina"],
  elderlyAgeOver65: ["anos", "idade", "idoso", "idosa"],
  ageOver65: ["anos", "idade", "idoso", "idosa"],
  ageOver70: ["anos", "idade", "idoso", "idosa"],
  drugsOrAlcohol: [
    "alcool",
    "etilismo",
    "aine",
    "anti-inflamatorio",
    "antiplaquetario",
    "aas",
    "farmaco",
  ],
  drugsPredisposingBleeding: [
    "farmaco",
    "aine",
    "anti-inflamatorio",
    "antiplaquetario",
    "aas",
    "acido acetilsalicilico",
    "clopidogrel",
    "apixabana",
    "anticoagulante",
    "predispoe a sangramento",
  ],
  drugs: ["aine", "anti-inflamatorio", "antiplaquetario", "aas", "clopidogrel", "farmaco"],
  alcohol: ["alcool", "etilismo", "bebida", "cerveja", "vinho", "destilado"],
  alcoholUse: ["alcool", "etilismo", "bebida", "cerveja", "vinho", "destilado"],
  // CKD-EPI / NEWS2 / Sepsis / Obstetrical / Trauma
  isPregnant: ["gestacao", "gestante", "gravida", "gravidez", "beta-hcg"],
  hasUnstableCreatinine: [
    "creatinina instavel",
    "creatinina estavel",
    "lesao renal aguda",
    "ira",
    "variacao aguda",
    "mudanca rapida",
    "estavel",
  ],
  hasSpinalCordInjury: ["lesao medular", "raquimedular", "trm", "medular"],
  hasBloodGasConfirmedHypercapnicRespiratoryFailure: [
    "hipercapni",
    "insuficiencia respiratoria hipercapnica",
    "gasometria",
    "retentor de co2",
    "retencao de co2",
    "escala 2",
  ],
  hasDocumentedScale2Decision: [
    "escala 2",
    "alvo 88",
    "alvo de spo2",
    "prescricao de escala 2",
    "decisao documentada",
    "hipercapni",
  ],
  supplementalOxygen: ["oxigenio", "o2", "ar ambiente", "cateter nasal", "mascara", "suplementar"],
  spo2Scale: [
    "dpoc",
    "hipercapn",
    "retentor",
    "escala 1",
    "escala 2",
    "oxigenio",
    "spo2",
    "saturacao",
    "ar ambiente",
  ],
  consciousness: [
    "consciencia",
    "alerta",
    "orientad",
    "confus",
    "sonolent",
    "torpor",
    "coma",
    "acvpu",
    "avpu",
    "lucid",
    "glasgow",
  ],
  confusion: ["confusao", "confuso", "confusa", "desorientad", "lucid", "orientad", "alerta"],
  rhythmContext: [
    "ritmo",
    "sinusal",
    "regular",
    "marca-passo",
    "marcapasso",
    "fibrilacao",
    "bloqueio",
  ],
  // Padua / VTE
  activeCancer: ["cancer", "neoplasia", "tumor", "linfoma", "leucemia", "quimioterapia", "metast"],
  previousVte: ["tev", "tvp", "tep", "trombose", "embolia pulmonar", "tromboembolismo"],
  reducedMobility: ["mobilidade", "acamad", "repouso", "deambul", "imobil"],
  knownThrombophilia: ["trombofilia"],
  thrombophilia: ["trombofilia"],
  recentTraumaOrSurgery: ["trauma", "cirurgia", "cirurgic", "pos-operatorio"],
  heartOrRespiratoryFailure: [
    "insuficiencia cardiaca",
    "insuficiencia respiratoria",
    "dpoc",
    "descompensad",
  ],
  heartOrRespFailure: [
    "insuficiencia cardiaca",
    "insuficiencia respiratoria",
    "dpoc",
    "descompensad",
  ],
  acuteMiOrIschemicStroke: ["infarto", "iam", "avc isquemico", "avc agudo"],
  acuteMiOrStroke: ["infarto", "iam", "avc"],
  acuteInfectionOrRheumatologicDisorder: [
    "infeccao",
    "pneumonia",
    "pielonefrite",
    "celulite",
    "sepse",
    "reumatolog",
    "artrite",
    "lupus",
  ],
  acuteInfectionOrRheum: [
    "infeccao",
    "pneumonia",
    "pielonefrite",
    "celulite",
    "sepse",
    "reumatolog",
    "artrite",
    "lupus",
  ],
  obesity: ["obesidade", "obeso", "obesa", "imc"],
  hormonalTherapy: ["hormonal", "anticoncepcional", "estrogenio", "reposicao hormonal"],
  // Functional scales (Barthel, Katz, Braden, Lawton, ECOG)
  feeding: ["alimenta", "come", "comer", "refeic", "talher", "dieta"],
  bathing: ["banho", "chuveiro", "banheira", "lavar-se"],
  dressing: ["vestir", "veste", "roupa", "calcar", "abotoar"],
  grooming: ["higiene pessoal", "barbear", "escovar", "pentear", "rosto", "dentes"],
  toilet: ["vaso sanitario", "banheiro", "sanitario", "higiene intima"],
  toileting: ["vaso sanitario", "banheiro", "sanitario", "higiene intima"],
  transfer: ["transferencia", "cama", "cadeira", "levantar", "levanta"],
  transferring: ["transferencia", "cama", "cadeira", "levantar", "levanta"],
  mobility: [
    "mobilidade",
    "deambul",
    "marcha",
    "caminh",
    "andar",
    "anda",
    "cadeira de rodas",
    "acamad",
  ],
  stairs: ["escada", "degrau"],
  bladder: ["urin", "bexiga", "continencia", "incontinencia", "fralda", "micc"],
  bowel: ["evacuac", "fecal", "fezes", "intestin", "continencia", "incontinencia"],
  continence: ["continencia", "incontinencia", "urin", "fecal", "esfincter", "fralda"],
  sensoryPerception: [
    "percepcao sensorial",
    "sensorial",
    "sensibilidad",
    "dor",
    "desconforto",
    "responsiv",
    "consciencia",
    "alerta",
  ],
  moisture: ["umidad", "umid", "seca", "suor", "sudorese", "pele", "fralda", "roupa de cama"],
  activity: ["atividade", "acamad", "cadeira", "deambul", "caminh", "anda"],
  nutrition: ["nutric", "ingesta", "refeic", "aliment", "apetite", "dieta"],
  frictionShear: ["friccao", "cisalhamento", "escorreg", "desliz", "reposicion", "leito"],
  telephoneUse: ["telefone", "celular", "ligacao", "liga", "discar", "atende"],
  shopping: ["compras", "mercado", "comprar"],
  foodPreparation: ["preparo", "cozinha", "refeic", "alimentos", "comida"],
  housekeeping: ["tarefas domesticas", "casa", "limpeza", "arruma", "domestica"],
  laundry: ["lavanderia", "lavar roupa", "roupas"],
  transportation: ["transporte", "onibus", "dirig", "taxi", "sai sozinh", "locomoc"],
  medicationManagement: ["medicac", "remedio", "dose", "comprimido", "toma sozinh"],
  financialManagement: ["financas", "dinheiro", "banco", "contas", "pagamento"],
  score: [
    "ecog",
    "performance",
    "atividades",
    "acamad",
    "autocuidado",
    "ambulatori",
    "restrit",
    "trabalho",
    "esforco",
    "dependente",
    "independente",
    "capaz",
    "leito",
    "cadeira",
  ],
  // PHQ-9 / GAD-7
  interest: ["interesse", "prazer", "animo", "vontade", "anedonia"],
  mood: ["deprimid", "triste", "para baixo", "desesperanca", "humor"],
  sleep: ["sono", "dormir", "insonia", "acorda"],
  energy: ["cansaco", "fadiga", "energia", "disposicao"],
  appetite: ["apetite", "comer", "fome", "aliment"],
  selfWorth: ["fracasso", "culpa", "decepcion", "autoestima", "mal consigo"],
  concentration: ["concentr", "atencao", "ler", "televisao", "foco"],
  psychomotor: ["devagar", "lentific", "agitad", "inquiet"],
  selfHarm: ["suicid", "mort", "ferir", "machucar", "ideacao"],
  // Centor / Alvarado / GELF / HEART / Asthma
  fever: ["febre", "afebril", "temperatura"],
  cough: ["tosse"],
  tonsillarExudate: ["exsudato", "amigdal", "placas"],
  anteriorCervicalLymphadenopathy: ["linfonodo", "adenopatia", "ganglio"],
  nauseaOrVomiting: ["nausea", "vomito", "emese"],
  anorexia: ["anorexia", "apetite", "inapetencia"],
  migrationToRightLowerQuadrant: [
    "migrac",
    "fossa iliaca direita",
    "quadrante inferior direito",
    "fid",
  ],
  rightLowerQuadrantTenderness: [
    "fossa iliaca direita",
    "quadrante inferior direito",
    "fid",
    "dor a palpacao",
  ],
  reboundPain: ["blumberg", "descompressao", "rebote", "peritonite"],
  leftShiftOrNeutrophilia: ["desvio a esquerda", "neutrofilia", "bastonetes", "neutrofilos"],
  hasBsymptoms: ["sintomas b", "febre", "sudorese noturna", "perda ponderal", "perda de peso"],
  hasSymptomaticSplenomegaly: ["esplenomegalia"],
  hasBulkyDisease: ["massa", "bulky", "volumosa"],
  hasCytopenias: ["citopenia", "anemia", "plaquetopenia", "leucopenia"],
  hasElevatedLdhOrBeta2: ["ldh", "desidrogenase", "beta-2", "beta2"],
  history: ["dor toracica", "precordial", "angina", "historia", "tipica", "atipica", "suspeit"],
  ecg: [
    "ecg",
    "eletrocardiograma",
    "infradesnivelamento",
    "supradesnivelamento",
    "onda t",
    "repolarizacao",
    "normal",
  ],
  riskFactors: [
    "hipertensao",
    "diabetes",
    "tabagismo",
    "dislipidemia",
    "colesterol",
    "obesidade",
    "historia familiar",
    "fator de risco",
    "infarto",
    "dac",
  ],
  troponin: ["troponina", "lsn"],
};

// Normalize text while stripping emails/URLs and bereavement phrases that falsely trigger
// third-party or example qualifiers.
function normalizeForQualifier(text: string): string {
  return text
    .replace(/\S+@\S+/gu, " ")
    .replace(/https?:\/\/\S+/gu, " ")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(
      /\b(?:morte|falecimento|perda|luto)\s+(?:d[aeo]|pel[ao])\s+(?:mae|pai|irma|irmao|filh[oa]|espos[oa]|marido|conjuge|familiar)\b/gu,
      " ",
    )
    .replace(/\s+/gu, " ")
    .trim();
}

const EXAM_NOUN =
  "(?:exame|resultado|valor|dado|laudo|registro|coleta|medida|afericao|ecg|pa|pressao|creatinina|hba1c|hemoglobina glicada|glicemia|ureia|potassio|sodio|colesterol|ldl|hdl|triglicerideos|hemograma|bilirrubina|plaquetas?|inr|troponina|escore|news2)";
const RELATIVE_NOUN =
  "(?:mae|pai|irma|irmao|filh[oa]|espos[oa]|marido|conjuge|acompanhante|vizinh[oa]|familiar)";

const contextualAttributionOrRecency = new RegExp(
  `\\b(?:` +
    `(?:(?:de|por)\\s+)?terceiros\\b|` +
    `${EXAM_NOUN}s?\\s+de\\s+terceir[oa]s?|` +
    `outra pessoa|` +
    `nao (?:e |pertence a[o]? )?d[eo] paciente|` +
    `pertence a[o]?\\s+${RELATIVE_NOUN}|` +
    `historia familiar|antecedente familiar|` +
    `exame propri[oa]|` +
    `(?:exame|resultado|valor|dado|relato|laudo)s?\\s+d[aeo]\\s+${RELATIVE_NOUN}|` +
    `${RELATIVE_NOUN}(?:\\s*[:=]|\\s+(?:acompanhante\\s+)?(?:teve|tinha|tem|apresenta|apresentou|trouxe|fez|relata|relatou|com\\s+(?:febre|dor|pressao|hipertensao|diabetes|alergia|ardor|tosse|sintoma|exame|resultado)))|` +
    `desatualizad[oa]s?|` +
    `${EXAM_NOUN}s?\\s+(?:antig[oa]s?|anterior(?:es)?|desatualizad[oa]s?)|` +
    `\\b(?:antig[oa]|anterior)\\s+(?:esta\\s+)?desatualizad[oa]|` +
    `ano passado|mes passado|` +
    `(?:exame|resultado|coleta|laudo|aferid[oa]|medid[oa]|feit[oa]|realizad[oa]|colhid[oa])\\s+ha\\s+\\d+\\s+(?:anos|meses)|` +
    `nao (?:e |esta )?atual|` +
    `desconsiderar|` +
    `nao usar (?:este|esse|o|para|no|na|como)?\\s*(?:exame|resultado|valor|dado|escore|calculo|registro|medida)|` +
    `aguard(?:ando|ar) nova coleta|pendente nova coleta|repetir exame|` +
    `erro laboratorial|amostra hemolisada|hemolise|coleta incorreta|` +
    `hipotese|hipotetic[oa]|por exemplo|como exemplo|exemplo\\s*[:=]|meta de|alvo de|valor de referencia|limite de referencia|suponha` +
    `)(?![a-z0-9])`,
  "u",
);

export function hasContextualQualifier(text: string): boolean {
  return contextualAttributionOrRecency.test(normalizeForQualifier(text));
}

function normalized(text: string) {
  return text
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[.!]$/u, "")
    .trimEnd();
}

const HARMLESS_CLAUSE_PREFIX =
  /^(?:ecg atual|exame atual|exame fisico|sinais vitais|antropometria|laboratorio|registro(?: aqui| para [^:]+)?|tambem registro|avaliacao|conduta|para o [a-z0-9-]+|no exame(?: de hoje)?|ao exame)\s*[:,]\s*/u;

function stripHarmlessPrefix(label: string): string {
  let out = label;
  for (let i = 0; i < 2; i++) {
    const next = out.replace(HARMLESS_CLAUSE_PREFIX, "").trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

const numberIs = (number: string | undefined, value: unknown) =>
  number !== undefined && Number(number.replace(",", ".")) === value;

const measurementPatterns = Object.entries(measurements);

function listedObservation(text: string, field: string) {
  if (!text.includes(", ") || (field !== "sex" && !Object.hasOwn(measurements, field))) return text;
  const seen = new Set<string>();
  let selected: string | undefined;
  for (const item of text.split(", ")) {
    const key = /^sexo[:= ]+(?:masculino|feminino)$/u.test(item)
      ? "sex"
      : measurementPatterns.find(([, pattern]) => pattern.test(item))?.[0];
    if (!key || seen.has(key) || (key === "ageYears" && item.includes(" com "))) return undefined;
    seen.add(key);
    if (key === field) selected = item;
  }
  return selected;
}

function identifiesBoolean(
  calculator: string,
  field: string,
  positive: boolean,
  text: string,
  names: readonly string[],
  observations: readonly string[],
) {
  if (
    positive &&
    calculator === "cage" &&
    Object.hasOwn(cageStatements, field) &&
    cageStatements[field]?.test(text)
  )
    return true;
  const marked = /^(.+?)\s*[:=]\s*(sim|presente|true|nao|ausente|false)$/u.exec(text);
  if (marked)
    return (
      (names.includes(marked[1] ?? "") ||
        (calculator === "cage" &&
          Object.hasOwn(cageStatements, field) &&
          cageStatements[field]?.test(marked[1] ?? ""))) &&
      positive === ["sim", "presente", "true"].includes(marked[2] ?? "")
    );
  if (!positive) {
    const denied = /^(?:paciente )?(?:nega|negou|sem|nao ha|nao apresenta) (.+)$/u.exec(text);
    return !!denied?.[1] && names.includes(denied[1]);
  }
  const affirmed = /^(?:paciente )?(?:apresenta|refere|relata) (.+)$/u.exec(text);
  if (affirmed?.[1]) return names.includes(affirmed[1]);
  return calculator !== "cage" && observations.includes(text);
}

const record = (value: unknown): InputShape =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};

const unitSuffixes: Readonly<Record<string, string>> = {
  Ms: "ms",
  Kg: "kg",
  Cm: "cm",
  MmHg: "mmHg",
  Percent: "%",
  MgDl: "mg/dL",
  MmolL: "mmol/L",
  Bpm: "bpm",
  GDl: "g/dL",
  "10e9L": "10^9/L",
};

const words = (id: string) => id.replace(/([a-z0-9])([A-Z])/gu, "$1 $2");

function descriptorEvidence(spec: LeanCalculatorCatalogEntry, field: string, rule: InputShape) {
  const display = record(rule["x-medcalc-display"]);
  const aliases = Object.hasOwn(booleanLabels, field) ? (booleanLabels[field] ?? []) : [];
  const observations = [rule.title, display.label, ...aliases]
    .filter((label): label is string => typeof label === "string")
    .map(normalized);
  const labels = [
    field,
    words(field),
    ...observations,
    ...observations.map((label) => label.replace(/^(?:item\s+)?\d+\.\s+/u, "")),
  ].map(normalized);
  const suffix = Object.entries(unitSuffixes).find(([id]) => field.endsWith(id));
  if (suffix) labels.push(normalized(words(field.slice(0, -suffix[0].length))));
  if (typeof rule.description === "string") {
    const description = normalized(rule.description.replace(/^[CAGE] — /u, ""));
    if (spec.id === "cage") labels.push(description);
  }
  const documented = spec.evidence?.publicDocs
    ?.flatMap(({ inputs }) => inputs)
    .filter(({ label }) => labels.includes(normalized(label)));
  const units = new Set(documented?.map(({ unit }) => normalized(unit)));
  const unit =
    typeof display.unit === "string"
      ? normalized(display.unit)
      : suffix
        ? normalized(suffix[1])
        : units.size === 1
          ? [...units][0]
          : undefined;
  const options = [
    rule,
    ...[rule.oneOf, rule.anyOf].flatMap((items) => (Array.isArray(items) ? items.map(record) : [])),
  ];
  return { labels, observations, unit, options };
}

export function scoreEvidenceRules(
  spec: LeanCalculatorCatalogEntry,
  schemas: readonly [string, InputShape][],
) {
  const rules = new Map<
    string,
    { rule: InputShape; terms: ReturnType<typeof descriptorEvidence> }[]
  >();
  const owners = new Map<string, string | null>();
  for (const [field, rule] of schemas) {
    const terms = descriptorEvidence(spec, field, rule);
    for (const label of terms.labels)
      owners.set(label, owners.has(label) && owners.get(label) !== field ? null : field);
    const items = rules.get(field) ?? [];
    items.push({ rule, terms });
    rules.set(field, items);
  }
  for (const [field, items] of rules)
    for (const { terms } of items) {
      terms.labels = terms.labels
        .filter((label) => label.length && owners.get(label) === field)
        .toSorted((a, b) => b.length - a.length);
      terms.observations = terms.observations.filter((label) => owners.get(label) === field);
    }
  return rules;
}

function acceptsNumericOption(options: readonly InputShape[], value: number) {
  return options.some(
    (option) =>
      (option.type === "number" || (option.type === "integer" && Number.isInteger(value))) &&
      !option.oneOf &&
      !option.anyOf &&
      !option.enum &&
      (typeof option.minimum !== "number" || value >= option.minimum) &&
      (typeof option.maximum !== "number" || value <= option.maximum) &&
      (typeof option.exclusiveMinimum !== "number" || value > option.exclusiveMinimum) &&
      (typeof option.exclusiveMaximum !== "number" || value < option.exclusiveMaximum),
  );
}

function matchesDiscreteOption(
  rule: InputShape,
  options: readonly InputShape[],
  value: JsonValue,
): boolean {
  if (Array.isArray(rule.enum) && rule.enum.includes(value)) return true;
  return options.some(
    (option) =>
      (option.const !== undefined && option.const === value) ||
      (Array.isArray(option.enum) && option.enum.includes(value)),
  );
}

function canonicalUnit(raw: string | undefined): string {
  if (!raw) return "";
  const cleaned = normalized(raw).replace(/\s+/gu, "");
  if (cleaned === "ºc" || cleaned === "°c" || cleaned === "c") return "°c";
  if (cleaned === "irpm" || cleaned === "rpm" || cleaned === "ipm" || cleaned === "incursoes/min")
    return "irpm";
  if (cleaned === "bpm" || cleaned === "batimentos/min") return "bpm";
  if (cleaned === "mmhg") return "mmhg";
  if (cleaned === "mg/dl") return "mg/dl";
  if (cleaned === "mmol/l" || cleaned === "meq/l") return "mmol/l";
  if (cleaned === "g/dl") return "g/dl";
  if (cleaned === "ms" || cleaned === "milissegundos") return "ms";
  if (cleaned === "s" || cleaned === "seg" || cleaned === "segundos") return "s";
  if (cleaned === "%" || cleaned === "porcento") return "%";
  if (cleaned === "kg") return "kg";
  if (cleaned === "cm") return "cm";
  if (cleaned === "kg/m2" || cleaned === "kg/m²") return "kg/m2";
  if (
    cleaned === "10^9/l" ||
    cleaned === "x10^9/l" ||
    cleaned === "x109/l" ||
    cleaned === "mil/mm3" ||
    cleaned === "mil/mm³" ||
    cleaned === "/mm3" ||
    cleaned === "/mm³" ||
    cleaned === "k/ul"
  )
    return "10^9/l";
  return cleaned;
}

const KNOWN_UNIT_TOKENS = new Set([
  "°c",
  "ºc",
  "irpm",
  "rpm",
  "ipm",
  "bpm",
  "mmhg",
  "mg/dl",
  "mmol/l",
  "meq/l",
  "g/dl",
  "ms",
  "s",
  "seg",
  "segundos",
  "%",
  "kg",
  "cm",
  "kg/m2",
  "kg/m²",
  "10^9/l",
  "x10^9/l",
  "x109/l",
  "mil/mm3",
  "mil/mm³",
  "/mm3",
  "/mm³",
  "k/ul",
  "u/l",
  "ui/l",
  "mcg",
  "mg",
  "ml",
  "l/min",
]);

function isSystolicField(field: string): boolean {
  return /^(?:systolic|pas|sbp)/iu.test(field);
}

function isDiastolicField(field: string): boolean {
  return /^(?:diastolic|pad|dbp)/iu.test(field);
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function numericLabelsForField(
  field: string,
  terms: ReturnType<typeof descriptorEvidence>,
): readonly string[] {
  const extra = Object.hasOwn(numericFieldAliases, field) ? (numericFieldAliases[field] ?? []) : [];
  return [...new Set([...extra, ...terms.labels])]
    .map(normalized)
    .filter((label) => label.length >= 2)
    .toSorted((a, b) => b.length - a.length);
}

function expectedNumericUnit(field: string, terms: ReturnType<typeof descriptorEvidence>): string {
  if (terms.unit) return canonicalUnit(terms.unit);
  if (isSystolicField(field) || isDiastolicField(field)) return "mmhg";
  if (/oxygen|spo2|hba1c|percent/iu.test(field)) return "%";
  if (/temperature/iu.test(field)) return "°c";
  if (/heartrate/iu.test(field)) return "bpm";
  if (/respiratoryrate/iu.test(field)) return "irpm";
  if (/weight/iu.test(field)) return "kg";
  if (/height/iu.test(field)) return "cm";
  if (/creatinine|cholesterol|hdl|ldl|triglyceride|glucose|bilirubin|calcium/iu.test(field))
    return "mg/dl";
  if (/sodium|potassium/iu.test(field)) return "mmol/l";
  if (/albumin|hemoglobin/iu.test(field)) return "g/dl";
  if (/platelet/iu.test(field)) return "10^9/l";
  if (field.endsWith("Ms") || field.endsWith("ms")) return "ms";
  return "";
}

function strictNumericMatchInClause(
  field: string,
  value: number,
  rawClause: string,
  terms: ReturnType<typeof descriptorEvidence>,
): boolean {
  const clause = stripHarmlessPrefix(normalized(rawClause));
  // Blood pressure pair: PA 120/80 mmHg (or Pressão arterial 120x80)
  if (isSystolicField(field) || isDiastolicField(field)) {
    const bpMatches = [
      ...clause.matchAll(
        /(?<![a-z0-9])(?:pa|pressao arterial)\s*(?:[:=]|de)?\s*(\d+)\s*(?:[/x]|por)\s*(\d+)(?:\s*mmhg)?(?![a-z0-9])/gu,
      ),
    ];
    if (bpMatches.length === 1) {
      const m = bpMatches[0]!;
      const part = isSystolicField(field) ? m[1] : m[2];
      if (numberIs(part, value)) return true;
    }
  }
  // Smoking specialized natural phrasing: "fuma 15 cigarros por dia há 20 anos"
  if (field === "cigarettesPerDay") {
    const cig = [...clause.matchAll(/(\d+(?:[.,]\d+)?)\s*cigarros?(?:\s*(?:por|\/)\s*dia)?/gu)];
    if (cig.length === 1 && numberIs(cig[0]![1], value)) return true;
  }
  if (field === "yearsSmoked") {
    const yrs = [
      ...clause.matchAll(
        /(?:(?:ha|por|durante)\s+(\d+(?:[.,]\d+)?)\s*anos?|(\d+(?:[.,]\d+)?)\s*anos?\s*(?:de\s+)?(?:tabagismo|fum))/gu,
      ),
    ];
    if (
      yrs.length === 1 &&
      /(?:fuma|tabag|cigarro|maco)/u.test(clause) &&
      numberIs(yrs[0]![1] ?? yrs[0]![2], value)
    )
      return true;
  }
  if (field === "ageYears" || field === "age") {
    const ages = extractExplicitAges(clause);
    if (ages.length === 1 && ages[0] === value) return true;
  }

  const labels = numericLabelsForField(field, terms);
  if (!labels.length) return false;
  const expectedUnit = expectedNumericUnit(field, terms);
  const labelAlt = labels.map(escapeRe).join("|");
  // Match `<label> [atual|serica|total] [de|:=| ] <optional comparator> <number> [optional unit]`
  const pattern = new RegExp(
    `(?<![a-z0-9])(?:${labelAlt})(?:\\s+(?:atual|seric[ao]|total|corporal|periferic[ao]))?(?:\\s*(?:[:=]|de))?\\s*([<>≤≥]?\\s*[-+]?\\d+(?:[.,]\\d+)?)(?:\\s*([a-z%°º²³/^0-9.-]+))?`,
    "gu",
  );
  const hits: { num: number; rawNum: string; unit: string; start: number; end: number }[] = [];
  for (const m of clause.matchAll(pattern)) {
    const rawNum = (m[1] ?? "").trim();
    const rawUnit = (m[2] ?? "").replace(/[.,;:]+$/u, "");
    const start = m.index ?? 0;
    const end = start + m[0].length;
    // Reject threshold inequalities (<5%, >=10)
    if (/^[<>≤≥]/u.test(rawNum)) return false;
    // Reject negated measurement right before the label ("nega creatinina 1,4 mg/dL")
    const before = clause.slice(Math.max(0, start - 24), start);
    if (/\b(?:nega|negou|sem|nao ha|nao apresenta)\s*$/u.test(before)) return false;
    // Reject disjunctive ambiguity ("1,4 mg/dL ou 2,4 mg/dL")
    const after = clause.slice(end, end + 16);
    if (/^\s*ou\s*[-+]?\d/u.test(after)) return false;
    hits.push({ num: Number(rawNum.replace(",", ".")), rawNum, unit: rawUnit, start, end });
  }
  if (!hits.length) return false;
  // Reject conflicting values for the same field inside one clause
  const distinctValues = new Set(hits.map((h) => h.num));
  if (distinctValues.size !== 1 || !distinctValues.has(value)) return false;

  const matched = hits[0]!;
  const foundUnit =
    matched.unit && KNOWN_UNIT_TOKENS.has(matched.unit) ? canonicalUnit(matched.unit) : "";
  if (foundUnit && expectedUnit && foundUnit !== expectedUnit) return false;
  // For fields that strictly require an explicit unit when an unrelated bare unit word follows
  if (matched.unit === "segundos" || matched.unit === "minutos") {
    if (expectedUnit && canonicalUnit(matched.unit) !== expectedUnit) return false;
  }
  return true;
}

const PT_TENS: Readonly<Record<string, number>> = {
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  setenta: 70,
  oitenta: 80,
  noventa: 90,
};
const PT_UNITS: Readonly<Record<string, number>> = {
  zero: 0,
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  catorze: 14,
  quatorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezessete: 17,
  dezoito: 18,
  dezenove: 19,
};

function extractExplicitAges(rawClause: string): readonly number[] {
  const clause = normalized(rawClause);
  if (/(?:ha|por|durante)\s+(?:\d+|[a-z]+)\s+anos/u.test(clause) && !/\bidade\b/u.test(clause))
    return [];
  const ages = new Set<number>();
  for (const m of clause.matchAll(
    /(?<![a-z0-9])(?:idade(?:\s+de)?[:= ]+(\d+)(?:\s*anos)?|(?:paciente|homem|mulher|idoso|idosa|gestante|crianca|adolescente)(?:\s+de)?\s+(\d+)\s*anos|(\d+)\s*anos)(?![a-z0-9])/gu,
  )) {
    ages.add(Number(m[1] ?? m[2] ?? m[3]));
  }
  // Also recognize Portuguese spelled-out ages in transcripts (e.g. "idade setenta e dois anos")
  const tensAlt = Object.keys(PT_TENS).join("|");
  const unitsAlt = Object.keys(PT_UNITS).join("|");
  const spokenRe = new RegExp(
    `(?<![a-z0-9])(?:idade(?:\\s+de)?\\s+)?((?:${tensAlt})(?:\\s+e\\s+(?:${unitsAlt}))?|${unitsAlt})\\s+anos(?![a-z0-9])`,
    "gu",
  );
  for (const m of clause.matchAll(spokenRe)) {
    const parts = (m[1] ?? "").split(/\s+e\s+/u);
    let total = 0;
    let valid = true;
    for (const part of parts) {
      if (Object.hasOwn(PT_TENS, part)) total += PT_TENS[part]!;
      else if (Object.hasOwn(PT_UNITS, part)) total += PT_UNITS[part]!;
      else valid = false;
    }
    if (valid && total > 0 && total <= 125) ages.add(total);
  }
  return [...ages];
}

function verifyAgeBand(band: string, rawClause: string): boolean {
  const ages = extractExplicitAges(rawClause);
  if (ages.length !== 1) return false;
  const age = ages[0]!;
  const cleanBand = band.replace(/\s+/gu, "").replace("–", "-").toLowerCase();
  const lt = /^(?:<|under-)(\d+)$/u.exec(cleanBand);
  if (lt) return age < Number(lt[1]);
  const lte = /^(?:<=|≤)(\d+)$/u.exec(cleanBand);
  if (lte) return age <= Number(lte[1]);
  const gte = /^(?:>=|≥)(\d+)$|^(\d+)(?:-or-older|-plus)$/u.exec(cleanBand);
  if (gte) return age >= Number(gte[1] ?? gte[2]);
  const gt = /^>(\d+)$/u.exec(cleanBand);
  if (gt) return age > Number(gt[1]);
  const range = /^(\d+)-(\d+)$/u.exec(cleanBand);
  if (range) return age >= Number(range[1]) && age <= Number(range[2]);
  return false;
}

function verifyBooleanAgeThreshold(
  field: string,
  value: boolean,
  rawClause: string,
): boolean | undefined {
  const ages = extractExplicitAges(rawClause);
  if (ages.length !== 1) return undefined;
  const age = ages[0]!;
  if (field === "ageOver65" || field === "elderlyAgeOver65") return age > 65 === value;
  if (field === "ageOver70") return age > 70 === value;
  if (field === "isAgeAtLeast65" || field === "ageAtLeast65") return age >= 65 === value;
  if (field === "ageAtLeast75") return age >= 75 === value;
  if (field === "isAdult") return age >= 18 === value;
  return undefined;
}

function verifyHeartAgeBucket(value: number, rawClause: string): boolean {
  const clause = normalized(rawClause);
  if (new RegExp(`(?<![a-z0-9])idade\\s*[:= ]+\\s*${value}(?![a-z0-9])`, "u").test(clause)) {
    return true;
  }
  const ages = extractExplicitAges(rawClause);
  if (ages.length !== 1) return false;
  const age = ages[0]!;
  if (value === 0) return age < 45;
  if (value === 1) return age >= 45 && age <= 64;
  if (value === 2) return age >= 65;
  return false;
}

function matchesNaturalSex(value: "male" | "female", rawClause: string): boolean {
  const clause = normalized(rawClause);
  const male = /(?<![a-z0-9])(?:sexo[:= ]+masculino|masculino|homem)(?![a-z0-9])/u.test(clause);
  const female = /(?<![a-z0-9])(?:sexo[:= ]+feminino|feminino|mulher)(?![a-z0-9])/u.test(clause);
  return value === "male" ? male && !female : female && !male;
}

const PRE_NEGATION =
  /\b(?:nega|negou|negar|nao|sem|ausencia de|ausente|inexistente|descartad[oa]s?|excluid[oa]s?|afastad[oa]s?|nunca|jamais|negativ[oa])\b/gu;
const AFFIRM_RESET =
  /(?:,\s*(?:mas|porem|contudo|entretanto|todavia|com)\b|\b(?:mas|porem|contudo|entretanto|todavia)\s+(?:apresenta|refere|relata|queixa(?:-se)?|teve|tem|mantem|com|evoluiu|iniciou)\b|,\s*(?:apresenta|refere|relata|queixa(?:-se)?|mantem|teve|com)\b)/gu;
const POST_NEGATION =
  /^(?:\s+(?!sim\b|presente\b|confirmad[oa]\b|positiv[oa]\b)[a-z0-9/-]+){0,4}\s*(?:[:=-]\s*)?(?:ausente|negativ[oa]|descartad[oa]|excluid[oa]|negad[oa]|nao(?:\s*$|\s*[.,;)]|\s+(?:evidenciad[oa]|observad[oa]|confirmad[oa]|identificad[oa]|detectad[oa]|presente|constatad[oa]|relatad[oa]|realizad[oa]|apresenta|tem|usa)))/u;
const MISSING_DATA_PHRASE =
  /\b(?:sem dados?(?:\s+sobre)?|nao avaliad[oa]|nao informad[oa]|nao aferid[oa]|nao coletad[oa]|nao realizad[oa]|sem resultado|pendente|indisponivel|desconhecid[oa]|ignorado)\b/u;
const LEXICAL_DENIAL =
  /^(?:afebril|anicteric[oa]|acianotic[oa]|eupneic[oa]|assintomatic[oa]|normotens[oa]|alerta|lucid[oa]|orientad[oa])$/u;

const STOPWORDS = new Set([
  "paciente",
  "presente",
  "ausente",
  "atual",
  "previo",
  "previa",
  "historico",
  "historia",
  "clinico",
  "clinica",
  "grau",
  "nivel",
  "escore",
  "ponto",
  "pontos",
  "valor",
  "tempo",
  "forma",
  "outro",
  "outra",
  "outros",
  "sobre",
  "entre",
  "pelas",
  "pelos",
  "maior",
  "menor",
  "igual",
  "acima",
  "abaixo",
  "apenas",
  "algum",
  "alguma",
  "fazer",
  "coisas",
  "antes",
  "depois",
  "durante",
  "quando",
  "quanto",
  "muito",
  "pouco",
  "sintoma",
  "sintomas",
  "sinal",
  "sinais",
  "doenca",
  "quadro",
  "exame",
]);

function conceptTermsForField(
  field: string,
  rule: InputShape,
  terms: ReturnType<typeof descriptorEvidence>,
): readonly string[] {
  const out = new Set<string>();
  const aliases = Object.hasOwn(fieldConceptAliases, field)
    ? (fieldConceptAliases[field] ?? [])
    : [];
  for (const a of aliases) out.add(normalized(a));
  for (const label of [...terms.observations, ...terms.labels]) {
    if (label.length >= 4 && label !== normalized(field) && label !== normalized(words(field))) {
      out.add(label);
    }
    for (const tok of label.split(/[^a-z0-9]+/u)) {
      if (tok.length >= 5 && !STOPWORDS.has(tok) && tok !== normalized(field)) out.add(tok);
    }
  }
  const textSources = [
    typeof rule.description === "string" ? rule.description : "",
    ...terms.options.map((o) => (typeof o.title === "string" ? o.title : "")),
  ];
  for (const src of textSources) {
    const clean = normalized(src);
    for (const tok of clean.split(/[^a-z0-9]+/u)) {
      if (tok.length >= 5 && !STOPWORDS.has(tok)) out.add(tok);
    }
  }
  return [...out].filter((t) => t.length >= 2).toSorted((a, b) => b.length - a.length);
}

function lastEnd(re: RegExp, input: string): number {
  let end = -1;
  re.lastIndex = 0;
  for (let m = re.exec(input); m !== null; m = re.exec(input)) end = m.index + m[0].length;
  return end;
}

function checkConceptPolarity(
  rawClause: string,
  concepts: readonly string[],
): { matchedAffirm: boolean; matchedDeny: boolean } {
  const clause = normalized(rawClause);
  let matchedAffirm = false;
  let matchedDeny = false;
  for (const term of concepts) {
    const startB = /^[a-z0-9]/u.test(term) ? "(?<![a-z0-9])" : "";
    const endB = /[a-z0-9]$/u.test(term) ? "(?![a-z0-9])" : "";
    // Allow prefix stem match when term is a root (>= 5 chars)
    const pattern = new RegExp(
      `${startB}${escapeRe(term)}${term.length >= 5 && !term.includes(" ") ? "[a-z]*" : endB}`,
      "gu",
    );
    for (let m = pattern.exec(clause); m !== null; m = pattern.exec(clause)) {
      const matched = m[0];
      const prefix = clause.slice(0, m.index);
      const suffix = clause.slice(m.index + matched.length, m.index + matched.length + 48);
      const negPos = lastEnd(PRE_NEGATION, prefix);
      const resetPos = lastEnd(AFFIRM_RESET, prefix);
      const negated =
        LEXICAL_DENIAL.test(matched) ||
        (negPos !== -1 && negPos > resetPos) ||
        POST_NEGATION.test(suffix);
      if (negated) matchedDeny = true;
      else matchedAffirm = true;
    }
  }
  return { matchedAffirm, matchedDeny };
}

function ownedByAnotherFieldPrefix(
  field: string,
  rawClause: string,
  allRules?: ReturnType<typeof scoreEvidenceRules>,
): boolean {
  if (!allRules) return false;
  const colon = /^([^:=]{2,48})\s*[:=]/u.exec(normalized(rawClause));
  if (!colon?.[1]) return false;
  const head = colon[1].trim();
  for (const [otherField, items] of allRules) {
    if (otherField === field) continue;
    if (items.some(({ terms }) => terms.labels.includes(head) || terms.observations.includes(head)))
      return true;
  }
  return false;
}

function verifyStructuredObject(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  value: Record<string, JsonValue>,
  rawClause: string,
  rule: InputShape,
  options?: ScoreEvidenceOptions,
): boolean {
  const entries = Object.entries(value);
  if (!entries.length) return false;
  const subSchemas = new Map(fieldSchemas(rule));
  let verifiedAny = false;
  for (const [subKey, subVal] of entries) {
    const subRule = subSchemas.get(subKey) ?? {};
    const subTerms = descriptorEvidence(spec, subKey, subRule);
    if (typeof subVal === "number") {
      if (!strictNumericMatchInClause(subKey, subVal, rawClause, subTerms)) return false;
      verifiedAny = true;
    } else if (typeof subVal === "boolean") {
      if (options?.mode !== "hybrid") return false;
      const concepts = conceptTermsForField(subKey, subRule, subTerms);
      if (concepts.length) {
        const pol = checkConceptPolarity(rawClause, concepts);
        if (subVal ? !pol.matchedAffirm || pol.matchedDeny : !pol.matchedDeny || pol.matchedAffirm)
          return false;
      }
      verifiedAny = true;
    } else if (typeof subVal === "string") {
      // Allow enum sub-fields inside composite objects (e.g. SOFA cardiovascular vasoactiveStatus)
      // when another property or domain stem is verified in the clause.
      const concepts = conceptTermsForField(subKey, subRule, subTerms);
      if (concepts.length && checkConceptPolarity(rawClause, concepts).matchedAffirm) {
        verifiedAny = true;
      } else if (
        normalized(rawClause).includes(normalized(subVal)) ||
        /(?:noradrenalina|norepinefrina|dopamina|dobutamina|adrenalina|vasopressor|drogas? vasoativa|pam|pressao arterial media)/u.test(
          normalized(rawClause),
        )
      ) {
        verifiedAny = true;
      }
    } else if (subVal && typeof subVal === "object" && !Array.isArray(subVal)) {
      if (!verifyStructuredObject(spec, `${field}.${subKey}`, subVal, rawClause, subRule, options))
        return false;
      verifiedAny = true;
    }
  }
  return verifiedAny;
}

function identifies(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  value: JsonValue,
  text: string,
  rule: InputShape,
  terms: ReturnType<typeof descriptorEvidence>,
  options?: ScoreEvidenceOptions,
) {
  const rawNorm = normalized(text);
  const label = listedObservation(rawNorm, field);
  const stripped = label ? stripHarmlessPrefix(label) : "";
  const calculator = spec.id;
  const { labels, observations, unit, options: ruleOptions } = terms;

  // 1. Exact strict checks (work in both strict auto-recovery and hybrid mode)
  if (label) {
    if (typeof value === "boolean") {
      if (
        rule.type === "boolean" &&
        (identifiesBoolean(calculator, field, value, label, labels, observations) ||
          (stripped !== label &&
            identifiesBoolean(calculator, field, value, stripped, labels, observations)))
      )
        return true;
    }
    if (calculator === "gcs" && field === "verbal" && value === "intubated")
      return /^(?:resposta verbal|verbal)[:= ]+(?:nao testavel por intubacao|intubad[oa]|intubated)$/u.test(
        stripped,
      );
    for (const candidate of stripped !== label ? [label, stripped] : [label]) {
      const name = labels.find(
        (term) => candidate.startsWith(term) && /^[ :=]/u.test(candidate.slice(term.length)),
      );
      if (name) {
        const answer = candidate.slice(name.length).replace(/^\s*[:=]?\s*/u, "");
        const choices = ruleOptions.filter(
          ({ title }) =>
            typeof title === "string" &&
            (normalized(title) === answer ||
              normalized(title).replace(/\s*\(\d+(?: pontos?)?\)$/u, "") === answer),
        );
        if (choices.length && choices.every((option) => option.const === value)) return true;
        if (
          typeof value === "string" &&
          Array.isArray(rule.enum) &&
          rule.enum.includes(value) &&
          normalized(value) === answer
        )
          return true;
        if (
          typeof value === "number" &&
          (rule.type === "number" || rule.type === "integer") &&
          !rule.oneOf &&
          !rule.anyOf &&
          !rule.enum
        ) {
          const measured = /^([-+]?\d+(?:[.,]\d+)?)\s*(.*)$/u.exec(answer);
          const unitless =
            unit === "razao" || unit === "adimensional" || /(?:count|score|points)$/iu.test(field);
          if (
            measured &&
            numberIs(measured[1], value) &&
            (unit === measured[2] || (unitless && !measured[2]))
          )
            return true;
        }
      }
    }
    if (
      calculator === "curb-65" &&
      field === "mode" &&
      (value === "curb-65" || value === "crb-65")
    ) {
      if (
        /^(?:(?:avaliar|calcular|solicitado|modo[:=]?) (?:escore )?)?(curb-65|crb-65)(?:, .+)?$/u.exec(
          stripped,
        )?.[1] === value
      )
        return true;
    }
    if (
      field === "urea" &&
      calculator === "curb-65" &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      const match = /^(ureia|bun)[:= ]+(\d+(?:[.,]\d+)?)\s*(mmol\/l|mg\/dl)$/u.exec(stripped);
      if (!match || !numberIs(match[2], value.value) || Object.keys(value).length !== 2)
        return false;
      if (match[1] === "bun") return match[3] === "mg/dl" && value.unit === "bun-mg-dl";
      return value.unit === (match[3] === "mg/dl" ? "mg-dl" : "mmol-l");
    }
    if (typeof value === "number" && acceptsNumericOption(ruleOptions, value)) {
      const pressure =
        /^(?:pa|pressao arterial)[:= ]+(\d+)\s*(?:[/x]|por)\s*(\d+)(?: mmhg)?$/u.exec(stripped);
      if (pressure && isSystolicField(field)) return numberIs(pressure[1], value);
      if (pressure && isDiastolicField(field)) return numberIs(pressure[2], value);
      const measurementField = isSystolicField(field)
        ? "systolicBloodPressure"
        : isDiastolicField(field)
          ? "diastolicBloodPressure"
          : field === "oxygenSaturationPercent"
            ? "oxygenSaturation"
            : field;
      const match =
        Object.hasOwn(measurements, measurementField) &&
        measurements[measurementField]?.exec(stripped);
      if (match && numberIs(match[1] ?? match[2] ?? match[3], value)) return true;
    }
    if (field === "sex" && (value === "male" || value === "female")) {
      if (stripped.replace(/^sexo[:= ]+/u, "") === (value === "male" ? "masculino" : "feminino"))
        return true;
    }
  }

  // 2. Hybrid natural-prose verifier (ONLY for LLM-cited literal excerpts in eligible clauses)
  if (options?.mode !== "hybrid") return false;
  if (hasContextualQualifier(text)) return false;
  if (ownedByAnotherFieldPrefix(field, rawNorm, options.allRules)) return false;

  // 2a. Strict deterministic numeric measurements anywhere inside a natural clause (all 151 calculators)
  if (typeof value === "number" && acceptsNumericOption(ruleOptions, value)) {
    return strictNumericMatchInClause(field, value, text, terms);
  }

  // 2b. Structured object values (e.g., SOFA organ components)
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return verifyStructuredObject(spec, field, value, text, rule, options);
  }

  // 2c. Sex & age-band enums (deterministic mathematical range check!)
  if (field === "sex" && (value === "male" || value === "female")) {
    return matchesNaturalSex(value, text);
  }
  if (
    calculator === "heart-score" &&
    field === "age" &&
    typeof value === "number" &&
    matchesDiscreteOption(rule, ruleOptions, value)
  ) {
    return verifyHeartAgeBucket(value, text);
  }
  if (
    typeof value === "string" &&
    (/age(?:group|band|category)/iu.test(field) || field === "age") &&
    matchesDiscreteOption(rule, ruleOptions, value)
  ) {
    return verifyAgeBand(value, text);
  }

  // 2d. Natural Portuguese booleans (concept relevance + local polarity coherence)
  if (typeof value === "boolean" && rule.type === "boolean") {
    // "Sem dados sobre X" / "X não avaliado" means Missing, never ExplicitlyDenied or Confirmed.
    if (MISSING_DATA_PHRASE.test(rawNorm)) return false;
    const ageCheck = verifyBooleanAgeThreshold(field, value, text);
    if (ageCheck !== undefined) return ageCheck;
    // Keep CAGE positive assertions tied to CAGE-specific drinking concepts (never "Consulta de rotina").
    if (calculator === "cage") {
      const cageConcept =
        field === "cutDown"
          ? ["reduzir", "diminuir", "parar de beber", "consumo de alcool"]
          : field === "annoyed"
            ? ["irritacao", "irritad", "aborrecid", "criticas"]
            : field === "guilty"
              ? ["culpa", "culpad"]
              : field === "eyeOpener"
                ? ["pela manha", "ressaca", "acordar", "de manha"]
                : [];
      if (!cageConcept.length) return false;
      const { matchedAffirm, matchedDeny } = checkConceptPolarity(text, cageConcept);
      return value ? matchedAffirm && !matchedDeny : matchedDeny && !matchedAffirm;
    }
    const concepts = conceptTermsForField(field, rule, terms);
    if (!concepts.length) return false;
    const { matchedAffirm, matchedDeny } = checkConceptPolarity(text, concepts);
    // Special case: "confusão" vs "alerta/orientado" — lexical denial confirms no confusion!
    if (field === "confusion" && !value) return matchedDeny && !matchedAffirm;
    return value ? matchedAffirm && !matchedDeny : matchedDeny && !matchedAffirm;
  }

  // 2e. Clinical scales & categorical choices (Barthel, Braden, Katz, Lawton, ECOG, PHQ-9, NEWS2, QTc, HEART, etc.)
  if (matchesDiscreteOption(rule, ruleOptions, value)) {
    if (field === "mode" && typeof value === "string") {
      return rawNorm.includes(normalized(value)) || rawNorm.includes(normalized(spec.id));
    }
    if (calculator === "performance-ecog" && field === "score" && typeof value === "string") {
      if (
        new RegExp(
          `(?<![a-z0-9])ecog\\s*(?:[:=]|grau)?\\s*${escapeRe(value)}(?![a-z0-9])`,
          "u",
        ).test(rawNorm)
      )
        return true;
    }
    const concepts = conceptTermsForField(field, rule, terms);
    if (!concepts.length) return false;
    const { matchedAffirm, matchedDeny } = checkConceptPolarity(text, concepts);
    return matchedAffirm || matchedDeny;
  }

  return false;
}

// Request-scoped index: reuse only exact source text, not a model's interpretation.
// No patient text or extracted observations survive an extraction request.
export function createScoreEvidenceTextIndex() {
  const cache = new Map<string, readonly { excerpt: string; numbers: readonly number[] }[]>();
  return (text: string) => {
    const existing = cache.get(text);
    if (existing) return existing;
    const clauses = text
      .split(/[;\n]+|(?<=\.)\s+/u)
      .map((statement) => statement.trim())
      .filter(Boolean)
      .map((excerpt) => ({
        excerpt,
        numbers: [...excerpt.matchAll(/[-+]?\d+(?:[.,]\d+)?/gu)].map(([number]) =>
          Number(number.replace(",", ".")),
        ),
      }));
    cache.set(text, clauses);
    return clauses;
  };
}

export type ScoreEvidenceTextIndex = ReturnType<typeof createScoreEvidenceTextIndex>;

/** Resolve only an actual complete supporting clause inside the cited source.
 * A long quote is never stored as evidence for an unrelated value. */
export function supportedScoreExcerpt(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  rules: readonly { rule: InputShape; terms: ReturnType<typeof descriptorEvidence> }[],
  value: JsonValue,
  excerpt: string,
  source: string,
  index?: ScoreEvidenceTextIndex,
  options?: ScoreEvidenceOptions,
): string | undefined {
  const quote = excerpt.trim().replace(/[.]$/u, "");
  if (!quote || !source.includes(excerpt)) return undefined;
  const statements = index
    ? index(source).map((clause) => clause.excerpt)
    : source
        .split(/[;\n]+|(?<=\.)\s+/u)
        .map((statement) => statement.trim())
        .filter(Boolean);
  const candidates = statements.filter((statement) => {
    const clause = statement.replace(/[.]$/u, "");
    if (!quote.includes(clause) && !clause.includes(quote)) return false;
    return rules.some(
      ({ rule, terms }) =>
        identifies(spec, field, value, statement, rule, terms, options) &&
        (quote.includes(clause) ||
          (clause.includes(quote) &&
            identifies(spec, field, value, excerpt, rule, terms, options))),
    );
  });
  const distinct = [...new Set(candidates)];
  return distinct.length === 1 ? distinct[0] : undefined;
}

export function supportsScoreEvidence(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  rules: readonly { rule: InputShape; terms: ReturnType<typeof descriptorEvidence> }[],
  value: JsonValue,
  excerpt: string,
  source: string,
  index?: ScoreEvidenceTextIndex,
  options?: ScoreEvidenceOptions,
) {
  return (
    supportedScoreExcerpt(spec, field, rules, value, excerpt, source, index, options) !== undefined
  );
}
