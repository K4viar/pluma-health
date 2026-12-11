import { Schema } from "effect";
import type { SimpleCalculatorField } from "../index";
import { parseSchemaForm } from "../index";

import {
  canadianCtHeadInputSchema,
  canadianCSpineInputSchema,
  nexusCSpineInputSchema,
  ottawaAnkleInputSchema,
  ottawaKneeInputSchema,
  type TraumaImagingRulesInput,
} from "@pluma/medcalc-core/apps/emergency-trauma/trauma-imaging-rules/schema";

export type TraumaImagingMode = TraumaImagingRulesInput["mode"];
export type TraumaFindingAnswer = boolean | null;

export interface TraumaImagingFormInput {
  mode: TraumaImagingMode;
  ageYears: string;
  gcsAtPresentation: string;
  vomitingEpisodes: string;
  retrogradeAmnesiaMinutes: string;
  ankleInjuryAgeDays: string;
  kneeInjuryAgeDays: string;
  cchrMinorHeadInjuryWithin24Hours: TraumaFindingAnswer;
  cchrTraumaIsPrimaryEvent: TraumaFindingAnswer;
  cchrWitnessedLocAmnesiaOrDisorientation: TraumaFindingAnswer;
  cchrGcsLessThan15At2Hours: TraumaFindingAnswer;
  cchrSuspectedOpenOrDepressedSkullFracture: TraumaFindingAnswer;
  cchrBasalSkullSigns: TraumaFindingAnswer;
  cchrDangerousMechanism: TraumaFindingAnswer;
  cchrAnticoagulantOrRelevantAntiplatelet: TraumaFindingAnswer;
  cchrKnownCoagulopathy: TraumaFindingAnswer;
  cchrPostTraumaticSeizure: TraumaFindingAnswer;
  cchrPenetratingSkullInjury: TraumaFindingAnswer;
  cchrAcuteFocalNeurologicDeficit: TraumaFindingAnswer;
  cchrUnstableVitalSignsOrMajorTrauma: TraumaFindingAnswer;
  cchrReturningForReassessment: TraumaFindingAnswer;
  cchrPregnant: TraumaFindingAnswer;
  cSpineBluntTrauma: TraumaFindingAnswer;
  cSpineGcs15: TraumaFindingAnswer;
  cSpineStableVitalSigns: TraumaFindingAnswer;
  cSpineInjuryWithin48Hours: TraumaFindingAnswer;
  cSpineNeckPain: TraumaFindingAnswer;
  cSpineVisibleInjuryAboveClavicles: TraumaFindingAnswer;
  cSpineDangerousMechanism: TraumaFindingAnswer;
  cSpineParesthesiasInExtremities: TraumaFindingAnswer;
  cSpineSimpleRearEndMvc: TraumaFindingAnswer;
  cSpineSittingInEd: TraumaFindingAnswer;
  cSpineAmbulatoryAnyTime: TraumaFindingAnswer;
  cSpineDelayedNeckPain: TraumaFindingAnswer;
  cSpineMidlineTenderness: TraumaFindingAnswer;
  cSpineCanRotate45LeftAndRight: TraumaFindingAnswer;
  cSpineAcuteParalysis: TraumaFindingAnswer;
  cSpineKnownVertebralDiseaseOrPreviousSurgery: TraumaFindingAnswer;
  cSpinePenetratingNeckTrauma: TraumaFindingAnswer;
  cSpineReturningForReassessment: TraumaFindingAnswer;
  cSpinePregnant: TraumaFindingAnswer;
  nexusBluntCervicalTrauma: TraumaFindingAnswer;
  nexusPenetratingTrauma: TraumaFindingAnswer;
  nexusMidlineTenderness: TraumaFindingAnswer;
  nexusFocalNeurologicDeficit: TraumaFindingAnswer;
  nexusAlteredAlertness: TraumaFindingAnswer;
  nexusIntoxication: TraumaFindingAnswer;
  nexusPainfulDistractingInjury: TraumaFindingAnswer;
  ottawaAnkleAcuteTrauma: TraumaFindingAnswer;
  ottawaAnkleMalleolarZonePain: TraumaFindingAnswer;
  ottawaAnkleMidfootZonePain: TraumaFindingAnswer;
  ottawaAnkleLateralMalleolusTenderness: TraumaFindingAnswer;
  ottawaAnkleMedialMalleolusTenderness: TraumaFindingAnswer;
  ottawaAnkleNavicularTenderness: TraumaFindingAnswer;
  ottawaAnkleFifthMetatarsalTenderness: TraumaFindingAnswer;
  ottawaAnkleUnableFourStepsImmediately: TraumaFindingAnswer;
  ottawaAnkleUnableFourStepsInEd: TraumaFindingAnswer;
  ottawaAnkleReturningForReassessment: TraumaFindingAnswer;
  ottawaAnklePriorImagingForThisInjury: TraumaFindingAnswer;
  ottawaAnkleMultipleTrauma: TraumaFindingAnswer;
  ottawaAnkleObviousDeformity: TraumaFindingAnswer;
  ottawaAnkleAlteredLevelOfConsciousness: TraumaFindingAnswer;
  ottawaAnkleUnreliableExamOrUnableToCommunicate: TraumaFindingAnswer;
  ottawaAnkleNeurovascularOrPeripheralNerveDeficit: TraumaFindingAnswer;
  ottawaAnklePregnant: TraumaFindingAnswer;
  ottawaAnkleIsolatedSkinInjury: TraumaFindingAnswer;
  ottawaKneeAcuteInjury: TraumaFindingAnswer;
  ottawaKneeIsolatedPatellarTenderness: TraumaFindingAnswer;
  ottawaKneeFibularHeadTenderness: TraumaFindingAnswer;
  ottawaKneeUnableFlex90: TraumaFindingAnswer;
  ottawaKneeUnableFourStepsImmediately: TraumaFindingAnswer;
  ottawaKneeUnableFourStepsInEd: TraumaFindingAnswer;
  ottawaKneeReturningForReassessment: TraumaFindingAnswer;
  ottawaKneeReferredWithRadiographs: TraumaFindingAnswer;
  ottawaKneeOtherFracture: TraumaFindingAnswer;
  ottawaKneeIsolatedSkinInjury: TraumaFindingAnswer;
  ottawaKneeMultipleTrauma: TraumaFindingAnswer;
  ottawaKneePregnant: TraumaFindingAnswer;
  ottawaKneeParaplegia: TraumaFindingAnswer;
  ottawaKneeAlteredLevelOfConsciousness: TraumaFindingAnswer;
}

