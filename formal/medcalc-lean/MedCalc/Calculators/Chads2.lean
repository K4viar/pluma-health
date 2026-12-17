module

public import MedCalc.Types

public section

namespace MedCalc.Calculators.Chads2

open MedCalc.Json MedCalc.Types

def calculatorId := "chads2-escore"
def clinicalVersion := "2.0.0"

structure Input where
  hasCongestiveHeartFailure : Bool
  hasHypertension : Bool
  ageAtLeast75 : Bool
  hasDiabetes : Bool
  hasPriorStrokeOrTia : Bool

def scoredAnswers (input : Input) : Array (String × Bool × Nat) := #[
  ("Insuficiência cardíaca", input.hasCongestiveHeartFailure, 1),
  ("Hipertensão", input.hasHypertension, 1),
  ("Idade >=75 anos", input.ageAtLeast75, 1),
  ("Diabetes", input.hasDiabetes, 1),
  ("AVC ou AIT prévio", input.hasPriorStrokeOrTia, 2)
]

def answerPoints (answer : Bool) (weight : Nat) : Nat :=
  if answer then weight else 0

def calculateScore (input : Input) : Nat :=
  (scoredAnswers input).foldl (fun total (_, answer, weight) => total + answerPoints answer weight) 0

theorem score_le_six (input : Input) : calculateScore input ≤ 6 := by
  rcases input with ⟨c, h, a, d, s⟩
  cases c <;> cases h <;> cases a <;> cases d <;> cases s <;> decide

theorem prior_event_adds_two (c h a d : Bool) :
    calculateScore ⟨c, h, a, d, true⟩ = calculateScore ⟨c, h, a, d, false⟩ + 2 := by
  cases c <;> cases h <;> cases a <;> cases d <;> decide

def annualRiskTenths (score : Fin 7) : Nat :=
  (#[19, 28, 40, 59, 85, 125, 182] : Array Nat)[score.val]'(by exact score.isLt)

theorem gage_historical_rates :
    List.ofFn annualRiskTenths = [19, 28, 40, 59, 85, 125, 182] := by decide

def displayBand (score : Nat) : Severity × Tone :=
  if score ≥ 4 then (.high, .danger)
  else if score ≥ 2 then (.moderate, .warning)
  else (.low, .info)

theorem display_thresholds (score : Nat) :
    ((displayBand score).1 = .high ↔ 4 ≤ score) ∧
    ((displayBand score).1 = .moderate ↔ 2 ≤ score ∧ score < 4) := by
  by_cases high : 4 ≤ score
  · simp [displayBand, high, Nat.not_lt.mpr high]
  · by_cases moderate : 2 ≤ score
    · simp [displayBand, high, moderate, Nat.lt_of_not_ge high]
    · simp [displayBand, high, moderate]

def interpret (score : Nat) (risk : JsonNum) : ClinicalInterpretation :=
  { severity := (displayBand score).1
    summary := s!"CHADS2 {score}/6; risco anual de AVC estimado {risk.toString}% sem terapia antitrombótica."
    recommendationLevel := .consider
    recommendations := #[
      "Use o CHA₂DS₂-VA e a diretriz vigente para decisões atuais de anticoagulação; mantenha o CHADS2 apenas como comparação histórica."
    ]
    warnings := #[
      { level := .info
        message := "CHADS2 é um modelo histórico e não substitui o CHA₂DS₂-VA adotado pela SBC 2025." }
    ] }

def calculate (input : Input) : SimpleClinicalResult :=
  let score := calculateScore input
  let scoreNum := JsonNum.ofNat score
  let risk := JsonNum.ofScaled (annualRiskTenths ⟨score, Nat.lt_succ_of_le (score_le_six input)⟩) 1
  { title := "CHADS2"
    value := .num scoreNum
    unit := some "pontos"
    tone := (displayBand score).2
    interpretation := interpret score risk
    metrics := some #[
      { label := "Risco anual de AVC sem terapia", value := .num risk, unit := some "%" }
    ]
    breakdown := some ((scoredAnswers input).map fun (label, answer, weight) =>
      { label
        value := .str (if answer then "sim" else "não")
        points := some (JsonNum.ofNat (answerPoints answer weight)) })
    extraFields := #[("score", .num scoreNum), ("annualStrokeRiskPercent", .num risk)] }

theorem recommendations_are_only_contextual (input : Input) :
    (calculate input).interpretation.recommendationLevel = .consider := by rfl

def parseInput (input : Value) : Option Input := do
  let hasCongestiveHeartFailure ← input.getBool? "hasCongestiveHeartFailure"
  let hasHypertension ← input.getBool? "hasHypertension"
  let ageAtLeast75 ← input.getBool? "ageAtLeast75"
  let hasDiabetes ← input.getBool? "hasDiabetes"
  let hasPriorStrokeOrTia ← match input.getField? "hasPriorStrokeOrTia" with
    | some (.bool answer) => some answer
    | some _ => none
    | none => if input.getBool? "hasPriorStrokeTiaOrThromboembolism" == some false then some false else none
  return { hasCongestiveHeartFailure, hasHypertension, ageAtLeast75, hasDiabetes, hasPriorStrokeOrTia }

