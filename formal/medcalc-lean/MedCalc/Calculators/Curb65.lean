module

public import MedCalc.Math
public import MedCalc.Types

public section

namespace MedCalc.Calculators.Curb65

open MedCalc.Json MedCalc.Math MedCalc.Types

def calculatorId := "curb-65"
def clinicalVersion := "1.2.0"

inductive Mode where
  | curb | crb
  deriving DecidableEq

def Mode.key : Mode → String
  | .curb => "curb-65"
  | .crb => "crb-65"

inductive UreaUnit where
  | mmolL | ureaMgDl | bunMgDl

structure Urea where
  value : JsonNum
  unit : UreaUnit

structure Input where
  mode : Mode
  confusion : Bool
  respiratoryRate : JsonNum
  systolicBloodPressure : JsonNum
  diastolicBloodPressure : JsonNum
  ageYears : Nat
  urea : Option Urea

private def ageRange := NumberRange.fromNats 18 130
private def respiratoryRange := NumberRange.fromNats 4 80
private def systolicRange := NumberRange.fromNats 40 300
private def diastolicRange := NumberRange.fromNats 20 200

private def parseUrea (json : Value) : Option Urea := do
  let value ← json.getNum? "value"
  if !value.toFloat.isFinite || value.toFloat < 0 then none else
    let unit ← match json.getStr? "unit" with
      | some "mmol-l" => some UreaUnit.mmolL
      | some "mg-dl" => some UreaUnit.ureaMgDl
      | some "bun-mg-dl" => some UreaUnit.bunMgDl
      | _ => none
    return ⟨value, unit⟩

def parseInput (json : Value) : Option Input := do
  let mode ← match json.getStr? "mode" with
    | some "curb-65" => some Mode.curb
    | some "crb-65" => some Mode.crb
    | _ => none
  let confusion ← json.getBool? "confusion"
  let respiratoryRate ← respiratoryRange.read json "respiratoryRate"
  let systolic ← systolicRange.read json "systolicBloodPressure"
  let diastolic ← diastolicRange.read json "diastolicBloodPressure"
  let age ← (ageRange.read json "ageYears").bind JsonNum.toInt?
  let urea ← match json.getField? "urea" with
    | none => some none
    | some value => (parseUrea value).map some
  return ⟨mode, confusion, respiratoryRate, systolic, diastolic, age.toNat, urea⟩

def ureaThreshold : UreaUnit → JsonNum
  | .mmolL => JsonNum.ofNat 7
  | .ureaMgDl => JsonNum.ofNat 42
  | .bunMgDl => JsonNum.ofScaled 196 1

def ureaPositive (urea : Urea) : Bool :=
  (ExactRat.ofJsonNum urea.value).gt (ExactRat.ofJsonNum (ureaThreshold urea.unit))

def usedUrea (input : Input) : Option Bool :=
  match input.mode with
  | .curb => input.urea.map ureaPositive
  | .crb => none

def fastBreathing (input : Input) : Bool :=
  (ExactRat.ofJsonNum input.respiratoryRate).ge (ExactRat.ofNat 30)

def lowPressure (input : Input) : Bool :=
  (ExactRat.ofJsonNum input.systolicBloodPressure).lt (ExactRat.ofNat 90) ||
    (ExactRat.ofJsonNum input.diastolicBloodPressure).le (ExactRat.ofNat 60)

def olderAge (input : Input) : Bool := decide (65 ≤ input.ageYears)

def nonUreaCriteria (input : Input) : Vector Bool 4 :=
  #v[input.confusion, fastBreathing input, lowPressure input, olderAge input]

def score (input : Input) : Nat :=
  (nonUreaCriteria input).count true + ((usedUrea input).getD false).toNat