export type TraumaBooleanKey = {
  [Key in keyof TraumaImagingFormInput]: TraumaImagingFormInput[Key] extends TraumaFindingAnswer
    ? Key
    : never;
}[keyof TraumaImagingFormInput];

export interface TraumaCheckDefinition {
  field: TraumaBooleanKey;
  label: string;
  description?: string;
  kind: "applicability" | "criterion" | "exclusion";
}

export const TRAUMA_CHECKS = {
  "canadian-ct-head": [
    {
      field: "cchrMinorHeadInjuryWithin24Hours",
      label: "Trauma craniano menor e contuso nas últimas 24 horas",
      kind: "applicability",
    },
    {
      field: "cchrTraumaIsPrimaryEvent",
      label: "Trauma é claramente o evento primário",
      description: "Ausente quando síncope, convulsão ou outro evento primário precedeu o trauma.",
      kind: "applicability",
    },
    {
      field: "cchrWitnessedLocAmnesiaOrDisorientation",
      label: "Perda de consciência testemunhada, amnésia definida ou desorientação testemunhada",
      kind: "applicability",
    },
    { field: "cchrGcsLessThan15At2Hours", label: "GCS < 15 após 2 horas", kind: "criterion" },
    {
      field: "cchrSuspectedOpenOrDepressedSkullFracture",
      label: "Suspeita de fratura craniana aberta ou deprimida",
      kind: "criterion",
    },
    {
      field: "cchrBasalSkullSigns",
      label: "Sinais de fratura de base de crânio",
      description:
        "Hemotímpano, olhos de guaxinim, otorreia/rinorreia liquórica ou sinal de Battle.",
      kind: "criterion",
    },
    {
      field: "cchrDangerousMechanism",
      label: "Mecanismo perigoso para CCHR",
      description:
        "Pedestre atingido por veículo motorizado, ocupante ejetado de veículo motorizado ou queda de mais de 3 pés (≈91 cm) ou 5 degraus.",
      kind: "criterion",
    },
    {
      field: "cchrAnticoagulantOrRelevantAntiplatelet",
      label: "Anticoagulante ou antiagregante relevante",
      description: "Inclui anticoagulante e antiagregante diferente de aspirina em monoterapia.",
      kind: "exclusion",
    },
    {
      field: "cchrKnownCoagulopathy",
      label: "Coagulopatia ou distúrbio hemorrágico conhecido",
      kind: "exclusion",
    },
    {
      field: "cchrPostTraumaticSeizure",
      label: "Convulsão após o trauma e antes da avaliação",
      kind: "exclusion",
    },
    { field: "cchrPenetratingSkullInjury", label: "Lesão craniana penetrante", kind: "exclusion" },
    {
      field: "cchrAcuteFocalNeurologicDeficit",
      label: "Déficit neurológico focal agudo",
      kind: "exclusion",
    },
    {
      field: "cchrUnstableVitalSignsOrMajorTrauma",
      label: "Sinais vitais instáveis ou trauma maior/politrauma",
      kind: "exclusion",
    },
    {
      field: "cchrReturningForReassessment",
      label: "Retorno para reavaliação do mesmo trauma craniano",
      kind: "exclusion",
    },
    { field: "cchrPregnant", label: "Gestação atual", kind: "exclusion" },
  ],
  "canadian-c-spine": [
    {
      field: "cSpineBluntTrauma",
      label: "Trauma contuso de cabeça ou pescoço",
      kind: "applicability",
    },
    { field: "cSpineGcs15", label: "Paciente alerta, GCS 15", kind: "applicability" },
    { field: "cSpineStableVitalSigns", label: "Sinais vitais estáveis", kind: "applicability" },
    {
      field: "cSpineInjuryWithin48Hours",
      label: "Lesão ocorrida há no máximo 48 horas",
      kind: "applicability",
    },
    {
      field: "cSpineNeckPain",
      label: "Dor cervical após o trauma",
      description:
        "Se ausente, a regra só se aplica com lesão visível acima das clavículas, sem deambulação e mecanismo perigoso.",
      kind: "applicability",
    },
    {
      field: "cSpineVisibleInjuryAboveClavicles",
      label: "Lesão visível acima das clavículas",
      description: "Necessária para aplicar a regra a paciente sem dor cervical.",
      kind: "applicability",
    },
    {
      field: "cSpineDangerousMechanism",
      label: "Mecanismo perigoso para Canadian C-Spine",
      description:
        "Queda ≥3 pés/5 degraus, carga axial, colisão >100 km/h, capotamento/ejeção, veículo recreativo motorizado ou colisão de bicicleta.",
      kind: "criterion",
    },
    {
      field: "cSpineParesthesiasInExtremities",
      label: "Parestesias em extremidades",
      kind: "criterion",
    },
    {
      field: "cSpineSimpleRearEndMvc",
      label: "Colisão traseira simples",
      description:
        "Não inclui empurrão para tráfego oposto, impacto por ônibus/caminhão grande ou veículo em alta velocidade, nem capotamento.",
      kind: "criterion",
    },
    { field: "cSpineSittingInEd", label: "Sentado no pronto atendimento", kind: "criterion" },
    { field: "cSpineAmbulatoryAnyTime", label: "Deambulou em algum momento", kind: "criterion" },
    {
      field: "cSpineDelayedNeckPain",
      label: "Dor cervical de início tardio",
      description: "Dor que não começou imediatamente após o trauma.",
      kind: "criterion",
    },
    {
      field: "cSpineMidlineTenderness",
      label: "Dor à palpação na linha média cervical",
      kind: "criterion",
    },
    {
      field: "cSpineCanRotate45LeftAndRight",
      label: "Consegue rodar ativamente 45° para ambos os lados",
      kind: "criterion",
    },
    { field: "cSpineAcuteParalysis", label: "Paralisia aguda", kind: "exclusion" },
    {
      field: "cSpineKnownVertebralDiseaseOrPreviousSurgery",
      label: "Doença vertebral conhecida ou cirurgia cervical prévia",
      kind: "exclusion",
    },
    {
      field: "cSpinePenetratingNeckTrauma",
      label: "Trauma cervical penetrante",
      kind: "exclusion",
    },
    {
      field: "cSpineReturningForReassessment",
      label: "Retorno para reavaliação da mesma lesão",
      kind: "exclusion",
    },
    { field: "cSpinePregnant", label: "Gestação atual", kind: "exclusion" },
  ],
  "nexus-c-spine": [
    { field: "nexusBluntCervicalTrauma", label: "Trauma cervical contuso", kind: "applicability" },
    { field: "nexusPenetratingTrauma", label: "Trauma penetrante", kind: "exclusion" },
    { field: "nexusMidlineTenderness", label: "Dor em linha média cervical", kind: "criterion" },
    { field: "nexusFocalNeurologicDeficit", label: "Déficit neurológico focal", kind: "criterion" },
    { field: "nexusAlteredAlertness", label: "Alteração do nível de alerta", kind: "criterion" },
    { field: "nexusIntoxication", label: "Intoxicação", kind: "criterion" },
    {
      field: "nexusPainfulDistractingInjury",
      label: "Lesão dolorosa distrativa",
      description:
        "Por exemplo, fratura de osso longo ou outra lesão capaz de desviar a percepção da dor cervical.",
      kind: "criterion",
    },
  ],
  "ottawa-ankle": [
    {
      field: "ottawaAnkleAcuteTrauma",
      label: "Trauma agudo de tornozelo ou mediopé",
      kind: "applicability",
    },
    { field: "ottawaAnkleMalleolarZonePain", label: "Dor na zona maleolar", kind: "applicability" },
    { field: "ottawaAnkleMidfootZonePain", label: "Dor na zona do mediopé", kind: "applicability" },
    {
      field: "ottawaAnkleLateralMalleolusTenderness",
      label: "Dor óssea na borda posterior dos 6 cm distais ou ponta do maléolo lateral",
      kind: "criterion",
    },
    {
      field: "ottawaAnkleMedialMalleolusTenderness",
      label: "Dor óssea na borda posterior dos 6 cm distais ou ponta do maléolo medial",
      kind: "criterion",
    },
    {
      field: "ottawaAnkleNavicularTenderness",
      label: "Dor óssea no navicular",
      kind: "criterion",
    },
    {
      field: "ottawaAnkleFifthMetatarsalTenderness",
      label: "Dor óssea na base do 5º metatarso",
      kind: "criterion",
    },
    {
      field: "ottawaAnkleUnableFourStepsImmediately",
      label: "Incapaz de dar 4 passos imediatamente após a lesão",
      kind: "criterion",
    },
    {
      field: "ottawaAnkleUnableFourStepsInEd",
      label: "Incapaz de dar 4 passos na avaliação atual",
      kind: "criterion",
    },
    {
      field: "ottawaAnkleReturningForReassessment",
      label: "Retorno para reavaliação da mesma lesão",
      kind: "exclusion",
    },
    {
      field: "ottawaAnklePriorImagingForThisInjury",
      label: "Já veio encaminhado com radiografia desta lesão",
      kind: "exclusion",
    },
    {
      field: "ottawaAnkleMultipleTrauma",
      label: "Politrauma ou múltiplas lesões dolorosas",
      kind: "exclusion",
    },
    {
      field: "ottawaAnkleObviousDeformity",
      label: "Deformidade óbvia ou suspeita de fratura/luxação",
      description:
        "A decisão deve seguir o protocolo de trauma; não use uma regra de exclusão de radiografia.",
      kind: "exclusion",
    },
    {
      field: "ottawaAnkleAlteredLevelOfConsciousness",
      label: "Alteração do nível de consciência",
      kind: "exclusion",
    },
    {
      field: "ottawaAnkleUnreliableExamOrUnableToCommunicate",
      label: "Exame não confiável ou incapacidade de comunicar/seguir instruções",
      description: "Inclui intoxicação, agitação ou incapacidade cognitiva para o teste funcional.",
      kind: "exclusion",
    },
    {
      field: "ottawaAnkleNeurovascularOrPeripheralNerveDeficit",
      label: "Déficit neurovascular ou doença/deficiência de nervo periférico",
      kind: "exclusion",
    },
    { field: "ottawaAnklePregnant", label: "Gestação atual", kind: "exclusion" },
    {
      field: "ottawaAnkleIsolatedSkinInjury",
      label: "Lesão isolada da pele, sem lesão musculoesquelética subjacente",
      description: "Por exemplo, laceração superficial, abrasão ou queimadura isolada.",
      kind: "exclusion",
    },
  ],
  "ottawa-knee": [
    {
      field: "ottawaKneeAcuteInjury",
      label: "Trauma contuso agudo do joelho",
      kind: "applicability",
    },
    {
      field: "ottawaKneeIsolatedPatellarTenderness",
      label: "Dor isolada à palpação da patela",
      description: "Dor na patela sem outra dor óssea no joelho.",
      kind: "criterion",
    },
    {
      field: "ottawaKneeFibularHeadTenderness",
      label: "Dor à palpação da cabeça da fíbula",
      kind: "criterion",
    },
    {
      field: "ottawaKneeUnableFlex90",
      label: "Incapaz de flexionar o joelho a 90°",
      kind: "criterion",
    },
    {
      field: "ottawaKneeUnableFourStepsImmediately",
      label: "Incapaz de dar 4 passos imediatamente após a lesão",
      kind: "criterion",
    },
    {
      field: "ottawaKneeUnableFourStepsInEd",
      label: "Incapaz de dar 4 passos na avaliação atual",
      kind: "criterion",
    },
    {
      field: "ottawaKneeReturningForReassessment",
      label: "Retorno para reavaliação da mesma lesão",
      kind: "exclusion",
    },
    {
      field: "ottawaKneeReferredWithRadiographs",
      label: "Encaminhamento de outro serviço com radiografia desta lesão do joelho",
      kind: "exclusion",
    },
    {
      field: "ottawaKneeOtherFracture",
      label: "Outra fratura identificada no mesmo trauma",
      kind: "exclusion",
    },
    {
      field: "ottawaKneeIsolatedSkinInjury",
      label: "Lesão isolada da pele, sem lesão musculoesquelética subjacente",
      description: "Por exemplo, laceração superficial, abrasão ou queimadura isolada.",
      kind: "exclusion",
    },
    {
      field: "ottawaKneeMultipleTrauma",
      label: "Politrauma ou múltiplas lesões",
      kind: "exclusion",
    },
    { field: "ottawaKneePregnant", label: "Gestação atual", kind: "exclusion" },
    { field: "ottawaKneeParaplegia", label: "Paraplegia", kind: "exclusion" },
    {
      field: "ottawaKneeAlteredLevelOfConsciousness",
      label: "Alteração do nível de consciência",
      kind: "exclusion",
    },
  ],
} as const satisfies Record<TraumaImagingMode, readonly TraumaCheckDefinition[]>;

