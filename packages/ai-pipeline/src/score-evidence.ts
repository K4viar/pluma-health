import { normalizeLabUnit } from "@pluma/contracts/clinical/lab-measurement";
import type { JsonValue } from "@pluma/contracts/shared";
import { fieldSchemas, type InputShape } from "@pluma/medcalc-core/calculator-fields";
import type { LeanCalculatorCatalogEntry } from "@pluma/medcalc-core/lean/index";
import { foldPtBr } from "@pluma/shared/text";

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
  isReceivingKidneyReplacementTherapy: ["terapia renal substitutiva", "diálise"],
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

const NUMERIC_UNIT_SUFFIX_RE =
  /(?:MmHg|MgDl|MmolL|MeqL|MEqL|Gdl|GDl|Bpm|Percent|10e9L|10e3uL|PerMm3|KgM2|MlDay|MlMin|UmolL|Fraction|Kg|Cm|Ms|C)$/u;

// Canonical base Portuguese aliases for numeric measurements across the 151 Lean calculators.
// Unit suffixes (e.g. MmHg, MgDl, MmolL, Gdl, Bpm, Percent, 10e9L, KgM2, MlDay) are stripped before lookup.
const numericFieldAliases: Readonly<Record<string, readonly string[]>> = {
  ageYears: ["idade"],
  age: ["idade"],
  respiratoryRate: ["fr", "frequencia respiratoria"],
  heartRate: ["fc", "frequencia cardiaca", "pulso"],
  systolicBloodPressure: ["pas", "pressao arterial sistolica", "pressao sistolica", "sistolica"],
  systolicBp: ["pas", "pressao arterial sistolica", "pressao sistolica", "sistolica"],
  diastolicBloodPressure: [
    "pad",
    "pressao arterial diastolica",
    "pressao diastolica",
    "diastolica",
  ],
  diastolicBp: ["pad", "pressao arterial diastolica", "pressao diastolica", "diastolica"],
  temperature: ["temperatura", "temperatura corporal", "tax", "temp"],
  oxygenSaturation: ["spo2", "saturacao de oxigenio", "saturacao periferica", "saturacao", "sato2"],
  spo2: ["spo2", "saturacao de oxigenio", "saturacao periferica", "saturacao", "sato2"],
  weight: ["peso", "peso atual", "peso corporal"],
  height: ["altura", "estatura"],
  bmi: ["imc", "indice de massa corporal"],
  serumCreatinine: ["creatinina serica", "creatinina"],
  creatinine: ["creatinina serica", "creatinina"],
  totalCholesterol: ["colesterol total", "ct"],
  hdl: ["hdl-c", "colesterol hdl", "hdl"],
  hdlCholesterol: ["hdl-c", "colesterol hdl", "hdl"],
  triglycerides: ["triglicerideos", "triglicerides", "tg"],
  hba1c: ["hba1c", "hemoglobina glicada"],
  inr: ["inr", "rni"],
  plateletCount: ["plaquetas", "plq"],
  platelets: ["plaquetas", "plq"],
  bilirubin: ["bilirrubina total", "bilirrubina", "bt"],
  bilirubinTotal: ["bilirrubina total", "bilirrubina", "bt"],
  albumin: ["albumina serica", "albumina"],
  serumAlbumin: ["albumina serica", "albumina"],
  sodium: ["sodio serico", "sodio"],
  potassium: ["potassio serico", "potassio"],
  calcium: ["calcio total", "calcio serico", "calcio"],
  totalCalcium: ["calcio total", "calcio serico", "calcio"],
  glucose: ["glicemia", "glicose"],
  hemoglobin: ["hemoglobina", "hb"],
  wbc: ["leucocitos", "leuco", "wbc"],
  qt: ["intervalo qt", "qt"],
  qrsDuration: ["duracao do qrs", "duracao qrs", "qrs"],
  rr: ["intervalo rr", "rr"],
  glasgow: ["glasgow", "escala de coma de glasgow", "gcs"],
  glasgowComaScale: ["glasgow", "escala de coma de glasgow", "gcs"],
  rassScore: ["rass"],
  sofaScore: ["escore sofa", "sofa"],
  cigarettesPerDay: ["cigarros por dia", "cigarros/dia", "cigarros dia"],
  yearsSmoked: ["anos fumados", "anos de tabagismo", "tempo de tabagismo"],
  pao2: ["pao2"],
  fio2: ["fio2"],
  pao2Fio2Ratio: ["pao2/fio2", "relacao pao2/fio2", "p/f", "relacao p/f"],
  meanArterialPressure: ["pam", "pressao arterial media"],
  map: ["pam", "pressao arterial media"],
  urineOutput: ["diurese", "debito urinario"],
};

