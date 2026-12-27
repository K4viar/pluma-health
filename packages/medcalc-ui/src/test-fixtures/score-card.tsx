import {
  CalculatorId,
  EncounterId,
  PatientId,
  ProposalId,
  type ComputableScoreCard,
  type PartialScoreCard,
  type TriStateField,
} from "@pluma/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { EmbeddedScoreCard } from "../index";
import { knownInputs } from "@pluma/medcalc-core/calculator-fields";
import { recalculateScore } from "../score-card-model";

const identity = {
  proposalId: ProposalId.make("score-review"),
  encounterId: EncounterId.make("encounter-1"),
  patientId: PatientId.make("patient-1"),
};

const evidence = {
  sourceKind: "audio_transcript",
  sourceId: "transcript-1",
  excerpt: "ECG normal",
  timestampMs: 0,
  checkedSources: ["manual-1", "transcript-1"],
} as const;

const computable: ComputableScoreCard = {
  ...identity,
  kind: "computable",
  calculatorId: CalculatorId.make("heart-score"),
  calculatorName: "HEART Score",
  calculatorVersion: "1.1.1",
  fields: {
    ecg: { state: "Confirmed", value: 0, evidence },
    history: { state: "Confirmed", value: 2, evidence },
  },
  scoreDisplay: "2 pontos",
  category: "Baixo risco",
  severity: "low",
  interpretation: "Resultado de revisão do HEART Score.",
  engineStamp: {
    engine: "medcalc-lean",
    engineVersion: "1.0.0",
    computedAt: "2026-01-01T00:00:00.000Z",
  },
};

const absent = {
  state: "Missing",
  evidence: { sourceKind: "structured_chart", sourceId: null, checkedSources: ["evolução-1"] },
} satisfies TriStateField;

const partial: PartialScoreCard = {
  ...identity,
  kind: "partial",
  calculatorId: CalculatorId.make("curb-65"),
  calculatorName: "CURB-65 / CRB-65",
  calculatorVersion: "1.2.0",
  fields: {
    mode: { state: "Confirmed", value: "crb-65", evidence },
    confusion: absent,
    respiratoryRate: { state: "Confirmed", value: 18, evidence },
    systolicBloodPressure: { state: "Confirmed", value: 120, evidence },
    diastolicBloodPressure: { state: "Confirmed", value: 80, evidence },
    ageYears: absent,
  },
  missingFields: ["confusion", "ageYears"],
};

const renal: PartialScoreCard = {
  ...partial,
  calculatorId: CalculatorId.make("clearance-de-creatinina-ckd-epi"),
  calculatorName: "CKD-EPI 2021",
  calculatorVersion: "2.0.0",
  fields: {
    ageYears: absent,
    sex: absent,
    serumCreatinineMgDl: absent,
    isPregnant: absent,
    hasUnstableCreatinine: absent,
  },
  missingFields: ["ageYears", "sex", "serumCreatinineMgDl", "isPregnant", "hasUnstableCreatinine"],
};

const cam: PartialScoreCard = {
  ...partial,
  calculatorName: "CAM-ICU",
  calculatorId: CalculatorId.make("cam-icu-delirium"),
  fields: {
    rassScore: absent,
    hasAcuteChangeOrFluctuation: absent,
    saveAhaartErrorCount: absent,
    disorganizedThinkingErrorCount: absent,
  },
  missingFields: [
    "rassScore",
    "hasAcuteChangeOrFluctuation",
    "saveAhaartErrorCount",
    "disorganizedThinkingErrorCount",
  ],
};

const cage: ComputableScoreCard = {
  ...computable,
  calculatorName: "CAGE",
  calculatorId: CalculatorId.make("cage"),
  calculatorVersion: "1.2.0",
  fields: {
    cutDown: {
      state: "Confirmed",
      value: true,
      evidence: { ...evidence, excerpt: "Pensou em reduzir o consumo de álcool." },
    },
    annoyed: {
      state: "ExplicitlyDenied",
      evidence: { ...evidence, excerpt: "Nega irritação com comentários sobre o modo de beber." },
    },
    guilty: {
      state: "Confirmed",
      value: true,
      evidence: { ...evidence, excerpt: "Sentiu culpa por beber." },
    },
    eyeOpener: {
      state: "ExplicitlyDenied",
      evidence: { ...evidence, excerpt: "Nega beber pela manhã para se sentir melhor." },
    },
  },
};

const card =
  location.hash === "#cage"
    ? await recalculateScore(cage, knownInputs(cage.fields), cage.fields)
    : location.hash === "#renal"
      ? renal
      : location.hash === "#cam"
        ? cam
        : location.hash === "#partial"
          ? partial
          : computable;

function Fixture() {
  const [insertions, setInsertions] = useState(0);
  const [recalculated, setRecalculated] = useState<ComputableScoreCard>();
  return (
    <>
      <EmbeddedScoreCard
        card={card}
        onInsertIntoNote={() => setInsertions((count) => count + 1)}
        onRecalculated={setRecalculated}
      />
      <output data-testid="insertions">{insertions}</output>
      <output data-testid="recalculated">{recalculated ? JSON.stringify(recalculated) : ""}</output>
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing test root");
createRoot(root).render(<Fixture />);