theorem criteria_cutoffs (input : Input) :
    (fastBreathing input = true ↔ (ExactRat.ofNat 30).leProp (ExactRat.ofJsonNum input.respiratoryRate)) ∧
    (lowPressure input = true ↔
      (ExactRat.ofJsonNum input.systolicBloodPressure).ltProp (ExactRat.ofNat 90) ∨
      (ExactRat.ofJsonNum input.diastolicBloodPressure).leProp (ExactRat.ofNat 60)) ∧
    (olderAge input = true ↔ 65 ≤ input.ageYears) := by
  simp [fastBreathing, lowPressure, olderAge, ExactRat.ge,
    ExactRat.le_iff_leProp, ExactRat.lt_iff_ltProp]

theorem urea_threshold_is_strict (urea : Urea) :
    ureaPositive urea = true ↔
      (ExactRat.ofJsonNum (ureaThreshold urea.unit)).ltProp (ExactRat.ofJsonNum urea.value) := by
  simp [ureaPositive, ExactRat.gt_iff_ltProp]

theorem score_le_five (input : Input) : score input ≤ 5 := by
  have base : (nonUreaCriteria input).count true ≤ 4 := Vector.count_le_size
  have urea : ((usedUrea input).getD false).toNat ≤ 1 := by
    cases (usedUrea input).getD false <;> decide
  unfold score
  omega

theorem crb_urea_is_ignored (input : Input) :
    usedUrea { input with mode := .crb } = none ∧
    score { input with mode := .crb } = (nonUreaCriteria input).count true := by
  simp [usedUrea, score, nonUreaCriteria, fastBreathing, lowPressure, olderAge]

theorem crb_score_le_four (input : Input) : score { input with mode := .crb } ≤ 4 := by
  rw [(crb_urea_is_ignored input).2]
  exact Vector.count_le_size

private def lowMax (mode : Mode) : Nat := if mode == .curb then 1 else 0
private def highMin : Nat := 3

def scoreBands (mode : Mode) : Array ScoreBand := #[
  { key := "low", label := "Baixo", min := 0, max := lowMax mode, tone := .info },
  { key := "moderate", label := if mode == .curb then "Intermediário" else "Aumentado",
    shortLabel := if mode == .curb then some "Interm." else none,
    min := lowMax mode + 1, max := highMin - 1, tone := .warning },
  { key := "high", label := "Alto", min := highMin, max := if mode == .curb then 5 else 4, tone := .danger }
]

private def commonWarnings : Array ClinicalWarning := #[
  { level := .caution
    message := "Versão Lim/NICE NG250: ureia >7 mmol/L (aprox. 42 mg/dL), FR ≥30 e PAD ≤60. A SBPT 2018 publica >50 mg/dL, >30 e <60, respectivamente; não misture os critérios entre versões." },
  { level := .info
    message := "O escore estratifica mortalidade em 30 dias; não mede oxigenação nem necessidade de suporte ventilatório/vasopressor e não substitui julgamento clínico." }
]

private def guidance (severity : Severity) (summary : String) (level : RecommendationLevel)
    (recommendation : String) : ClinicalInterpretation :=
  { severity, summary, recommendationLevel := level, recommendations := #[recommendation],
    warnings := commonWarnings }

