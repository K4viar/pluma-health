import {
  AcceptedEncounterScore as AcceptedScoreFactSchema,
  EncounterLabResult as LabResultSchema,
  EncounterTranscript as TranscriptFinalSchema,
} from "@pluma/contracts/realtime/encounter-api";

export { TriStateField as TriStateFieldSchema } from "@pluma/contracts/medcalc/extraction";
export { EvidenceRef as EvidenceRefSchema } from "@pluma/contracts/primitives/provenance";
export { AcceptedScoreFactSchema, LabResultSchema, TranscriptFinalSchema };

export type AcceptedScoreFact = (typeof AcceptedScoreFactSchema)["Encoded"];
export type LabResult = (typeof LabResultSchema)["Encoded"];
export type TranscriptFinal = (typeof TranscriptFinalSchema)["Encoded"];