def verification : VerificationReport :=
  { status := .partiallyVerified
    provenProperties := #[
      "all_answer_combinations_score_at_most_six",
      "prior_event_adds_two_points",
      "gage_historical_rates_match_all_seven_scores",
      "display_severity_matches_the_application_thresholds",
      "result_recommendation_is_always_contextual"
    ]
    unverifiedScope := #[
      "Gage et al. atribuíram dois pontos ao antecedente de AVC ou AIT. Um relato antigo que reúne AVC, AIT e outros tromboembolismos requer confirmação do evento cerebral.",
      "The presentation bands are application labels. The historical estimates do not establish current treatment or an individual prognosis."
    ] }

def evaluateJson (input : Value) : Value :=
  match parseInput input with
  | none => errorEnvelope calculatorId clinicalVersion "INVALID_INPUT" "Informe todos os critérios CHADS2. Confirme AVC ou AIT prévio no campo hasPriorStrokeOrTia. Outros tromboembolismos isolados não pontuam."
  | some data => okEnvelope calculatorId clinicalVersion verification (calculate data).toJson

def evidence : ScientificEvidence :=
  { sources := #[
      { id := "reference-1"
        citation := "Gage BF, et al. JAMA. 2001;285(22):2864-2870. DOI: 10.1001/jama.285.22.2864"
        url := "https://doi.org/10.1001/jama.285.22.2864"
        version := "2001" },
      { id := "reference-2"
        citation := "Cintra FD, et al. Diretriz Brasileira de Fibrilação Atrial – 2025. Arq Bras Cardiol. 2025;122(9):e20250618. DOI: 10.36660/abc.20250618"
        url := "https://pmc.ncbi.nlm.nih.gov/articles/PMC13400077/"
        version := "Diretriz Brasileira de Fibrilação Atrial, 2025" },
      { id := "reference-3"
        citation := "Van Gelder IC, et al. 2024 ESC Guidelines for the management of atrial fibrillation. Eur Heart J. 2024;45(36):3314-3414. DOI: 10.1093/eurheartj/ehae176"
        url := "https://doi.org/10.1093/eurheartj/ehae176"
        version := "2024" },
      { id := "reference-4"
        citation := "Joglar JA, et al. 2023 ACC/AHA/ACCP/HRS Guideline for the Diagnosis and Management of Atrial Fibrillation. Circulation. 2024;149:e1-e156. DOI: 10.1161/CIR.0000000000001193"
        url := "https://doi.org/10.1161/CIR.0000000000001193"
        version := "2023" }
    ]
    claims := #[
      { id := "formula-1"
        kind := .formula
        statement := "CHADS2 histórico soma 1 para IC, hipertensão, idade ≥75 e diabetes, mais 2 para AVC/AIT prévio; total 0–6."
        sources := #[{ sourceId := "reference-1", locator := "Gage, p. 2864 e Methods, p. 2865: preditores e peso 2 de AVC/AIT" }]
        declarations := #["MedCalc.Calculators.Chads2.scoredAnswers", "MedCalc.Calculators.Chads2.answerPoints", "MedCalc.Calculators.Chads2.calculateScore"]
        theorems := #["MedCalc.Calculators.Chads2.score_le_six", "MedCalc.Calculators.Chads2.prior_event_adds_two"]
        support := .sourceVerified
        notes := "O artigo nomeia AVC ou AIT prévios. O formulário e o avaliador exigem confirmação desse evento, sem incluir embolia periférica isolada." },
      { id := "classification-1"
        kind := .classification
        statement := "Taxas históricas 0–6 são 1,9; 2,8; 4,0; 5,9; 8,5; 12,5; 18,2 por 100 pacientes-ano; estratos visuais 0–1, 2–3, 4–6 não definem anticoagulação atual."
        sources := #[{ sourceId := "reference-1", locator := "Gage, resumo e Tabela 2, risco ajustado por 100 pacientes-ano para 0 a 6 pontos" }, { sourceId := "reference-2", locator := "Diretriz brasileira de FA, Tabela 5 e Quadro 5, esquema atual de anticoagulação" }]
        declarations := #["MedCalc.Calculators.Chads2.annualRiskTenths", "MedCalc.Calculators.Chads2.displayBand", "MedCalc.Calculators.Chads2.interpret"]
        theorems := #["MedCalc.Calculators.Chads2.gage_historical_rates", "MedCalc.Calculators.Chads2.display_thresholds", "MedCalc.Calculators.Chads2.recommendations_are_only_contextual"]
        support := .sourceVerified
        notes := "As sete taxas foram comparadas à publicação original. São estimativas históricas no NRAF. A recomendação brasileira contemporânea usa o CHA₂DS₂-VA." }
    ]
    publicDocs := #[
      { toolId := some "chads2-escore"
        method := "Soma histórica CHADS2 para risco de AVC na FA."
        population := "FA, comparação histórica de risco em ausência de terapia antitrombótica."
        variant := "CHADS2 original histórico, sem recomendação de anticoagulação derivada da faixa."
        calculation := "IC, HAS, idade≥75 e DM valem 1; AVC ou AIT prévio 2; total 0–6. Tabela do código:1,9/2,8/4,0/5,9/8,5/12,5/18,2% ao ano."
        thresholds := "Tonalidade:0–1 baixa,2–3 moderada,≥4 alta; rótulos de exibição não são limiares atuais de anticoagulação."
        interpretation := "Use instrumento contemporâneo para decisão; CHADS2 serve de comparação."
        limitations := "AVC ou AIT prévio somam dois pontos. As taxas históricas foram ajustadas na coorte NRAF. A SBC atual usa o CHA₂DS₂-VA para orientar anticoagulação."
        inputs := #[
          { label := "IC, HAS, idade ≥75, DM e AVC ou AIT prévio", unit := "sim/não" }
        ]
        sources := #[
          { id := "gage2001"
            reference := .publicContext "Gage BF, et al. JAMA. 2001;285:2864–2870." (some "https://pubmed.ncbi.nlm.nih.gov/11401607/")
            role := "definition"
            supports := #["method", "population", "calculation", "thresholds", "variant"]
            checkStatus := "relevant-content-checked"
            checkedOn := "2026-11-21"
            checkNote := "Gage et al., pp. 2864–2865 e Tabela 2. Foram comparados os cinco fatores, o peso do antecedente de AVC/AIT e as sete taxas anuais ajustadas." },
          { id := "sbc-fa2025"
            reference := .evidence "reference-2" (some "Cintra FD, et al. Diretriz Brasileira de Fibrilação Atrial 2025. DOI:10.36660/abc.20250618.") (some "https://pmc.ncbi.nlm.nih.gov/articles/PMC13400077")
            role := "context"
            supports := #["interpretation", "limitations", "variant"]
            checkStatus := "relevant-content-checked"
            checkedOn := "2026-11-21"
            checkNote := "Tabela 5 CHA₂DS₂-VA e Quadro 5 de prevenção tromboembólica conferidos, inclusive cortes 0/1/≥2 e papel auxiliar do HAS-BLED. Percentuais históricos VASc não foram comparados a essa diretriz." }
        ]
        correspondence :=
          { status := "matched"
            summary := "Cinco preditores, pesos e sete taxas comparados a Gage et al. O antecedente de dois pontos é AVC ou AIT." } }
    ] }