def interpret (mode : Mode) (points : Nat) : ClinicalInterpretation :=
  if points ≤ lowMax mode then
    match mode with
    | .crb => guidance .low "0: baixo risco no escore" .none
        "CRB-65 0 pode apoiar cuidado liderado pela atenção primária, com orientações claras de sinais de alarme e retorno, se não houver fator clínico de maior gravidade."
    | .curb => guidance .low "0–1: baixo risco" .none
        "CURB-65 0–1 pode apoiar alta com seguimento liderado pela atenção primária e orientações de sinais de alarme e retorno se não houver hipóxia, instabilidade ou outros fatores de gravidade."
  else if points < highMin then
    match mode with
    | .crb => if points = 1 then guidance .moderate "1: risco intermediário" .consider
          "CRB-65 1: considere cuidado primário com orientações de sinais de alarme e retorno, unidade de cuidado no mesmo dia, enfermaria virtual, hospital em casa ou hospital conforme risco e suporte disponíveis."
        else guidance .moderate "2: risco intermediário; considerar encaminhamento hospitalar" .recommend
          "CRB-65 2: o NICE NG250 recomenda considerar encaminhamento hospitalar."
    | .curb => guidance .moderate "2: risco intermediário" .consider
        "CURB-65 2: considere enfermaria virtual, unidade de cuidado no mesmo dia, hospital em casa ou internação conforme contexto e recursos."
  else
    match mode with
    | .crb => guidance .high "3–4: alto risco" .urgent
        "Alto risco; apoia avaliação hospitalar urgente e revisão de gravidade conforme contexto."
    | .curb => guidance .high "≥3: alto risco" .urgent
        "CURB-65 ≥3: considere internação e encaminhamento à terapia intensiva quando apropriado; reavalie hipóxia, sepse e necessidade de suporte de órgãos."

theorem urgent_iff_three_or_more (mode : Mode) (points : Nat) :
    (interpret mode points).recommendationLevel = .urgent ↔ 3 ≤ points := by
  cases mode <;> by_cases a : points ≤ 1 <;> by_cases b : points = 0 <;>
    by_cases c : points < 3 <;> by_cases d : points = 1 <;>
    simp [interpret, lowMax, highMin, guidance, a, b, c, d] <;> omega

theorem crb_two_recommends_referral :
    (interpret .crb 2).recommendationLevel = .recommend := by
  simp [interpret, lowMax, highMin, guidance]

def calculate (input : Input) : Value :=
  let pointCount := score input
  let urea := usedUrea input
  .obj #[
    ("mode", .str input.mode.key),
    ("score", Value.ofNat pointCount),
    ("criteria", .obj #[
      ("confusion", .bool input.confusion),
      ("urea", (urea.map Value.bool).getD .null),
      ("respiratoryRate", .bool (fastBreathing input)),
      ("bloodPressure", .bool (lowPressure input)),
      ("age65", .bool (olderAge input))
    ]),
    ("ureaEvaluated", .bool urea.isSome),
    ("interpretation", (interpret input.mode pointCount).toJson),
    ("scoreBands", .arr ((scoreBands input.mode).map ScoreBand.toJson))
  ]

def verification : VerificationReport :=
  { status := .partiallyVerified
    provenProperties := #[
      "lim_age_respiratory_rate_and_either_blood_pressure_cutoffs",
      "urea_threshold_strict_in_each_supported_unit",
      "five_point_curb_bound_and_urea_independent_four_point_crb_bound",
      "urgent_guidance_at_three_in_both_modes_and_crb_two_referral_guidance"
    ]
    unverifiedScope := #[
      "Confusion is supplied as a clinical judgment and is not inferred from the input. Applicability to adults with community-acquired pneumonia relies on the caller.",
      "The app uses rounded urea equivalents of 42 mg/dL and 19.6 mg/dL BUN. SBPT's 2018 CURB rule differs from Lim and NICE for urea, respiratory rate and diastolic pressure.",
      "Score guidance supports choosing place of care with clinical judgment. The score does not assess oxygenation or need for organ support."
    ] }

def evaluateJson (json : Value) : Value :=
  match parseInput json with
  | none => errorEnvelope calculatorId clinicalVersion "INVALID_INPUT" "Entrada inválida para CURB-65/CRB-65."
  | some input =>
    if input.mode == .curb && input.urea.isNone then
      errorEnvelope calculatorId clinicalVersion "INVALID_INPUT" "CURB-65 requer ureia ou BUN informado."
    else okEnvelope calculatorId clinicalVersion verification (calculate input)