export const INITIAL_TRAUMA_IMAGING_FORM: TraumaImagingFormInput = {
  mode: "canadian-ct-head",
  ageYears: "",
  gcsAtPresentation: "",
  vomitingEpisodes: "",
  retrogradeAmnesiaMinutes: "",
  ankleInjuryAgeDays: "",
  kneeInjuryAgeDays: "",
  cchrMinorHeadInjuryWithin24Hours: null,
  cchrTraumaIsPrimaryEvent: null,
  cchrWitnessedLocAmnesiaOrDisorientation: null,
  cchrGcsLessThan15At2Hours: null,
  cchrSuspectedOpenOrDepressedSkullFracture: null,
  cchrBasalSkullSigns: null,
  cchrDangerousMechanism: null,
  cchrAnticoagulantOrRelevantAntiplatelet: null,
  cchrKnownCoagulopathy: null,
  cchrPostTraumaticSeizure: null,
  cchrPenetratingSkullInjury: null,
  cchrAcuteFocalNeurologicDeficit: null,
  cchrUnstableVitalSignsOrMajorTrauma: null,
  cchrReturningForReassessment: null,
  cchrPregnant: null,
  cSpineBluntTrauma: null,
  cSpineGcs15: null,
  cSpineStableVitalSigns: null,
  cSpineInjuryWithin48Hours: null,
  cSpineNeckPain: null,
  cSpineVisibleInjuryAboveClavicles: null,
  cSpineDangerousMechanism: null,
  cSpineParesthesiasInExtremities: null,
  cSpineSimpleRearEndMvc: null,
  cSpineSittingInEd: null,
  cSpineAmbulatoryAnyTime: null,
  cSpineDelayedNeckPain: null,
  cSpineMidlineTenderness: null,
  cSpineCanRotate45LeftAndRight: null,
  cSpineAcuteParalysis: null,
  cSpineKnownVertebralDiseaseOrPreviousSurgery: null,
  cSpinePenetratingNeckTrauma: null,
  cSpineReturningForReassessment: null,
  cSpinePregnant: null,
  nexusBluntCervicalTrauma: null,
  nexusPenetratingTrauma: null,
  nexusMidlineTenderness: null,
  nexusFocalNeurologicDeficit: null,
  nexusAlteredAlertness: null,
  nexusIntoxication: null,
  nexusPainfulDistractingInjury: null,
  ottawaAnkleAcuteTrauma: null,
  ottawaAnkleMalleolarZonePain: null,
  ottawaAnkleMidfootZonePain: null,
  ottawaAnkleLateralMalleolusTenderness: null,
  ottawaAnkleMedialMalleolusTenderness: null,
  ottawaAnkleNavicularTenderness: null,
  ottawaAnkleFifthMetatarsalTenderness: null,
  ottawaAnkleUnableFourStepsImmediately: null,
  ottawaAnkleUnableFourStepsInEd: null,
  ottawaAnkleReturningForReassessment: null,
  ottawaAnklePriorImagingForThisInjury: null,
  ottawaAnkleMultipleTrauma: null,
  ottawaAnkleObviousDeformity: null,
  ottawaAnkleAlteredLevelOfConsciousness: null,
  ottawaAnkleUnreliableExamOrUnableToCommunicate: null,
  ottawaAnkleNeurovascularOrPeripheralNerveDeficit: null,
  ottawaAnklePregnant: null,
  ottawaAnkleIsolatedSkinInjury: null,
  ottawaKneeAcuteInjury: null,
  ottawaKneeIsolatedPatellarTenderness: null,
  ottawaKneeFibularHeadTenderness: null,
  ottawaKneeUnableFlex90: null,
  ottawaKneeUnableFourStepsImmediately: null,
  ottawaKneeUnableFourStepsInEd: null,
  ottawaKneeReturningForReassessment: null,
  ottawaKneeReferredWithRadiographs: null,
  ottawaKneeOtherFracture: null,
  ottawaKneeIsolatedSkinInjury: null,
  ottawaKneeMultipleTrauma: null,
  ottawaKneePregnant: null,
  ottawaKneeParaplegia: null,
  ottawaKneeAlteredLevelOfConsciousness: null,
};