// Positive-state Portuguese clinical concept stems for boolean & categorical/scale fields
// aligned with actual Lean calculator keys.
const fieldConceptAliases: Readonly<Record<string, readonly string[]>> = {
  // Cardiovascular / CHA2DS2-VASc / HAS-BLED
  congestiveHeartFailure: [
    "insuficiencia cardiaca",
    "ic",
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
    "funcao renal alterada",
    "alteracao renal",
    "disfuncao renal",
    "doenca renal",
    "insuficiencia renal",
    "drc",
    "lesao renal",
    "dialise",
    "hemodialise",
    "transplante renal",
    "creatinina elevada",
    "creatinina alterada",
  ],
  abnormalLiverFunction: [
    "funcao hepatica alterada",
    "alteracao hepatica",
    "disfuncao hepatica",
    "doenca hepatica",
    "insuficiencia hepatica",
    "hepatopatia",
    "cirrose",
    "bilirrubina elevada",
    "transaminases elevadas",
    "hiperbilirrubinemia",
  ],
  bleedingHistoryOrPredisposition: ["sangramento", "hemorragia", "hemorragic", "anemia"],
  labileInr: [
    "inr labil",
    "rni labil",
    "inr instavel",
    "rni instavel",
    "inr fora da faixa",
    "rni fora da faixa",
    "inr alterado",
    "rni alterado",
    "inr elevado",
    "rni elevado",
    "inr alto",
    "rni alto",
    "ttr baixo",
    "ttr < 60",
    "ttr <60",
  ],
  drugsPredisposingBleeding: [
    "aine",
    "aines",
    "anti-inflamatorio",
    "antiinflamatorio",
    "antiplaquetario",
    "antiagregante",
    "antiagregante plaquetario",
    "aas",
    "acido acetilsalicilico",
    "aspirina",
    "clopidogrel",
    "prasugrel",
    "ticagrelor",
    "predispoe a sangramento",
    "farmacos que predispoem",
  ],
  alcoholUse: ["alcool", "etilismo", "bebida", "cerveja", "vinho", "destilado"],
  // CKD-EPI / NEWS2 / Sepsis / Obstetrical / Trauma / SOFA
  isPregnant: ["gestacao", "gestante", "gravida", "gravidez", "beta-hcg"],
  hasUnstableCreatinine: [
    "creatinina instavel",
    "lesao renal aguda",
    "lra",
    "variacao aguda",
    "mudanca rapida",
    "piora aguda da funcao renal",
    "elevacao aguda da creatinina",
  ],
  isReceivingKidneyReplacementTherapy: [
    "terapia renal substitutiva",
    "hemodialise",
    "dialise peritoneal",
    "dialise",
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
  supplementalOxygen: [
    "oxigenio suplementar",
    "oxigenioterapia",
    "cateter nasal",
    "mascara de oxigenio",
    "mascara nao reinalante",
    "mascara venturi",
    "o2 suplementar",
    "suporte de oxigenio",
    "oxigenio",
    "o2",
  ],
  respiratorySupport: [
    "suporte respiratorio",
    "ventilacao mecanica",
    "intubad",
    "vni",
    "ventilacao nao invasiva",
    "suporte ventilatorio",
    "iot",
    "tubo orotraqueal",
  ],
  spo2Scale: ["escala 1", "escala 2", "hipercapn", "retentor", "dpoc", "spo2", "saturacao"],
  consciousness: [
    "consciencia",
    "alerta",
    "orientad",
    "confus",
    "sonolent",
    "torpor",
    "estupor",
    "coma",
    "acvpu",
    "avpu",
    "lucid",
    "glasgow",
  ],
  confusion: ["confusao", "confuso", "confusa", "desorientad"],
  rhythmContext: [
    "ritmo",
    "sinusal",
    "regular",
    "marca-passo",
    "marcapasso",
    "fibrilacao",
    "flutter",
  ],
  // Padua / VTE
  activeCancer: ["cancer", "neoplasia", "tumor", "linfoma", "leucemia", "quimioterapia", "metast"],
  previousVte: ["tev", "tvp", "tep", "trombose", "embolia pulmonar", "tromboembolismo"],
  reducedMobility: [
    "mobilidade reduzida",
    "reducao de mobilidade",
    "reducao da mobilidade",
    "restricao de mobilidade",
    "nao deambula",
    "incapaz de deambular",
    "acamad",
    "repouso no leito",
    "restrito ao leito",
    "imobilizad",
    "imobilidade",
  ],
  thrombophilia: ["trombofilia"],
  recentTraumaOrSurgery: ["trauma", "cirurgia", "cirurgic", "pos-operatorio"],
  heartOrRespFailure: [
    "insuficiencia cardiaca",
    "insuficiencia respiratoria",
    "dpoc",
    "descompensad",
  ],
  acuteMiOrStroke: ["infarto", "iam", "avc"],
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
  score: ["ecog", "performance"],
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
  // SoreThroat (Centor / McIsaac / FeverPAIN) / Alvarado / GELF / HEART
  historyOfTemperatureGt38: ["febre", "febril", "temperatura > 38", "temperatura >38"],
  reportedOrMeasuredTemperatureGt38: ["febre", "febril", "temperatura > 38", "temperatura >38"],
  feverLast24Hours: ["febre", "febril", "temperatura > 38", "temperatura >38"],
  tonsillarExudate: ["exsudato", "amigdal", "placas"],
  tonsillarExudateOrSwelling: ["exsudato", "amigdal", "placas", "hipertrofia amigdaliana"],
  severelyInflamedTonsils: ["amigdal", "inflamacao amigdaliana", "amigdalite intensa"],
  tenderAnteriorCervicalNodes: ["linfonodo", "adenopatia", "linfonodomegalia", "ganglio"],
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
  hasAnyMassGreaterThan7Cm: ["massa", "bulky", "volumosa"],
  hasCytopenia: ["citopenia", "anemia", "plaquetopenia", "leucopenia"],
  hasElevatedLdhOrBeta2Microglobulin: ["ldh", "desidrogenase", "beta-2", "beta2"],
  history: ["dor toracica", "precordial", "angina", "historia", "tipica", "atipica", "suspeit"],
  ecg: [
    "ecg",
    "eletrocardiograma",
    "infradesnivelamento",
    "supradesnivelamento",
    "onda t",
    "repolarizacao",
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
    "fatores de risco",
    "aterosclerose",
    "infarto",
    "dac",
  ],
  troponin: ["troponina", "tropo", "lsn"],
};

// Positive-worded normal/opposite states that lexically negate the field (XOR'd with local negation).
// Never place pre-negated phrases ("sem ...", "nao ...") here; negation words are handled by polarity.
const fieldLexicalDenials: Readonly<Record<string, readonly string[]>> = {
  confusion: ["alerta", "lucid", "orientad"],
  hasUnstableCreatinine: [
    "creatinina estavel",
    "funcao renal estavel",
    "creatinina mantida",
    "creatinina sem variacao",
  ],
  supplementalOxygen: ["ar ambiente", "em aa"],
  reducedMobility: [
    "deambulando normalmente",
    "deambulacao preservada",
    "deambulacao normal",
    "deambula normalmente",
    "deambula sem ajuda",
    "deambula sem restricoes",
    "mobilidade preservada",
    "mobilidade normal",
  ],
  abnormalRenalFunction: [
    "funcao renal normal",
    "funcao renal preservada",
    "creatinina normal",
    "rins normais",
  ],
  abnormalLiverFunction: [
    "funcao hepatica normal",
    "funcao hepatica preservada",
    "enzimas hepaticas normais",
    "bilirrubina normal",
  ],
  labileInr: [
    "inr na faixa terapeutica",
    "rni na faixa terapeutica",
    "inr estavel",
    "rni estavel",
    "inr normal",
    "rni normal",
    "inr adequado",
    "rni adequado",
    "ttr adequado",
  ],
  historyOfTemperatureGt38: ["afebril"],
  reportedOrMeasuredTemperatureGt38: ["afebril"],
  feverLast24Hours: ["afebril"],
  coughAbsent: ["tosse"],
  noCoughOrCoryza: ["tosse", "coriza"],
};

// Normalize text while stripping emails/URLs and bereavement phrases that falsely trigger
// third-party or example qualifiers.
export function normalizeQualifierText(text: string): string {
  return foldPtBr(text.replace(/(?<!\S)[^\s@]+@[^\s@]+/gu, " ").replace(/https?:\/\/\S+/gu, " "))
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
    `(?:exame|resultado|valor|dado|relato|laudo)s?\\s+d[aeo]\\s+${RELATIVE_NOUN}|` +
    `${RELATIVE_NOUN}(?:\\s*[:=]|\\s+(?:acompanhante\\s+)?(?:teve|tinha|tem|apresenta|apresentou|fez|com\\s+(?:febre|dor|pressao|hipertensao|diabetes|alergia|ardor|tosse|sintoma|exame|resultado)))|` +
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
    `hipotese(?!\\s+diagnostica)|hipotetic[oa]|por exemplo|como exemplo|exemplo\\s*[:=]|meta de|alvo de|valor de referencia|limite de referencia|suponha` +
    `)(?![a-z0-9])`,
  "u",
);

export function hasContextualQualifier(text: string): boolean {
  return contextualAttributionOrRecency.test(normalizeQualifierText(text));
}

function normalized(text: string): string {
  return foldPtBr(text).replace(/\s+/gu, " ").trim().replace(/[.!]$/u, "").trimEnd();
}

function splitClauses(text: string): string[] {
  return text
    .split(/[;\n]+|(?<=\.)\s+/u)
    .map((statement) => statement.trim())
    .filter(Boolean);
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
  MeqL: "mEq/L",
  MEqL: "mEq/L",
  Bpm: "bpm",
  GDl: "g/dL",
  Gdl: "g/dL",
  "10e9L": "10^9/L",
  "10e3uL": "10^3/µL",
  PerMm3: "células/mm³",
  KgM2: "kg/m²",
  MlDay: "mL/dia",
  MlMin: "mL/min",
  UmolL: "µmol/L",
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

const CANONICAL_UNIT_MAP: Readonly<Record<string, string>> = {
  ºc: "°c",
  "°c": "°c",
  c: "°c",
  ºf: "°f",
  "°f": "°f",
  f: "°f",
  irpm: "irpm",
  rpm: "irpm",
  ipm: "irpm",
  "incursoes/min": "irpm",
  bpm: "bpm",
  "batimentos/min": "bpm",
  mmhg: "mmhg",
  "mg/dl": "mg/dl",
  "mg/l": "mg/l",
  "mmol/l": "mmol/l",
  "meq/l": "mmol/l",
  "µmol/l": "µmol/l",
  "umol/l": "µmol/l",
  "mmol/mol": "mmol/mol",
  "g/dl": "g/dl",
  "g/l": "g/l",
  ms: "ms",
  milissegundos: "ms",
  s: "s",
  seg: "s",
  segundos: "s",
  min: "min",
  minuto: "min",
  minutos: "min",
  "%": "%",
  porcento: "%",
  kg: "kg",
  g: "g",
  gramas: "g",
  lb: "lb",
  lbs: "lb",
  libras: "lb",
  cm: "cm",
  m: "m",
  metro: "m",
  metros: "m",
  "kg/m2": "kg/m2",
  "celulas/mm3": "celulas/mm3",
  "celulas/ul": "celulas/mm3",
  "celulas/µl": "celulas/mm3",
  "/mm3": "celulas/mm3",
  "/ul": "celulas/mm3",
  "/µl": "celulas/mm3",
  "10^9/l": "10^9/l",
  "x10^9/l": "10^9/l",
  "x109/l": "10^9/l",
  "mil/mm3": "10^9/l",
  "k/ul": "10^9/l",
  "10^3/ul": "10^9/l",
  "10^3/µl": "10^9/l",
  "103/ul": "10^9/l",
  "103/µl": "10^9/l",
  "10^3/mm3": "10^9/l",
  "103/mm3": "10^9/l",
  "u/l": "u/l",
  "ui/l": "u/l",
  "iu/l": "u/l",
  mcg: "mcg",
  "mcg/kg/min": "mcg/kg/min",
  mg: "mg",
  ml: "ml",
  "ml/dia": "ml/dia",
  "ml/day": "ml/dia",
  "ml/24h": "ml/dia",
  "ml/min": "ml/min",
  "l/min": "l/min",
};

function normalizeUnitKey(raw: string): string {
  const lab = normalizeLabUnit(raw);
  return foldPtBr((lab ?? raw).replace(/μ/gu, "µ"))
    .replace(/\s+/gu, "")
    .replace(/²/gu, "2")
    .replace(/³/gu, "3");
}

function canonicalUnit(raw: string | undefined): string {
  if (!raw) return "";
  const key = normalizeUnitKey(raw);
  return Object.hasOwn(CANONICAL_UNIT_MAP, key) ? CANONICAL_UNIT_MAP[key]! : key;
}

function recognizedCanonicalUnit(raw: string | undefined): string {
  if (!raw) return "";
  const key = normalizeUnitKey(raw);
  return Object.hasOwn(CANONICAL_UNIT_MAP, key) ? CANONICAL_UNIT_MAP[key]! : "";
}

function isSystolicField(field: string): boolean {
  return /^(?:systolic|pas|sbp)/iu.test(field);
}

function isDiastolicField(field: string): boolean {
  return /^(?:diastolic|pad|dbp)/iu.test(field);
}

function numericAliasKey(field: string): string {
  if (Object.hasOwn(numericFieldAliases, field)) return field;
  const stripped = field.replace(NUMERIC_UNIT_SUFFIX_RE, "");
  return Object.hasOwn(numericFieldAliases, stripped) ? stripped : field;
}

function numericLabelsForField(
  field: string,
  terms: ReturnType<typeof descriptorEvidence>,
): readonly string[] {
  const aliasKey = numericAliasKey(field);
  const extra = Object.hasOwn(numericFieldAliases, aliasKey)
    ? (numericFieldAliases[aliasKey] ?? [])
    : [];
  return [...new Set([...extra, ...terms.labels])]
    .map(normalized)
    .filter((label) => label.length >= 2)
    .toSorted((a, b) => b.length - a.length);
}

function expectedNumericUnit(field: string, terms: ReturnType<typeof descriptorEvidence>): string {
  if (terms.unit) return canonicalUnit(terms.unit);
  if (/permm3/iu.test(field)) return "celulas/mm3";
  if (/platelet|10e9l|10e3ul/iu.test(field) || field === "wbc") return "10^9/l";
  if (/umoll/iu.test(field)) return "µmol/l";
  if (/mmoll|meql/iu.test(field)) return "mmol/l";
  if (/mgdl/iu.test(field)) return "mg/dl";
  if (/gdl/iu.test(field)) return "g/dl";
  if (/kgm2|bmi/iu.test(field)) return "kg/m2";
  if (/mlday/iu.test(field) || field === "urineOutput") return "ml/dia";
  if (/mlmin/iu.test(field)) return "ml/min";
  if (isSystolicField(field) || isDiastolicField(field) || /map|meanarterialpressure/iu.test(field))
    return "mmhg";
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
  if (field.endsWith("Ms") || field.endsWith("ms")) return "ms";
  return "";
}

const PRE_NUMERIC_NEGATION = /\b(?:nega|negou|sem|nao ha|nao apresenta)\s*$/u;
const RANGE_OR_DISJUNCTION = /^(?:\s*[-–]\s*\d|\s+a\s+[-+]?\d|\s*±\s*\d|\s+ou\s+[-+]?\d)/u;

function strictNumericMatchInClause(
  field: string,
  value: number,
  rawClause: string,
  terms: ReturnType<typeof descriptorEvidence>,
  extraLabels: readonly string[] = [],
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
      const start = m.index ?? 0;
      const end = start + m[0].length;
      const before = clause.slice(Math.max(0, start - 24), start);
      const after = clause.slice(end, end + 24);
      if (
        PRE_NUMERIC_NEGATION.test(before) ||
        /^\s*(?:ou\s+\d+\s*(?:[/x]|por)\s*\d+|(?:[-–]|a)\s+\d+\s*(?:[/x]|por)\s*\d+)/u.test(after)
      ) {
        return false;
      }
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

  const labels = extraLabels.length
    ? [
        ...new Set([...extraLabels.map(normalized), ...numericLabelsForField(field, terms)]),
      ].toSorted((a, b) => b.length - a.length)
    : numericLabelsForField(field, terms);
  if (!labels.length) return false;
  const expectedUnit = expectedNumericUnit(field, terms);
  const labelAlt = labels.map((label) => RegExp.escape(label)).join("|");
  // Match `<label> [atual|serica|total] [de|:=| ] <optional comparator> <number> [optional unit]`
  const pattern = new RegExp(
    `(?<![a-z0-9])((?:${labelAlt})(?:\\s+(?:atual|seric[ao]|total|corporal|periferic[ao]))?(?:\\s*(?:[:=]|de))?\\s*)([<>≤≥]?\\s*[-+]?\\d+(?:[.,]\\d+)?)(?:\\s*([a-zµμ%°º/][a-zµμ%°º²³/^0-9.-]*|10[\\^³][0-9]*/[a-zµμ0-9³]+))?`,
    "gu",
  );
  const hits: { num: number; unit: string }[] = [];
  for (const m of clause.matchAll(pattern)) {
    const prefixPart = m[1] ?? "";
    const rawNum = (m[2] ?? "").trim();
    const rawUnit = (m[3] ?? "").replace(/[.,;:]+$/u, "");
    const start = m.index ?? 0;
    const numEnd = start + prefixPart.length + (m[2] ?? "").length;
    const end = start + m[0].length;
    // Reject threshold inequalities (<5%, >=10)
    if (/^[<>≤≥]/u.test(rawNum)) return false;
    // Reject negated measurement right before the label ("nega creatinina 1,4 mg/dL")
    const before = clause.slice(Math.max(0, start - 24), start);
    if (PRE_NUMERIC_NEGATION.test(before)) return false;
    // Reject numeric ranges & disjunctions right after the number OR after the unit
    const afterNum = clause.slice(numEnd, numEnd + 24);
    const afterUnit = clause.slice(end, end + 24);
    if (RANGE_OR_DISJUNCTION.test(afterNum) || RANGE_OR_DISJUNCTION.test(afterUnit)) return false;
    hits.push({ num: Number(rawNum.replace(",", ".")), unit: rawUnit });
  }
  if (!hits.length) return false;
  // Reject conflicting values for the same field inside one clause
  const distinctValues = new Set(hits.map((h) => h.num));
  if (distinctValues.size !== 1 || !distinctValues.has(value)) return false;

  const matched = hits[0]!;
  const foundUnit = recognizedCanonicalUnit(matched.unit);
  if (foundUnit && expectedUnit && foundUnit !== expectedUnit) return false;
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

const AGE_BEFORE_EXCLUDE =
  /(?:<=|>=|<|>|≤|≥|\d\s*[-–]|\b(?:menor(?:es)?\s+(?:que|de|ou\s+igual\s+a)|maior(?:es)?\s+(?:que|de|ou\s+igual\s+a)|acima\s+de|abaixo\s+de|ate|pelo\s+menos|no\s+minimo|no\s+maximo|menos\s+de|mais\s+de|ha|por|durante|desde(?:\s+os)?|entre|\d+\s+a))\s*$/u;
const AGE_AFTER_EXCLUDE =
  /^\s*(?:(?:-\s*)?macos?|atras|de\s+(?:tabagismo|fumo|evolucao|diagnostico|historia|doenca|uso|tratamento|idade\s+gestacional|seguimento|acompanhamento|duracao))\b/u;

function isExcludedAgeContext(clause: string, numStart: number, matchEnd: number): boolean {
  const beforeNum = clause.slice(Math.max(0, numStart - 32), numStart);
  if (AGE_BEFORE_EXCLUDE.test(beforeNum)) return true;
  const afterMatch = clause.slice(matchEnd, matchEnd + 40);
  if (AGE_AFTER_EXCLUDE.test(afterMatch)) return true;
  return false;
}

function extractExplicitAges(rawClause: string): readonly number[] {
  const clause = normalized(rawClause);
  const ages = new Set<number>();
  const numericAgeRe =
    /(?<![a-z0-9])(?:(idade(?:\s+de)?\s*[:= ]\s*)(\d+)(?:\s*anos)?|((?:paciente|homem|mulher|idoso|idosa|gestante|crianca|adolescente)(?:\s+de)?\s+)(\d+)\s*anos|()(\d+)\s*anos)(?![a-z0-9])/gu;
  for (const m of clause.matchAll(numericAgeRe)) {
    const prefix = m[1] ?? m[3] ?? m[5] ?? "";
    const numStr = m[2] ?? m[4] ?? m[6] ?? "";
    const start = m.index ?? 0;
    const numStart = start + prefix.length;
    const matchEnd = start + m[0].length;
    if (isExcludedAgeContext(clause, numStart, matchEnd)) continue;
    const parsed = Number(numStr);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 125) ages.add(parsed);
  }
  // Also recognize Portuguese spelled-out ages in transcripts (e.g. "idade setenta e dois anos")
  const tensAlt = Object.keys(PT_TENS).join("|");
  const unitsAlt = Object.keys(PT_UNITS).join("|");
  const spokenRe = new RegExp(
    `(?<![a-z0-9])(idade(?:\\s+de)?\\s+)?((?:${tensAlt})(?:\\s+e\\s+(?:${unitsAlt}))?|${unitsAlt})\\s+anos(?![a-z0-9])`,
    "gu",
  );
  for (const m of clause.matchAll(spokenRe)) {
    const prefix = m[1] ?? "";
    const start = m.index ?? 0;
    const numStart = start + prefix.length;
    const matchEnd = start + m[0].length;
    if (isExcludedAgeContext(clause, numStart, matchEnd)) continue;
    const parts = (m[2] ?? "").split(/\s+e\s+/u);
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
  if (
    field !== "ageOver65" &&
    field !== "isAgeAtLeast65" &&
    field !== "ageAtLeast75" &&
    field !== "isAdult"
  ) {
    return undefined;
  }
  const ages = extractExplicitAges(rawClause);
  if (ages.length !== 1) return false;
  const age = ages[0]!;
  if (field === "ageOver65") return age > 65 === value;
  if (field === "isAgeAtLeast65") return age >= 65 === value;
  if (field === "ageAtLeast75") return age >= 75 === value;
  return age >= 18 === value;
}

function verifyHeartAgeBucket(value: number, rawClause: string): boolean {
  const clause = normalized(rawClause);
  if (
    new RegExp(
      `(?<![a-z0-9])idade\\s*[:= ]+\\s*${value}\\s*(?:pontos?|pts?)(?![a-z0-9])`,
      "u",
    ).test(clause)
  ) {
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

// List-negation verbs/prepositions can propagate across commas until an affirmative reset.
const LIST_PRE_NEGATION =
  /\b(?:nega|negou|negar|sem|ausencia de|nunca|jamais|descartad[oa]s?|excluid[oa]s?|afastad[oa]s?)\b/gu;
// Local negation tokens (e.g. "não valvar, hipertensão") must NOT cross commas.
const LOCAL_PRE_NEGATION = /\b(?:nao|ausente|inexistente|negativ[oa])\b/gu;
const AFFIRM_RESET =
  /(?:,\s*(?:mas|porem|contudo|entretanto|todavia|com)\b|\b(?:mas|porem|contudo|entretanto|todavia)\s+(?:apresenta|refere|relata|queixa(?:-se)?|teve|tem|mantem|com|evoluiu|iniciou)\b|,\s*(?:apresenta|refere|relata|queixa(?:-se)?|mantem|teve|com)\b)/gu;
const POST_NEGATION =
  /^(?:\s+(?!sim\b|presente\b|confirmad[oa]\b|positiv[oa]\b|mas\b|porem\b|contudo\b|entretanto\b|todavia\b|e\b)[a-z0-9/-]+){0,4}\s*(?:[:=-]\s*)?(?:ausente|negativ[oa]|descartad[oa]|excluid[oa]|negad[oa]|nao(?:\s*$|\s*[.,;)]|\s+(?:evidenciad[oa]|observad[oa]|confirmad[oa]|identificad[oa]|detectad[oa]|presente|constatad[oa]|relatad[oa]|realizad[oa]|apresenta|tem|usa)))/u;
const MISSING_DATA_PHRASE =
  /\b(?:sem dados?(?:\s+sobre)?|nao avaliad[oa]|nao informad[oa]|nao aferid[oa]|nao coletad[oa]|nao realizad[oa]|sem resultado|pendente|indisponivel|desconhecid[oa]|ignorado)\b/u;
const LEXICAL_DENIAL =
  /^(?:afebril|anicteric[oa]|acianotic[oa]|eupneic[oa]|assintomatic[oa]|normotens[oa])$/u;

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
): { readonly concepts: readonly string[]; readonly lexicalDenials: readonly string[] } {
  const hasCurated =
    Object.hasOwn(fieldConceptAliases, field) || Object.hasOwn(fieldLexicalDenials, field);
  const out = new Set<string>();
  const aliases = Object.hasOwn(fieldConceptAliases, field)
    ? (fieldConceptAliases[field] ?? [])
    : [];
  for (const a of aliases) out.add(normalized(a));
  const fieldNorm = normalized(field);
  const wordsNorm = normalized(words(field));
  for (const label of hasCurated ? terms.observations : [...terms.observations, ...terms.labels]) {
    if (label.length >= 4 && label !== fieldNorm && label !== wordsNorm) {
      out.add(label);
    }
    if (!hasCurated) {
      for (const tok of label.split(/[^a-z0-9]+/u)) {
        if (tok.length >= 5 && !STOPWORDS.has(tok) && tok !== fieldNorm) out.add(tok);
      }
    }
  }
  if (!hasCurated) {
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
  }
  const lexicalDenials = (
    Object.hasOwn(fieldLexicalDenials, field) ? (fieldLexicalDenials[field] ?? []) : []
  )
    .map(normalized)
    .filter((t) => t.length >= 2)
    .toSorted((a, b) => b.length - a.length);
  return {
    concepts: [...out].filter((t) => t.length >= 2).toSorted((a, b) => b.length - a.length),
    lexicalDenials,
  };
}

function lastEnd(re: RegExp, input: string): number {
  let end = -1;
  re.lastIndex = 0;
  for (let m = re.exec(input); m !== null; m = re.exec(input)) end = m.index + m[0].length;
  return end;
}

function termRegex(term: string): RegExp {
  const startB = /^[a-z0-9]/u.test(term) ? "(?<![a-z0-9])" : "";
  const endB = /[a-z0-9]$/u.test(term) ? "(?![a-z0-9])" : "";
  return new RegExp(
    `${startB}${RegExp.escape(term)}${term.length >= 5 && !term.includes(" ") ? "[a-z]*" : endB}`,
    "gu",
  );
}

function hasLocalNegation(clause: string, index: number, matchLength: number): boolean {
  const prefix = clause.slice(0, index);
  const suffix = clause.slice(index + matchLength, index + matchLength + 48);
  const resetPos = lastEnd(AFFIRM_RESET, prefix);
  const commaPos = prefix.lastIndexOf(",");
  const listNegPos = lastEnd(LIST_PRE_NEGATION, prefix);
  const localNegPos = lastEnd(LOCAL_PRE_NEGATION, prefix);
  const hasPreNeg =
    (listNegPos !== -1 && listNegPos > resetPos) ||
    (localNegPos !== -1 && localNegPos > Math.max(resetPos, commaPos));
  return hasPreNeg || POST_NEGATION.test(suffix);
}

function checkConceptPolarity(
  rawClause: string,
  concepts: readonly string[],
  lexicalDenials: readonly string[] = [],
): { matchedAffirm: boolean; matchedDeny: boolean } {
  const clause = normalized(rawClause);
  let matchedAffirm = false;
  let matchedDeny = false;
  const scan = (terms: readonly string[], forceLexicalDenial: boolean) => {
    for (const term of terms) {
      const pattern = termRegex(term);
      for (let m = pattern.exec(clause); m !== null; m = pattern.exec(clause)) {
        const matched = m[0];
        const hasNeg = hasLocalNegation(clause, m.index, matched.length);
        const isLexicalDenial = forceLexicalDenial || LEXICAL_DENIAL.test(matched);
        const negated = isLexicalDenial ? !hasNeg : hasNeg;
        if (negated) matchedDeny = true;
        else matchedAffirm = true;
      }
    }
  };
  scan(concepts, false);
  scan(lexicalDenials, true);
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

const VASOACTIVE_DRUG_ALIASES: Readonly<Record<string, readonly string[]>> = {
  dopamine: ["dopamina"],
  dobutamine: ["dobutamina"],
  epinephrine: ["adrenalina", "epinefrina"],
  norepinephrine: ["noradrenalina", "norepinefrina"],
};
const ALL_VASOACTIVE_DRUGS = Object.values(VASOACTIVE_DRUG_ALIASES).flat();
const VASOACTIVE_CLASS_TERMS = [
  "vasopressor",
  "vasopressores",
  "droga vasoativa",
  "drogas vasoativas",
  "amina vasoativa",
  "aminas vasoativas",
  "dva",
  "dvas",
];

function verifyVasoactiveStatus(subVal: string, rawClause: string): boolean {
  const drugAffirmed = ALL_VASOACTIVE_DRUGS.some((drug) => {
    const pol = checkConceptPolarity(rawClause, [drug]);
    return pol.matchedAffirm && !pol.matchedDeny;
  });
  const drugDenied = ALL_VASOACTIVE_DRUGS.some((drug) => {
    const pol = checkConceptPolarity(rawClause, [drug]);
    return pol.matchedDeny && !pol.matchedAffirm;
  });
  const classPol = checkConceptPolarity(rawClause, VASOACTIVE_CLASS_TERMS);
  if (subVal === "none") {
    if (drugAffirmed || classPol.matchedAffirm) return false;
    return classPol.matchedDeny || drugDenied;
  }
  if (subVal === "present") {
    return drugAffirmed || (classPol.matchedAffirm && !classPol.matchedDeny);
  }
  if (Object.hasOwn(VASOACTIVE_DRUG_ALIASES, subVal)) {
    const pol = checkConceptPolarity(rawClause, VASOACTIVE_DRUG_ALIASES[subVal]!);
    return pol.matchedAffirm && !pol.matchedDeny;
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
  const rawNorm = normalized(rawClause);
  const subSchemas = new Map(fieldSchemas(rule));
  const parentKey = field.split(".").at(-1) ?? field;
  for (const [subKey, subVal] of entries) {
    const subRule = subSchemas.get(subKey) ?? {};
    const subTerms = descriptorEvidence(spec, subKey, subRule);
    if (typeof subVal === "number") {
      const drugLabels =
        subKey === "dose" && Object.hasOwn(VASOACTIVE_DRUG_ALIASES, parentKey)
          ? VASOACTIVE_DRUG_ALIASES[parentKey]!
          : [];
      if (!strictNumericMatchInClause(subKey, subVal, rawClause, subTerms, drugLabels))
        return false;
    } else if (typeof subVal === "boolean") {
      if (options?.mode !== "hybrid") return false;
      if (MISSING_DATA_PHRASE.test(rawNorm)) return false;
      if (subKey === "inUse" && Object.hasOwn(VASOACTIVE_DRUG_ALIASES, parentKey)) {
        const drugPol = checkConceptPolarity(rawClause, VASOACTIVE_DRUG_ALIASES[parentKey]!);
        if (subVal) {
          if (!drugPol.matchedAffirm || drugPol.matchedDeny) return false;
        } else {
          const classPol = checkConceptPolarity(rawClause, VASOACTIVE_CLASS_TERMS);
          const deniedSpecific = drugPol.matchedDeny && !drugPol.matchedAffirm;
          const deniedAll =
            classPol.matchedDeny && !classPol.matchedAffirm && !drugPol.matchedAffirm;
          if (!deniedSpecific && !deniedAll) return false;
        }
      } else {
        const { concepts, lexicalDenials } = conceptTermsForField(subKey, subRule, subTerms);
        if (!concepts.length && !lexicalDenials.length) return false;
        const pol = checkConceptPolarity(rawClause, concepts, lexicalDenials);
        if (subVal ? !pol.matchedAffirm || pol.matchedDeny : !pol.matchedDeny || pol.matchedAffirm)
          return false;
      }
    } else if (typeof subVal === "string") {
      if (MISSING_DATA_PHRASE.test(rawNorm)) return false;
      if (subKey === "vasoactiveStatus") {
        if (!verifyVasoactiveStatus(subVal, rawClause)) return false;
      } else if (subKey === "sex" && (subVal === "male" || subVal === "female")) {
        if (!matchesNaturalSex(subVal, rawClause)) return false;
      } else if (matchesDiscreteOption(subRule, subTerms.options, subVal)) {
        if (!identifiesDiscreteOption(spec, subKey, subVal, rawClause, subRule, subTerms))
          return false;
      } else {
        return false;
      }
    } else if (subVal && typeof subVal === "object" && !Array.isArray(subVal)) {
      if (!verifyStructuredObject(spec, `${field}.${subKey}`, subVal, rawClause, subRule, options))
        return false;
    } else {
      return false;
    }
  }
  return true;
}

const ECOG_DESCRIPTION_PATTERNS: Readonly<Record<string, RegExp>> = {
  "0": /\b(?:totalmente ativo|plenamente ativo|assintomatic[oa]|sem restricoes|atividades normais sem restric)\b/u,
  "1": /\b(?:restrito a esforcos|atividades fisicas extenuantes|ambulatori[oa] e capaz de trabalho leve|trabalho leve|atividades leves)\b/u,
  "2": /\b(?:capaz de autocuidado|incapaz de trabalhar|fora do leito (?:mais de |>)\s*50%|mais de 50% do tempo fora do leito)\b/u,
  "3": /\b(?:autocuidado limitado|confinad[oa] ao leito ou cadeira (?:mais de |>)\s*50%|mais de 50% do tempo (?:no leito|acamad))\b/u,
  "4": /\b(?:completamente incapaz|totalmente acamad|restrit[oa] ao leito|100% do tempo no leito|incapaz de qualquer autocuidado|dependente total)\b/u,
  "5": /\b(?:obito|falecid[oa]|mort[oa])\b/u,
};

function identifiesEcogScore(value: string, rawNorm: string): boolean {
  const explicit = [
    ...rawNorm.matchAll(
      /(?<![a-z0-9])ecog(?:\s+(?:ps|performance(?:\s+status)?))?\s*(?:[:=]|grau)?\s*([0-5])(?![a-z0-9])/gu,
    ),
  ];
  if (explicit.length) {
    const grades = new Set(explicit.map((m) => m[1]));
    return grades.size === 1 && grades.has(value);
  }
  const matchedGrades = Object.entries(ECOG_DESCRIPTION_PATTERNS)
    .filter(([, pattern]) => pattern.test(rawNorm))
    .map(([grade]) => grade);
  return matchedGrades.length === 1 && matchedGrades[0] === value;
}

function identifiesConsciousness(value: string, rawClause: string, rawNorm: string): boolean {
  const alertPol = checkConceptPolarity(rawClause, ["alerta", "lucid", "orientad", "vigil"]);
  const confusionPol = checkConceptPolarity(rawClause, [
    "confusao",
    "confuso",
    "confusa",
    "desorientad",
    "delirium",
    "alteracao do nivel de consciencia",
  ]);
  const voicePol = checkConceptPolarity(rawClause, [
    "responde a voz",
    "estimulo verbal",
    "chamado verbal",
    "sonolent",
    "acorda ao chamado",
    "despertavel",
  ]);
  const painMatch =
    /(?:responde|reage|desperta|abertura|estimulo)\s+(?:a|ao)\s+dor|estimulo doloros|estupor|torpor|\b(?:acvpu|avpu)\s*[:=]\s*p\b/u.test(
      rawNorm,
    );
  const unresponsiveMatch =
    /\b(?:irresponsiv[oa]|nao responsiv[oa]|sem resposta|nao responde|coma|comatos[oa]|glasgow\s*[:=]?\s*3)\b|\b(?:acvpu|avpu)\s*[:=]\s*u\b/u.test(
      rawNorm,
    );
  const voiceExplicit = /\b(?:acvpu|avpu)\s*[:=]\s*v\b/u.test(rawNorm);
  const confusionExplicit = /\b(?:acvpu|avpu)\s*[:=]\s*c\b/u.test(rawNorm);
  const alertExplicit = /\b(?:acvpu|avpu)\s*[:=]\s*a\b/u.test(rawNorm);

  if (value === "alert" || value === "fullyAwake") {
    const anyAltered =
      (confusionPol.matchedAffirm && !confusionPol.matchedDeny) ||
      (voicePol.matchedAffirm && !voicePol.matchedDeny) ||
      voiceExplicit ||
      confusionExplicit ||
      painMatch ||
      unresponsiveMatch;
    return !anyAltered && ((alertPol.matchedAffirm && !alertPol.matchedDeny) || alertExplicit);
  }
  if (value === "new-confusion" || value === "confusion" || value === "cvpu") {
    const hasConfusion =
      (confusionPol.matchedAffirm && !confusionPol.matchedDeny) ||
      confusionExplicit ||
      (alertPol.matchedDeny && !alertPol.matchedAffirm);
    return hasConfusion && !confusionPol.matchedDeny;
  }
  if (value === "voice" || value === "arousable") {
    return (voicePol.matchedAffirm && !voicePol.matchedDeny) || voiceExplicit;
  }
  if (value === "pain") {
    return painMatch;
  }
  if (value === "unresponsive" || value === "notResponding") {
    return unresponsiveMatch;
  }
  return false;
}

function identifiesRhythmContext(value: string, rawClause: string): boolean {
  const regularPol = checkConceptPolarity(rawClause, ["ritmo regular", "ritmo sinusal", "sinusal"]);
  const irregularTerms = [
    "ritmo irregular",
    "irregular",
    "fibrilacao atrial",
    "flutter",
    "marca-passo",
    "marcapasso",
    "estimulacao ventricular",
    "ritmo de marcapasso",
  ];
  const anyIrregularAffirmed = irregularTerms.some((term) => {
    const pol = checkConceptPolarity(rawClause, [term]);
    return pol.matchedAffirm && !pol.matchedDeny;
  });
  if (value === "regular-unpaced" || value === "regular_sinus") {
    return regularPol.matchedAffirm && !regularPol.matchedDeny && !anyIrregularAffirmed;
  }
  if (value === "irregular-or-ventricular-paced") {
    return anyIrregularAffirmed;
  }
  if (value === "atrial_fibrillation") {
    const afPol = checkConceptPolarity(rawClause, ["fibrilacao atrial", "fa"]);
    return afPol.matchedAffirm && !afPol.matchedDeny;
  }
  if (value === "paced") {
    const pacedPol = checkConceptPolarity(rawClause, [
      "marca-passo",
      "marcapasso",
      "estimulacao ventricular",
    ]);
    return pacedPol.matchedAffirm && !pacedPol.matchedDeny;
  }
  return false;
}

function identifiesFrequencyScale0to3(
  value: number,
  rawClause: string,
  rawNorm: string,
  concepts: readonly string[],
  lexicalDenials: readonly string[],
): boolean {
  if (!concepts.length && !lexicalDenials.length) return false;
  const pol = checkConceptPolarity(rawClause, concepts, lexicalDenials);
  if (!pol.matchedAffirm && !pol.matchedDeny) return false;
  const cue0 =
    /\b(?:nenhum dia|nenhuma vez|nunca|jamais|0 dias?)\b|(?:[:=]|escore|pontuacao|pontos?)\s*0(?![0-9])/u.test(
      rawNorm,
    );
  const cue1 =
    /\b(?:varios dias|alguns dias|as vezes|ocasionalmente)\b|(?:[:=]|escore|pontuacao|pontos?)\s*1(?![0-9])/u.test(
      rawNorm,
    );
  const cue2 =
    /\b(?:mais da metade(?: dos dias)?|maior parte dos dias|frequentemente)\b|(?:[:=]|escore|pontuacao|pontos?)\s*2(?![0-9])/u.test(
      rawNorm,
    );
  const cue3 =
    /\b(?:quase todos os dias|todos os dias|diariamente)\b|(?:[:=]|escore|pontuacao|pontos?)\s*3(?![0-9])/u.test(
      rawNorm,
    );
  const cueCount = Number(cue0) + Number(cue1) + Number(cue2) + Number(cue3);
  if (cueCount > 1) return false;
  if (value === 0) {
    return (pol.matchedDeny && !pol.matchedAffirm && !cue1 && !cue2 && !cue3) || cue0;
  }
  if (!pol.matchedAffirm || pol.matchedDeny) return false;
  if (value === 1) return cue1;
  if (value === 2) return cue2;
  if (value === 3) return cue3;
  return false;
}

function identifiesHeartDiscreteField(
  field: string,
  value: number,
  rawClause: string,
  rawNorm: string,
): boolean {
  if (field === "troponin") {
    if (!/\b(?:troponina|tropo|lsn)\b/u.test(rawNorm)) return false;
    const elevPol = checkConceptPolarity(rawClause, ["elevad", "aumentad", "positiv", "alterad"]);
    const is0 =
      /\b(?:normal|negativ[oa]|dentro do limite|abaixo do limite|nao elevad[oa]|sem elevacao|indetectavel)\b|<=?\s*(?:1x\s*)?lsn|≤\s*(?:1x\s*)?lsn|\b0\s*(?:pontos?|pts?)\b/u.test(
        rawNorm,
      );
    const is2 =
      /(?:>=|≥|>)\s*3\s*(?:x|vezes)?|\b(?:3x\s*lsn|tres vezes|muito elevad[oa]|francamente elevad[oa]|marcadamente elevad[oa]|acentuadamente elevad[oa])\b|\b2\s*(?:pontos?|pts?)\b/u.test(
        rawNorm,
      );
    const is1 =
      /\b(?:1\s*(?:a|-|–)\s*3|entre 1 e 3|acima do lsn|discretamente elevad[oa]|levemente elevad[oa]|moderadamente elevad[oa]|(?:1[.,][1-9]\d*|2(?:[.,]\d+)?)\s*x\s*lsn)\b|(?:>|acima)\s*lsn.*<\s*3|<\s*3x\s*lsn|\b1\s*(?:ponto|pt)\b/u.test(
        rawNorm,
      );
    if (value === 0) return is0 && !is1 && !is2 && !elevPol.matchedAffirm;
    if (value === 1) return is1 && !is0 && !is2 && !elevPol.matchedDeny;
    if (value === 2) return is2 && !is0 && !/<\s*3x/u.test(rawNorm) && !elevPol.matchedDeny;
    return false;
  }
  if (field === "ecg") {
    if (
      !/\b(?:ecg|eletrocardiograma|repolarizacao|segmento st|onda t|infra|supra|bre|hve)\b/u.test(
        rawNorm,
      )
    )
      return false;
    const is2Pol = checkConceptPolarity(rawClause, [
      "infradesnivelamento",
      "infra de st",
      "supradesnivelamento",
      "supra de st",
      "desnivelamento de st",
      "desnivelamento do segmento st",
      "depressao de st",
      "depressao do segmento st",
      "alteracao isquemica",
      "isquemica importante",
    ]);
    const is1Pol = checkConceptPolarity(rawClause, [
      "inespecific",
      "repolarizacao",
      "inversao de onda t",
      "inversao da onda t",
      "bre",
      "bloqueio de ramo",
      "hve",
      "hipertrofia ventricular",
      "marcapasso",
      "marca-passo",
    ]);
    const is2 =
      (is2Pol.matchedAffirm && !is2Pol.matchedDeny) || /\b2\s*(?:pontos?|pts?)\b/u.test(rawNorm);
    const is1 =
      (is1Pol.matchedAffirm && !is1Pol.matchedDeny) || /\b1\s*(?:ponto|pt)\b/u.test(rawNorm);
    const is0 =
      /\b(?:normal|sem alterac|inalterad[oa]|sem isquemia|sem supra|sem infra)\b|\b0\s*(?:pontos?|pts?)\b/u.test(
        rawNorm,
      ) ||
      (is2Pol.matchedDeny && !is2Pol.matchedAffirm) ||
      (is1Pol.matchedDeny && !is1Pol.matchedAffirm);
    if (value === 0) return is0 && !is1 && !is2;
    if (value === 1) return is1 && !is2;
    if (value === 2) return is2;
    return false;
  }
  if (field === "history") {
    if (!/\b(?:historia|dor toracica|precordial|angin|suspeit)\b/u.test(rawNorm)) return false;
    const is0 =
      /\b(?:levemente suspeit|pouco suspeit|baixa suspeita|atipic[oa]|pleuritic[oa]|posicional|reproduzivel a palpacao|nao anginosa)\b|\b0\s*(?:pontos?|pts?)\b/u.test(
        rawNorm,
      );
    const is1 =
      /\b(?:moderadamente suspeit|moderada suspeita|mista|intermediaria)\b|\b1\s*(?:ponto|pt)\b/u.test(
        rawNorm,
      );
    const is2 =
      /\b(?:altamente suspeit|alta suspeita|muito suspeit|angina tipica|dor tipica|tipicamente anginosa)\b|\b2\s*(?:pontos?|pts?)\b/u.test(
        rawNorm,
      );
    if (value === 0) return is0 && !is1 && !is2;
    if (value === 1) return is1 && !is0 && !is2;
    if (value === 2) return is2 && !is0 && !is1;
    return false;
  }
  if (field === "riskFactors") {
    const riskFactorGroups: readonly (readonly string[])[] = [
      ["hipertensao", "has"],
      ["diabetes", "dm2", "dm1"],
      ["tabagismo", "tabagista", "fumante"],
      ["dislipidemia", "hipercolesterolemia", "colesterol alto"],
      ["obesidade", "obeso", "obesa"],
      ["historia familiar", "antecedente familiar"],
    ];
    const affirmedCount = riskFactorGroups.filter((terms) => {
      const pol = checkConceptPolarity(rawClause, terms);
      return pol.matchedAffirm && !pol.matchedDeny;
    }).length;
    const hasAtherosclerosis = checkConceptPolarity(rawClause, [
      "aterosclerose",
      "infarto previo",
      "iam previo",
      "dac",
      "doenca arterial coronariana",
      "angioplastia",
      "revascularizacao",
      "stent",
      "cabg",
      "avc previo",
      "ait previo",
      "daop",
      "doenca arterial periferica",
    ]);
    const is0Explicit =
      /\b(?:nenhum fator|sem fatores? de risco|nega fatores? de risco|sem comorbidades|higid[oa])\b|\b0\s*(?:pontos?|pts?)\b/u.test(
        rawNorm,
      );
    const is2Explicit =
      /(?:>=|≥)\s*3\s*fatores|\b(?:3 ou mais|tres ou mais)\s*fatores\b|\b2\s*(?:pontos?|pts?)\b/u.test(
        rawNorm,
      ) ||
      (hasAtherosclerosis.matchedAffirm && !hasAtherosclerosis.matchedDeny);
    const is1Explicit =
      /\b(?:1\s*(?:a|-|–)\s*2|um|dois|um a dois)\s*fatores?(?:\s+de\s+risco)?\b|\b1\s*(?:ponto|pt)\b/u.test(
        rawNorm,
      );
    if (value === 0) return is0Explicit && affirmedCount === 0 && !is2Explicit;
    if (value === 2) return is2Explicit || affirmedCount >= 3;
    if (value === 1)
      return !is2Explicit && (is1Explicit || (affirmedCount >= 1 && affirmedCount <= 2));
    return false;
  }
  return false;
}

function optionPhrases(option: InputShape): readonly string[] {
  const out = new Set<string>();
  if (typeof option.title === "string") {
    const full = normalized(option.title)
      .replace(/\s*\(\d+(?:\s*pontos?)?\)\s*$/u, "")
      .trim();
    if (full.length >= 3) out.add(full);
    const dot = full.indexOf(".");
    if (dot >= 4) {
      const lead = full.slice(0, dot).trim();
      if (lead.length >= 4) out.add(lead);
    }
  }
  if (typeof option.const === "string" && option.const.length >= 3) {
    out.add(normalized(option.const));
    const spaced = normalized(words(option.const));
    if (spaced.length >= 3) out.add(spaced);
  }
  return [...out];
}

function phraseAffirmedInClause(rawNorm: string, phrase: string): boolean {
  const pattern = new RegExp(`(?<![a-z0-9])${RegExp.escape(phrase)}(?![a-z0-9])`, "gu");
  const startsNegated = /^(?:nao|sem|nenhum|nenhuma|nunca|incapaz)\b/u.test(phrase);
  for (let m = pattern.exec(rawNorm); m !== null; m = pattern.exec(rawNorm)) {
    if (startsNegated || !hasLocalNegation(rawNorm, m.index, m[0].length)) return true;
  }
  return false;
}

function identifiesDiscreteOption(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  value: JsonValue,
  rawClause: string,
  rule: InputShape,
  terms: ReturnType<typeof descriptorEvidence>,
): boolean {
  const rawNorm = normalized(rawClause);
  if (MISSING_DATA_PHRASE.test(rawNorm)) return false;

  if (field === "mode" && typeof value === "string") {
    const valNorm = normalized(value);
    return new RegExp(`(?<![a-z0-9])${RegExp.escape(valNorm)}(?![a-z0-9])`, "u").test(rawNorm);
  }
  if (spec.id === "performance-ecog" && field === "score" && typeof value === "string") {
    return identifiesEcogScore(value, rawNorm);
  }
  if (field === "consciousness" && typeof value === "string") {
    return identifiesConsciousness(value, rawClause, rawNorm);
  }
  if (field === "spo2Scale" && typeof value === "string") {
    const has1 = /(?<![a-z0-9])(?:escala\s*1|scale[\s-]*1)(?![a-z0-9])/u.test(rawNorm);
    const has2 = /(?<![a-z0-9])(?:escala\s*2|scale[\s-]*2)(?![a-z0-9])/u.test(rawNorm);
    if (has1 || has2) return value === "scale-1" ? has1 && !has2 : has2 && !has1;
    const hyperPol = checkConceptPolarity(rawClause, [
      "hipercapni",
      "retentor de co2",
      "retencao de co2",
      "alvo 88",
      "88-92",
      "88 a 92",
    ]);
    if (value === "scale-2") return hyperPol.matchedAffirm && !hyperPol.matchedDeny;
    if (value === "scale-1") {
      return (
        (hyperPol.matchedDeny && !hyperPol.matchedAffirm) ||
        /\b(?:escala padrao|escala comum|sem hipercapni|nao retentor)\b/u.test(rawNorm)
      );
    }
    return false;
  }
  if (field === "rhythmContext" && typeof value === "string") {
    return identifiesRhythmContext(value, rawClause);
  }
  if (
    (spec.id === "phq-9" || spec.id === "gad-7") &&
    field !== "functionalImpact" &&
    typeof value === "number"
  ) {
    const { concepts, lexicalDenials } = conceptTermsForField(field, rule, terms);
    return identifiesFrequencyScale0to3(value, rawClause, rawNorm, concepts, lexicalDenials);
  }
  if (spec.id === "heart-score" && typeof value === "number") {
    return identifiesHeartDiscreteField(field, value, rawClause, rawNorm);
  }

  // General discrete option verification: require option-specific title/const or explicit field-tied score,
  // failing closed when text does not specifically support `value`.
  const { concepts, lexicalDenials } = conceptTermsForField(field, rule, terms);
  const selectedOptions = terms.options.filter((o) => o.const === value);
  const otherOptions = terms.options.filter((o) => o.const !== undefined && o.const !== value);
  const selectedPhrases = [
    ...new Set([
      ...selectedOptions.flatMap(optionPhrases),
      ...(typeof value === "string" && value.length >= 3
        ? [normalized(value), normalized(words(value))]
        : []),
    ]),
  ];
  const otherPhrases = [
    ...new Set([
      ...otherOptions.flatMap(optionPhrases),
      ...(Array.isArray(rule.enum)
        ? rule.enum
            .filter(
              (item): item is string =>
                typeof item === "string" && item !== value && item.length >= 3,
            )
            .flatMap((item) => [normalized(item), normalized(words(item))])
        : []),
    ]),
  ].filter((phrase) => !selectedPhrases.includes(phrase));

  const matchedSelected = selectedPhrases.find((phrase) => phraseAffirmedInClause(rawNorm, phrase));
  const matchedOther = otherPhrases.some((phrase) => phraseAffirmedInClause(rawNorm, phrase));
  if (matchedSelected && !matchedOther) {
    const conceptHit =
      matchedSelected.length >= 12 ||
      (() => {
        const pol = checkConceptPolarity(rawClause, concepts, lexicalDenials);
        return pol.matchedAffirm || pol.matchedDeny;
      })();
    if (conceptHit) return true;
  }

  // Explicit numeric/score assignment tied to the field's own label (e.g. "Alimentação: 10 pontos")
  if (typeof value === "number" || (typeof value === "string" && /^\d+$/u.test(value))) {
    const scoreLabels = [...new Set([...terms.observations, ...concepts])]
      .filter((label) => label.length >= 3)
      .toSorted((a, b) => b.length - a.length);
    if (scoreLabels.length) {
      const labelAlt = scoreLabels.map((l) => RegExp.escape(l)).join("|");
      const scoreRe = new RegExp(
        `(?<![a-z0-9])(?:${labelAlt})\\s*(?:[:=]|escore|grau|pontuacao)\\s*${RegExp.escape(String(value))}(?:\\s*(?:pontos?|pts?))?(?![a-z0-9]|\\s*(?:anos?|mg|mmol|mmhg|bpm|ms|kg|cm|%|°))`,
        "u",
      );
      if (scoreRe.test(rawNorm)) return true;
    }
  }

  return false;
}

function identifiesStrict(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  value: JsonValue,
  rawNorm: string,
  rule: InputShape,
  terms: ReturnType<typeof descriptorEvidence>,
): boolean {
  const label = listedObservation(rawNorm, field);
  if (!label) return false;
  const stripped = stripHarmlessPrefix(label);
  const calculator = spec.id;
  const { labels, observations, unit, options: ruleOptions } = terms;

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
  if (calculator === "curb-65" && field === "mode" && (value === "curb-65" || value === "crb-65")) {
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
    if (!match || !numberIs(match[2], value.value) || Object.keys(value).length !== 2) return false;
    if (match[1] === "bun") return match[3] === "mg/dl" && value.unit === "bun-mg-dl";
    return value.unit === (match[3] === "mg/dl" ? "mg-dl" : "mmol-l");
  }
  if (typeof value === "number" && acceptsNumericOption(ruleOptions, value)) {
    const pressure = /^(?:pa|pressao arterial)[:= ]+(\d+)\s*(?:[/x]|por)\s*(\d+)(?: mmhg)?$/u.exec(
      stripped,
    );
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
  return false;
}

function identifiesHybrid(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  value: JsonValue,
  text: string,
  rawNorm: string,
  rule: InputShape,
  terms: ReturnType<typeof descriptorEvidence>,
  options: ScoreEvidenceOptions,
): boolean {
  if (hasContextualQualifier(text)) return false;
  if (ownedByAnotherFieldPrefix(field, rawNorm, options.allRules)) return false;

  const { options: ruleOptions } = terms;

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
    spec.id === "heart-score" &&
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
    if (spec.id === "cage") {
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
    const { concepts, lexicalDenials } = conceptTermsForField(field, rule, terms);
    if (!concepts.length && !lexicalDenials.length) return false;
    const { matchedAffirm, matchedDeny } = checkConceptPolarity(text, concepts, lexicalDenials);
    return value ? matchedAffirm && !matchedDeny : matchedDeny && !matchedAffirm;
  }

  // 2e. Clinical scales & categorical choices (Barthel, Braden, Katz, Lawton, ECOG, PHQ-9, NEWS2, QTc, HEART, etc.)
  if (matchesDiscreteOption(rule, ruleOptions, value)) {
    return identifiesDiscreteOption(spec, field, value, text, rule, terms);
  }

  return false;
}

function identifies(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  value: JsonValue,
  text: string,
  rule: InputShape,
  terms: ReturnType<typeof descriptorEvidence>,
  options?: ScoreEvidenceOptions,
): boolean {
  const rawNorm = normalized(text);
  if (identifiesStrict(spec, field, value, rawNorm, rule, terms)) return true;
  if (options?.mode !== "hybrid") return false;
  return identifiesHybrid(spec, field, value, text, rawNorm, rule, terms, options);
}

// Direct single-clause verification for already-indexed clauses (avoids O(C^2) rescanning).
export function identifiesScoreClause(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  rules: readonly { rule: InputShape; terms: ReturnType<typeof descriptorEvidence> }[],
  value: JsonValue,
  clause: string,
  options?: ScoreEvidenceOptions,
): boolean {
  return rules.some(({ rule, terms }) =>
    identifies(spec, field, value, clause, rule, terms, options),
  );
}

// Request-scoped index: reuse only exact source text, not a model's interpretation.
// No patient text or extracted observations survive an extraction request.
export function createScoreEvidenceTextIndex() {
  const cache = new Map<string, readonly { excerpt: string; numbers: readonly number[] }[]>();
  return (text: string) => {
    const existing = cache.get(text);
    if (existing) return existing;
    const clauses = splitClauses(text).map((excerpt) => ({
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
  const statements = index ? index(source).map((clause) => clause.excerpt) : splitClauses(source);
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