private def lim2003PublicSource : PublicDocSource :=
  { id := "lim2003"
    reference := .evidence "reference-1" (some "Lim WS, van der Eerden MM, Laing R, et al. Defining community acquired pneumonia severity on presentation to hospital: an international derivation and validation study. Thorax. 2003;58(5):377–382. DOI: 10.1136/thorax.58.5.377.") none
    role := "definition"
    supports := #["method", "population", "calculation", "thresholds", "interpretation", "limitations", "variant"]
    checkStatus := "abstract-checked"
    checkedOn := "2026-11-21"
    checkNote := "Resumo original PubMed/PMC (PMID 12728155) conferido: mortalidade em 30 dias e critérios Confusion, Urea >7 mmol/L, RR ≥30/min, PAS <90 ou PAD ≤60 e idade ≥65. PDF Thorax/PMC1746657 retornou HTTP 403." }

private def niceNg250PublicSource : PublicDocSource :=
  { id := "niceNg250"
    reference := .publicContext "National Institute for Health and Care Excellence. Pneumonia: diagnosis and management. NG250. 2025." (some "https://www.nice.org.uk/guidance/NG250/chapter/recommendations")
    role := "context"
    supports := #["population", "calculation", "thresholds", "interpretation", "limitations", "variant"]
    checkStatus := "relevant-content-checked"
    checkedOn := "2026-11-21"
    checkNote := "Recomendações 1.2.1–1.2.11 e Boxes 1 e 2 conferidos: CRB-65 em atenção primária, CURB-65 em hospital, critérios/limiares (incluindo >7 mmol/L, FR ≥30, PAD ≤60, PAS <90 e idade ≥65), faixas de risco em 30 dias e opções de local de cuidado." }

private def sbpt2018PublicSource : PublicDocSource :=
  { id := "sbpt2018"
    reference := .evidence "reference-3" (some "Corrêa RA, Costa AN, Lundgren F, et al. Recomendações para o manejo da pneumonia adquirida na comunidade 2018. J Bras Pneumol. 2018;44(5):405–423. DOI: 10.1590/S1806-37562018000000130.") none
    role := "context"
    supports := #["method", "thresholds", "interpretation", "limitations", "variant"]
    checkStatus := "relevant-content-checked"
    checkedOn := "2026-11-21"
    checkNote := "Texto integral (PMC6467584) conferido: seção CURB-65/CRB-65 e Figuras 1–2 usam ureia >50 mg/dL, FR >30 e PAD <60; o texto recomenda internação quando SpO₂ <92%. Chart 1 de PSI tem divergências de redação/unidades e não define o runtime." }