export function getUnansweredFindingCount(input: TraumaImagingFormInput): number {
  return TRAUMA_CHECKS[input.mode].filter(({ field }) => input[field] === null).length;
}

export function confirmUnmarkedFindingsAbsent(
  input: TraumaImagingFormInput,
  activeMode: TraumaImagingMode,
): TraumaImagingFormInput {
  const absentEntries = TRAUMA_CHECKS[activeMode]
    .filter(({ field }) => input[field] === null)
    .map(({ field }) => [field, false] as const);

  return { ...input, mode: activeMode, ...Object.fromEntries(absentEntries) };
}

const inputSchemas: Record<TraumaImagingMode, Schema.Decoder<TraumaImagingRulesInput>> = {
  "canadian-ct-head": canadianCtHeadInputSchema,
  "canadian-c-spine": canadianCSpineInputSchema,
  "nexus-c-spine": nexusCSpineInputSchema,
  "ottawa-ankle": ottawaAnkleInputSchema,
  "ottawa-knee": ottawaKneeInputSchema,
};

export const clinicalFindingFields: Record<
  TraumaImagingMode,
  Readonly<Record<string, TraumaBooleanKey>>
> = {
  "canadian-ct-head": {
    minorHeadInjuryWithin24Hours: "cchrMinorHeadInjuryWithin24Hours",
    traumaIsPrimaryEvent: "cchrTraumaIsPrimaryEvent",
    witnessedLocAmnesiaOrDisorientation: "cchrWitnessedLocAmnesiaOrDisorientation",
    gcsLessThan15At2Hours: "cchrGcsLessThan15At2Hours",
    suspectedOpenOrDepressedSkullFracture: "cchrSuspectedOpenOrDepressedSkullFracture",
    basalSkullSigns: "cchrBasalSkullSigns",
    dangerousMechanism: "cchrDangerousMechanism",
    anticoagulantOrRelevantAntiplatelet: "cchrAnticoagulantOrRelevantAntiplatelet",
    knownCoagulopathy: "cchrKnownCoagulopathy",
    postTraumaticSeizure: "cchrPostTraumaticSeizure",
    penetratingSkullInjury: "cchrPenetratingSkullInjury",
    acuteFocalNeurologicDeficit: "cchrAcuteFocalNeurologicDeficit",
    unstableVitalSignsOrMajorTrauma: "cchrUnstableVitalSignsOrMajorTrauma",
    returningForReassessment: "cchrReturningForReassessment",
    pregnant: "cchrPregnant",
  },
  "canadian-c-spine": {
    bluntCervicalTrauma: "cSpineBluntTrauma",
    gcs15: "cSpineGcs15",
    stableVitalSigns: "cSpineStableVitalSigns",
    injuryWithin48Hours: "cSpineInjuryWithin48Hours",
    neckPain: "cSpineNeckPain",
    visibleInjuryAboveClavicles: "cSpineVisibleInjuryAboveClavicles",
    dangerousMechanism: "cSpineDangerousMechanism",
    paresthesiasInExtremities: "cSpineParesthesiasInExtremities",
    simpleRearEndMvc: "cSpineSimpleRearEndMvc",
    sittingInEd: "cSpineSittingInEd",
    ambulatoryAnyTime: "cSpineAmbulatoryAnyTime",
    delayedNeckPain: "cSpineDelayedNeckPain",
    midlineTenderness: "cSpineMidlineTenderness",
    canRotate45LeftAndRight: "cSpineCanRotate45LeftAndRight",
    acuteParalysis: "cSpineAcuteParalysis",
    knownVertebralDiseaseOrPreviousSurgery: "cSpineKnownVertebralDiseaseOrPreviousSurgery",
    penetratingNeckTrauma: "cSpinePenetratingNeckTrauma",
    returningForReassessment: "cSpineReturningForReassessment",
    pregnant: "cSpinePregnant",
  },
  "nexus-c-spine": {
    bluntCervicalTrauma: "nexusBluntCervicalTrauma",
    penetratingTrauma: "nexusPenetratingTrauma",
    midlineTenderness: "nexusMidlineTenderness",
    focalNeurologicDeficit: "nexusFocalNeurologicDeficit",
    alteredAlertness: "nexusAlteredAlertness",
    intoxication: "nexusIntoxication",
    painfulDistractingInjury: "nexusPainfulDistractingInjury",
  },
  "ottawa-ankle": {
    acuteAnkleOrMidfootTrauma: "ottawaAnkleAcuteTrauma",
    malleolarZonePain: "ottawaAnkleMalleolarZonePain",
    midfootZonePain: "ottawaAnkleMidfootZonePain",
    lateralMalleolusTenderness: "ottawaAnkleLateralMalleolusTenderness",
    medialMalleolusTenderness: "ottawaAnkleMedialMalleolusTenderness",
    navicularTenderness: "ottawaAnkleNavicularTenderness",
    fifthMetatarsalTenderness: "ottawaAnkleFifthMetatarsalTenderness",
    unableFourStepsImmediately: "ottawaAnkleUnableFourStepsImmediately",
    unableFourStepsInEd: "ottawaAnkleUnableFourStepsInEd",
    returningForReassessment: "ottawaAnkleReturningForReassessment",
    priorImagingForThisInjury: "ottawaAnklePriorImagingForThisInjury",
    multipleTrauma: "ottawaAnkleMultipleTrauma",
    obviousDeformity: "ottawaAnkleObviousDeformity",
    alteredLevelOfConsciousness: "ottawaAnkleAlteredLevelOfConsciousness",
    unreliableExamOrUnableToCommunicate: "ottawaAnkleUnreliableExamOrUnableToCommunicate",
    neurovascularOrPeripheralNerveDeficit: "ottawaAnkleNeurovascularOrPeripheralNerveDeficit",
    pregnant: "ottawaAnklePregnant",
    isolatedSkinInjury: "ottawaAnkleIsolatedSkinInjury",
  },
  "ottawa-knee": {
    acuteKneeInjury: "ottawaKneeAcuteInjury",
    isolatedPatellarTenderness: "ottawaKneeIsolatedPatellarTenderness",
    fibularHeadTenderness: "ottawaKneeFibularHeadTenderness",
    unableFlex90: "ottawaKneeUnableFlex90",
    unableFourStepsImmediately: "ottawaKneeUnableFourStepsImmediately",
    unableFourStepsInEd: "ottawaKneeUnableFourStepsInEd",
    returningForReassessment: "ottawaKneeReturningForReassessment",
    referredWithRadiographs: "ottawaKneeReferredWithRadiographs",
    otherFracture: "ottawaKneeOtherFracture",
    isolatedSkinInjury: "ottawaKneeIsolatedSkinInjury",
    multipleTrauma: "ottawaKneeMultipleTrauma",
    pregnant: "ottawaKneePregnant",
    paraplegia: "ottawaKneeParaplegia",
    alteredLevelOfConsciousness: "ottawaKneeAlteredLevelOfConsciousness",
  },
};