def descriptor : CalculatorDescriptor :=
  { id := calculatorId
    name := "CHADS₂ Escore"
    category := "cardiovascular"
    description := "Pontua o CHADS2 histórico para comparação, sem orientar a anticoagulação atual"
    clinicalVersion := clinicalVersion
    verification := verification
    references := #[
      "Gage BF, et al. JAMA. 2001;285(22):2864-2870. DOI: 10.1001/jama.285.22.2864",
      "Cintra FD, et al. Diretriz Brasileira de Fibrilação Atrial – 2025. Arq Bras Cardiol. 2025;122(9):e20250618. DOI: 10.36660/abc.20250618",
      "Van Gelder IC, et al. 2024 ESC Guidelines for the management of atrial fibrillation. Eur Heart J. 2024;45(36):3314-3414. DOI: 10.1093/eurheartj/ehae176",
      "Joglar JA, et al. 2023 ACC/AHA/ACCP/HRS Guideline for the Diagnosis and Management of Atrial Fibrillation. Circulation. 2024;149:e1-e156. DOI: 10.1161/CIR.0000000000001193"
    ]
    inputSchemaJson := Schema.object #[
      ("hasCongestiveHeartFailure", Schema.boolean),
      ("hasHypertension", Schema.boolean),
      ("ageAtLeast75", Schema.boolean),
      ("hasDiabetes", Schema.boolean),
      ("hasPriorStrokeOrTia", Schema.boolean)
    ]
    resultSchemaJson := SimpleClinicalResult.schema #[
      ("score", Schema.integer),
      ("annualStrokeRiskPercent", Schema.number)
    ] (valueSchema := Schema.integer)
    scoreBands := #[
      { key := "low", label := "Faixa de exibição baixa",
        shortLabel := some "Baixa", min := 0, max := 1, tone := .info },
      { key := "moderate", label := "Faixa de exibição moderada",
        shortLabel := some "Moderada", min := 2, max := 3, tone := .warning },
      { key := "high", label := "Faixa de exibição alta",
        shortLabel := some "Alta", min := 4, max := 6, tone := .danger }
    ]
    evaluate := evaluateJson }

end MedCalc.Calculators.Chads2