def evidence : ScientificEvidence :=
  { sources := #[
      { id := "reference-1"
        citation := "Lim WS, et al. Thorax. 2003;58(5):377-382. DOI: 10.1136/thorax.58.5.377"
        url := "https://pubmed.ncbi.nlm.nih.gov/12728155/"
        version := "2003; PMID 12728155; PMC1746657" },
      { id := "reference-2"
        citation := "NICE. Pneumonia: diagnosis and management. NG250, 2025, recommendations 1.2.1–1.2.9 e 1.2.11. https://www.nice.org.uk/guidance/ng250/chapter/recommendations"
        url := "https://www.nice.org.uk/guidance/ng250/chapter/recommendations"
        version := "NICE NG250, 2025; recomendações 1.2.1–1.2.11 e Boxes 1–2" },
      { id := "reference-3"
        citation := "Corrêa RA, et al. J Bras Pneumol. 2018;44(5):405-423. https://pmc.ncbi.nlm.nih.gov/articles/PMC6467584/"
        url := "https://pmc.ncbi.nlm.nih.gov/articles/PMC6467584/"
        version := "2018; PMC6467584" }
    ]
    claims := #[
      { id := "formula-1"
        kind := .formula
        statement := "CRB65 soma confusão, FR ≥30/min, PAD ≤60 ou PAS <90 mmHg e idade ≥65, um ponto cada; resultado 0–4."
        sources := #[{ sourceId := "reference-2", locator := "NG250, Box 1, recomendações 1.2.1–1.2.3" }]
        declarations := #["MedCalc.Calculators.Curb65.fastBreathing", "MedCalc.Calculators.Curb65.lowPressure", "MedCalc.Calculators.Curb65.olderAge", "MedCalc.Calculators.Curb65.nonUreaCriteria", "MedCalc.Calculators.Curb65.score"]
        theorems := #["MedCalc.Calculators.Curb65.criteria_cutoffs", "MedCalc.Calculators.Curb65.crb_score_le_four", "MedCalc.Calculators.Curb65.crb_urea_is_ignored"]
        support := .sourceVerified
        notes := "Conferido em 2026-11-21: critérios CRB65, definição de confusão (AMTS ≤8 ou desorientação nova) e estratos 0 / 1–2 / 3–4 conferidos no Box 1 da diretriz oficial NICE NG250 (2025)." },
      { id := "formula-2"
        kind := .formula
        statement := "CURB65 acrescenta ureia >7 mmol/L aos quatro componentes; CRB65 ignora ureia. A conversão diferencia ureia total (mg/dL) de BUN (mg/dL)."
        sources := #[
          { sourceId := "reference-1", locator := "Resumo PubMed/PMC (PMID 12728155), Results: escore 0–5 com confusão, ureia >7 mmol/L, FR ≥30/min, PAS <90 ou PAD ≤60 mmHg e idade ≥65 anos" },
          { sourceId := "reference-2", locator := "NG250, Box 2, recomendações 1.2.7–1.2.8: critério >7 mmol/L em ambiente hospitalar (texto NICE usa 'blood urea nitrogen over 7 mmol/litre', equivalente molar à ureia 7 mmol/L)" }
        ]
        declarations := #["MedCalc.Calculators.Curb65.ureaThreshold", "MedCalc.Calculators.Curb65.ureaPositive", "MedCalc.Calculators.Curb65.usedUrea", "MedCalc.Calculators.Curb65.score"]
        theorems := #["MedCalc.Calculators.Curb65.urea_threshold_is_strict", "MedCalc.Calculators.Curb65.score_le_five"]
        support := .sourceVerified
        notes := "Conferido em 2026-11-21 no resumo original de Lim 2003 (PMID 12728155; PDF Thorax/PMC retornou 403) e no Box 2 da NICE NG250 (2025). Os equivalentes em massa >42 mg/dL (ureia) e >19,6 mg/dL (BUN) são aproximações dimensionais explícitas do aplicativo para >7 mmol/L (exato: 42,04 e 19,61 mg/dL)." },
      { id := "recommendation-1"
        kind := .recommendation
        statement := "Em atenção primária, NICE orienta considerar encaminhamento hospitalar para CRB65 ≥2, sempre com julgamento clínico e fatores adicionais."
        sources := #[{ sourceId := "reference-2", locator := "NG250, recomendações 1.2.3, 1.2.4 e 1.2.11" }]
        declarations := #["MedCalc.Calculators.Curb65.interpret"]
        theorems := #["MedCalc.Calculators.Curb65.crb_two_recommends_referral"]
        support := .sourceVerified
        notes := "Conferido em 2026-11-21 na recomendação 1.2.3 da NICE NG250 (2025), sem transformar escore isolado em decisão de local de cuidado." },
      { id := "classification-1"
        kind := .classification
        statement := "As faixas CURB65 (0–1 baixo, 2 intermediário, 3–5 alto) e opções de local de cuidado seguem Lim/NICE NG250; divergências com a SBPT 2018 (ureia >50 mg/dL, FR >30, PAD <60 e SpO₂ <92%) permanecem visíveis."
        sources := #[
          { sourceId := "reference-1", locator := "Resumo PubMed (PMID 12728155): mortalidade em 30 dias crescente de 0 a 5 (0,7% a 57%)" },
          { sourceId := "reference-2", locator := "NG250, Box 2 e recomendações 1.2.7–1.2.9 e 1.2.11: estratos 0–1, 2 e 3–5 e opções de cuidado" },
          { sourceId := "reference-3", locator := "Seção CURB-65 and CRB-65 e Figuras 1–2 (PMC6467584): variante SBPT 2018 (ureia >50 mg/dL, FR >30, PAD <60) e recomendação de internação com SpO₂ <92%" }
        ]
        declarations := #["MedCalc.Calculators.Curb65.scoreBands", "MedCalc.Calculators.Curb65.interpret", "MedCalc.Calculators.Curb65.calculate"]
        theorems := #["MedCalc.Calculators.Curb65.urgent_iff_three_or_more"]
        support := .sourceVerified
        notes := "Conferido em 2026-11-21 no texto integral da NICE NG250 (Box 2 e rec. 1.2.9), no texto integral aberto da SBPT 2018 (PMC6467584) e no resumo de Lim 2003. As variantes não são misturadas." }
    ]
    publicDocs := #[
      { toolId := some "curb-65"
        claimIds := #["formula-1", "formula-2", "classification-1"]
        method := "CURB-65 para estratificação de mortalidade em 30 dias na pneumonia adquirida na comunidade, na variante Lim/NICE NG250 selecionada explicitamente pelo produto."
        population := "Adultos com pneumonia adquirida na comunidade avaliados em ambiente hospitalar. O schema usa idade inteira de 18 a 130 anos e exige todos os componentes, incluindo ureia/BUN."
        variant := "Lim 2003/NICE NG250: U >7 mmol/L, FR ≥30, PAS <90 ou PAD ≤60, idade ≥65. A conversão para ureia/BUN em mg/dL é uma conveniência dimensional explícita da interface; a variante brasileira SBPT 2018 é mostrada como alternativa divergente, não incorporada ao escore."
        calculation := "Um ponto para cada: confusão; ureia >7 mmol/L (implementada também como ureia >42 mg/dL ou BUN >19,6 mg/dL); FR ≥30/min; PAS <90 mmHg ou PAD ≤60 mmHg; idade ≥65 anos. Soma 0–5."
        thresholds := "0–1: baixo risco; 2: risco intermediário; 3–5: alto risco. O código usa limites estritos/exatos da variante selecionada: ureia exatamente 7 mmol/L não pontua; FR exatamente 30 pontua; PAD exatamente 60 pontua; idade exatamente 65 pontua."
        interpretation := "O resultado apoia, com julgamento clínico, decisão compartilhada de local de cuidado. NICE 2025 considera internação para ≥3; para 2, opções incluem cuidado virtual/SDEC/hospital em casa/internação; 0–1 pode apoiar alta com seguimento e orientações de sinais de alarme e retorno quando não há fatores de maior gravidade."
        limitations := "Prediz mortalidade em 30 dias; não mede oxigenação, necessidade de ventilação/vasopressor ou critérios de PAC grave. Comorbidades, gravidez, sepse, hipóxia, capacidade de via oral e contexto social podem mudar a conduta. A SBPT 2018 publica uma adaptação diferente e seus limites não devem ser misturados com Lim/NICE."
        inputs := #[
          { label := "Confusão mental", unit := "Sim/Não explícito" },
          { label := "Frequência respiratória", unit := "respirações/min" },
          { label := "Pressão arterial sistólica", unit := "mmHg" },
          { label := "Pressão arterial diastólica", unit := "mmHg" },
          { label := "Idade", unit := "anos" },
          { label := "Ureia ou BUN", unit := "mmol/L de ureia, mg/dL de ureia ou mg/dL de BUN", notes := some "A unidade é explícita; ausência do exame bloqueia CURB-65 em vez de contar zero." }
        ]
        sources := #[
          lim2003PublicSource,
          niceNg250PublicSource,
          sbpt2018PublicSource,
          { id := "atsIdsaCap2019"
            reference := .publicContext "Metlay JP, Waterer GW, Long AC, et al. Diagnosis and Treatment of Adults with Community-acquired Pneumonia. Official ATS/IDSA guideline. Am J Respir Crit Care Med. 2019;200(7):e45–e67. DOI: 10.1164/rccm.201908-1581ST." (some "https://pmc.ncbi.nlm.nih.gov/articles/PMC6812437/")
            role := "context"
            supports := #["population", "interpretation", "limitations", "variant"]
            checkStatus := "relevant-content-checked"
            checkedOn := "2026-11-21"
            checkNote := "Texto integral (PMC6812437, Question 6) conferido: usar regra prognóstica validada mais julgamento clínico e preferir PSI a CURB-65 para necessidade de hospitalização; PSI/CURB não definem necessidade de UTI." }
        ]
        correspondence :=
          { status := "matched"
            summary := "O runtime corresponde à variante Lim/NICE declarada, inclusive desigualdades de fronteira e interpretação por faixa. A existência de uma adaptação SBPT 2018 diferente é documentada como alternativa, não como falha de correspondência da variante selecionada." }
        discrepancies := #[
          { claim := "Os limiares CURB-65 publicados pela SBPT 2018 são intercambiáveis com os de Lim/NICE implementados."
            observed := "SBPT 2018 publica ureia >50 mg/dL, FR >30 e PAD <60, enquanto esta implementação usa >7 mmol/L (~42 mg/dL), FR ≥30 e PAD ≤60."
            sources := #["lim2003", "niceNg250", "sbpt2018"]
            nature := "Duas variantes publicadas com fronteiras materialmente diferentes."
            humanDecision := "Manter a variante Lim/NICE ou adotar protocolo local somente por decisão clínica explícita; não alterar silenciosamente pontos para “harmonizar” fontes." }
        ] },
      { toolId := some "crb-65"
        claimIds := #["formula-1", "recommendation-1"]
        method := "CRB-65, versão sem ureia do escore de gravidade da pneumonia adquirida na comunidade, conforme NICE NG250; o modo não lê nem pontua ureia mesmo que exista valor residual no formulário."
        population := "Adultos com pneumonia adquirida na comunidade, especialmente em atenção primária/ambientes sem disponibilidade imediata de ureia. O schema usa idade inteira de 18 a 130 anos."
        variant := "NICE NG250/Lim sem ureia: FR ≥30, PAS <90 ou PAD ≤60 e idade ≥65. O runtime mantém a mesma versão 1.2.0 do módulo CURB/CRB e zera semanticamente qualquer ureia irrelevante ao trocar para CRB."
        calculation := "Um ponto para cada: confusão; FR ≥30/min; PAS <90 mmHg ou PAD ≤60 mmHg; idade ≥65 anos. Soma 0–4. Ureia é nula/não avaliada neste modo."
        thresholds := "0: baixo risco; 1–2: risco intermediário; 3–4: alto risco de mortalidade em 30 dias. O runtime diferencia recomendações de local de cuidado para 1 versus 2: 2 aciona consideração explícita de encaminhamento hospitalar."
        interpretation := "NICE usa CRB-65 em atenção primária junto com julgamento clínico: 0 pode apoiar cuidado primário com orientações de sinais de alarme e retorno; 1 exige decisão individualizada entre opções de cuidado; ≥2 deve motivar consideração de encaminhamento hospitalar, além de sinais de doença grave independentemente do escore."
        limitations := "Não inclui ureia nem comorbidades e não mede hipóxia, sepse ou necessidade de suporte de órgão. A adaptação SBPT 2018 usa FR >30 e PAD <60, diferindo da variante NICE implementada; essas fronteiras não são intercambiáveis."
        inputs := #[
          { label := "Confusão mental", unit := "Sim/Não explícito" },
          { label := "Frequência respiratória", unit := "respirações/min" },
          { label := "Pressão arterial sistólica", unit := "mmHg" },
          { label := "Pressão arterial diastólica", unit := "mmHg" },
          { label := "Idade", unit := "anos" }
        ]
        sources := #[
          lim2003PublicSource,
          niceNg250PublicSource,
          sbpt2018PublicSource
        ]
        correspondence :=
          { status := "matched"
            summary := "Os quatro componentes e as faixas de risco correspondem à variante NICE selecionada. A implementação também preserva corretamente a ausência do componente ureia em CRB-65." }
        discrepancies := #[
          { claim := "A versão brasileira SBPT 2018 e o CRB-65 NICE têm as mesmas fronteiras de frequência respiratória e pressão diastólica."
            observed := "SBPT publica FR >30 e PAD <60; NICE e o runtime usam FR ≥30 e PAD ≤60."
            sources := #["niceNg250", "sbpt2018"]
            nature := "Diferença de variante nos pontos exatos de corte."
            humanDecision := "Definir protocolo normativo local antes de substituir a variante declarada do produto." }
        ] }
    ] }