export function parseTraumaImagingForm(input: TraumaImagingFormInput) {
  const numericFields: SimpleCalculatorField[] =
    input.mode === "nexus-c-spine" ? [] : [{ kind: "integer", name: "ageYears", label: "Idade" }];
  if (input.mode === "canadian-ct-head") {
    numericFields.push(
      { kind: "integer", name: "gcsAtPresentation", label: "GCS na apresentação" },
      { kind: "integer", name: "vomitingEpisodes", label: "Vômitos" },
      { kind: "integer", name: "retrogradeAmnesiaMinutes", label: "Amnésia retrógrada" },
    );
  }
  const injuryField =
    input.mode === "ottawa-ankle"
      ? "ankleInjuryAgeDays"
      : input.mode === "ottawa-knee"
        ? "kneeInjuryAgeDays"
        : undefined;
  if (injuryField)
    numericFields.push({ kind: "number", name: injuryField, label: "Tempo desde a lesão" });
  const findings = clinicalFindingFields[input.mode];
  const fields: SimpleCalculatorField[] = [
    ...numericFields,
    ...TRAUMA_CHECKS[input.mode].map(({ field, label }) => ({
      kind: "checkbox" as const,
      name: field,
      label,
    })),
  ];
  const form = Object.fromEntries(
    Object.entries(input).map(([key, value]) => [key, value === null ? undefined : value]),
  );
  return parseSchemaForm(form, fields, inputSchemas[input.mode], {
    mapInput: (values) => ({
      mode: input.mode,
      ...Object.fromEntries(numericFields.map(({ name }) => [name, values[name]])),
      ...(injuryField ? { injuryAgeDays: values[injuryField] } : {}),
      ...Object.fromEntries(
        Object.entries(findings).map(([clinicalName, field]) => [clinicalName, values[field]]),
      ),
    }),
    fieldPaths: { ...findings, ...(injuryField ? { injuryAgeDays: injuryField } : {}) },
  });
}

export function buildTraumaImagingInput(
  input: TraumaImagingFormInput,
): TraumaImagingRulesInput | null {
  return parseTraumaImagingForm(input).input;
}