def descriptor : CalculatorDescriptor :=
  let modeSchema := Schema.stringEnum #["curb-65", "crb-65"]
  let bandSchema := Schema.object #[
    ("key", Schema.string), ("label", Schema.string), ("min", (NumberRange.fromNats 0 5).schema true),
    ("max", (NumberRange.fromNats 0 5).schema true), ("tone", Schema.stringEnum #["info", "warning", "danger"])
  ] #[("shortLabel", Schema.string)]
  let commonInputFields := #[
    ("confusion", Schema.boolean),
    ("respiratoryRate", respiratoryRange.schema),
    ("systolicBloodPressure", systolicRange.schema),
    ("diastolicBloodPressure", diastolicRange.schema),
    ("ageYears", ageRange.schema true)
  ]
  let ureaSchema := Schema.object #[
    ("value", .obj #[("type", .str "number"), ("minimum", Value.ofNat 0)]),
    ("unit", Schema.stringEnum #["mmol-l", "mg-dl", "bun-mg-dl"])
  ]
  { id := calculatorId
    name := "CURB-65 / CRB-65"
    category := "respiratory-oxygenation"
    description := "Estratificação de gravidade da PAC pela versão Lim/NICE NG250"
    clinicalVersion := clinicalVersion
    verification := verification
    references := #[
      "Lim WS, et al. Thorax. 2003;58(5):377-382. DOI: 10.1136/thorax.58.5.377",
      "NICE. Pneumonia: diagnosis and management. NG250, 2025, recommendations 1.2.1–1.2.9 e 1.2.11. https://www.nice.org.uk/guidance/ng250/chapter/recommendations",
      "Corrêa RA, et al. J Bras Pneumol. 2018;44(5):405-423. https://pmc.ncbi.nlm.nih.gov/articles/PMC6467584/"
    ]
    inputSchemaJson := .obj #[("type", .str "object"), ("oneOf", .arr #[
      Schema.object (#[
        ("mode", Schema.stringEnum #["curb-65"]), ("urea", ureaSchema)
      ] ++ commonInputFields),
      Schema.object (#[("mode", Schema.stringEnum #["crb-65"])] ++ commonInputFields)
        #[("urea", ureaSchema)]
    ])]
    resultSchemaJson := Schema.object #[
      ("mode", modeSchema),
      ("score", (NumberRange.fromNats 0 5).schema true),
      ("criteria", Schema.object #[
        ("confusion", Schema.boolean),
        ("urea", .obj #[("type", .arr #[.str "boolean", .str "null"])]),
        ("respiratoryRate", Schema.boolean),
        ("bloodPressure", Schema.boolean),
        ("age65", Schema.boolean)
      ]),
      ("ureaEvaluated", Schema.boolean),
      ("interpretation", ClinicalInterpretation.schema),
      ("scoreBands", .obj #[("type", .str "array"), ("items", bandSchema),
        ("minItems", Value.ofNat 3), ("maxItems", Value.ofNat 3)])
    ]
    evaluate := evaluateJson }

end MedCalc.Calculators.Curb65
