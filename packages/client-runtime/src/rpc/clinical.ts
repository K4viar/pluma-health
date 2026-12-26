import {
  prepareAiPrescriptionReviewSchema,
  documentReviewResultSchema,
} from "@pluma/contracts/clinical/document-review";
import {
  ApproveLabExtractionInput,
  LabExtractionInput,
  LabExtractionProposal,
  OcrExtractionResult,
  OcrUploadInput,
} from "@pluma/contracts/ai/ocr";
import { Schema } from "effect";
import {
  AiServicesStatus,
  CalculatorDiscoveryPreferences,
  type CalculatorDiscoveryChange,
  AiSetupStatus,
  ClinicianAiSettings,
  PublicClinicianAiSettings,
} from "@pluma/contracts/ai/provider-config";
import {
  ScribeDecisionResult,
  ScribeDecisionList,
  type ScribeDecisionInput,
} from "@pluma/contracts/ai/scribe-decision";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import {
  LocalResourceCommand,
  LocalResourcesStatus,
  StrataModelCatalog,
} from "@pluma/contracts/ai/local-resources";
import { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import {
  MedCalcBatchEvaluation,
  MedCalcCalculator,
  MedCalcCatalog,
  MedCalcEvaluation,
  MedCalcHealth,
  MedCalcPriorityCatalog,
} from "@pluma/contracts/medcalc/http";
import type { MedCalcBatchRequest } from "@pluma/contracts/medcalc/http";
import {
  AcceptedEncounterScore,
  ActiveEncounterState,
  ApprovedPrescription,
  ApprovePrescriptionInput,
  ApproveScoreInput,
  ClearActiveEncounterInput,
  CommitYjsInput,
  CorrectLabResultInput,
  CreateLabResultInput,
  EncounterCaptureSession,
  VersionedEncounterLabResult,
  EncounterProposalInput,
  encounterProposalTimeoutSeconds,
  EncounterTranscript,
  PatientLongitudinalContext,
  ResolveAcousticUncertaintyInput,
  ScribeProposalInput,
  ScoreProposalInput,
  SetActiveEncounterInput,
  UpdateTranscriptSpeakerInput,
} from "@pluma/contracts/realtime/encounter-api";
import { AcousticUncertainty, AudioReviewTelemetry } from "@pluma/contracts/realtime/audio-stream";
import { YjsSnapshotCommit } from "@pluma/contracts/realtime/yjs-sync";
import { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { PrescriptionSafetyBlockedError, TransportError } from "@pluma/contracts/errors";
import { ProposalId } from "@pluma/contracts/primitives/ids";
import type { ClientHttpOptions } from "./client";
import { captureOperationAccess } from "../authorization/request-access";
import { fetchPlatform, readJson, requestJson, runHttpRequest } from "./http";
import type { RpcBaseUrl, RpcMethod, RpcRequestInput } from "./protocol";

export { PrescriptionSafetyBlockedError };
export type { MedCalcBatchRequest };

const labs = Schema.Array(VersionedEncounterLabResult);
const transcripts = Schema.Array(EncounterTranscript);
const scores = Schema.Array(ScoreProposalCard);
const prescriptions = Schema.Array(PrescriptionProposal);
const blocked = Schema.is(
  Schema.Struct({
    code: Schema.Literal("PrescriptionSafetyBlockedError"),
    error: Schema.NonEmptyString,
  }),
);

const encounter = (suffix: string) => "api/encounters/:encounterId/" + suffix;

export function createClinicalHttpClient(baseUrl: RpcBaseUrl, options: ClientHttpOptions = {}) {
  const request = async <A, I>(
    path: string,
    schema: Schema.Codec<A, I>,
    method: RpcMethod = "$get",
    input?: RpcRequestInput,
    httpError?: (status: number, body: unknown) => Error | undefined,
  ): Promise<A> => {
    const scope = captureOperationAccess(baseUrl, options.accessEpoch);
    const response = await scope.run(() =>
      requestJson(
        scope.base,
        path.split("/"),
        method,
        input,
        options.fetch,
        httpError,
        options.run,
      ),
    );
    const result = Schema.decodeUnknownResult(schema)(response);
    if (result._tag === "Success") return result.success;
    throw new TransportError({ status: 502, message: "Resposta inválida do servidor." });
  };
  const calculator = "api/medcalc/calculators/:id";
  function propose<A, I>(
    encounterId: string,
    kind: "scribe" | "scores" | "rx",
    schema: Schema.Codec<A, I>,
    json: typeof ScribeProposalInput.Encoded | typeof ScoreProposalInput.Encoded,
    signal?: AbortSignal,
  ) {
    return request(encounter(kind + "/propose"), schema, "$post", {
      param: { encounterId },
      json,
      timeoutMs: encounterProposalTimeoutSeconds * 1000,
      ...(signal && { signal }),
    });
  }
  return {
    getCalculatorDiscovery: () =>
      request("api/settings/ai/calculator-discovery", CalculatorDiscoveryPreferences),
    changeCalculatorDiscovery: (json: typeof CalculatorDiscoveryChange.Encoded) =>
      request("api/settings/ai/calculator-discovery", CalculatorDiscoveryPreferences, "$patch", {
        json,
      }),
    getAiSettings: () => request("api/settings/ai", PublicClinicianAiSettings),
    getAiServicesStatus: () => request("api/settings/ai/services-status", AiServicesStatus),
    inspectAiSetup: () => request("api/settings/ai/setup", AiSetupStatus),
    localResources: () => request("api/settings/local-resources", LocalResourcesStatus),
    strataModelCatalog: () =>
      request("api/settings/local-resources/strata-catalog", StrataModelCatalog),
    controlLocalResource: (command: typeof LocalResourceCommand.Type) =>
      request("api/settings/local-resources", LocalResourcesStatus, "$post", {
        json: Schema.encodeSync(LocalResourceCommand)(command),
      }),
    updateAiSettings: (json: typeof ClinicianAiSettings.Encoded) =>
      request("api/settings/ai", PublicClinicianAiSettings, "$put", { json }),
    extractOcr: (json: typeof OcrUploadInput.Encoded, signal: AbortSignal) =>
      request("api/ocr/extract", OcrExtractionResult, "$post", { json, signal }),
    extractLabs: (
      patientId: string,
      json: typeof LabExtractionInput.Encoded,
      signal: AbortSignal,
    ) =>
      request("api/patients/:patientId/labs/extract-from-file", LabExtractionProposal, "$post", {
        param: { patientId },
        json,
        signal,
      }),
    approveExtractedLabs: (
      patientId: string,
      proposalId: string,
      json: typeof ApproveLabExtractionInput.Encoded,
    ) =>
      request("api/patients/:patientId/labs/proposals/:proposalId/approve", labs, "$post", {
        param: { patientId, proposalId },
        json,
      }),
    discardExtractedLabs: (patientId: string, proposalId: string) =>
      request(
        "api/patients/:patientId/labs/proposals/:proposalId",
        Schema.Struct({ deleted: Schema.Literal(true) }),
        "$delete",
        {
          param: { patientId, proposalId },
        },
      ),
    listPatientLabs: (patientId: string) =>
      request("api/patients/:patientId/labs", labs, "$get", { param: { patientId } }),
    createLabResult: (patientId: string, json: typeof CreateLabResultInput.Encoded) =>
      request("api/patients/:patientId/labs", VersionedEncounterLabResult, "$post", {
        param: { patientId },
        json,
      }),
    correctLabResult: (
      patientId: string,
      labId: string,
      json: typeof CorrectLabResultInput.Encoded,
    ) =>
      request("api/patients/:patientId/labs/:labId", VersionedEncounterLabResult, "$patch", {
        param: { patientId, labId },
        json,
      }),
    getPatientLongitudinalContext: (patientId: string) =>
      request("api/patients/:patientId/longitudinal", PatientLongitudinalContext, "$get", {
        param: { patientId },
      }),
    listEncounterTranscripts: (encounterId: string) =>
      request(encounter("transcripts"), transcripts, "$get", { param: { encounterId } }),
    getAudioReviewTelemetry: (encounterId: string) =>
      request(encounter("audio-review/telemetry"), AudioReviewTelemetry, "$get", {
        param: { encounterId },
      }),
    resolveAcousticUncertainty: (
      encounterId: string,
      uncertaintyId: string,
      json: typeof ResolveAcousticUncertaintyInput.Encoded,
    ) =>
      request(encounter("uncertainties/:uncertaintyId"), AcousticUncertainty, "$patch", {
        param: { encounterId, uncertaintyId },
        json,
      }),
    getAcousticUncertaintyAudio(encounterId: string, uncertaintyId: string, signal?: AbortSignal) {
      const scope = captureOperationAccess(baseUrl, options.accessEpoch);
      const url = new URL(
        `/api/encounters/${encodeURIComponent(encounterId)}/uncertainties/${encodeURIComponent(uncertaintyId)}/audio`,
        scope.base,
      );
      return scope.run(() =>
        runHttpRequest(
          async (requestSignal) => {
            const response = await (options.fetch ?? fetchPlatform)(url, {
              credentials: "include",
              cache: "no-store",
              redirect: "error",
              signal: requestSignal,
              headers: { Accept: "audio/wav" },
            });
            if (!response.ok) await readJson(response);
            if (response.headers.get("content-type")?.split(";")[0] !== "audio/wav") {
              throw new TransportError({ status: 502, message: "Trecho de áudio inválido." });
            }
            return response.arrayBuffer();
          },
          { signal },
          options.run,
        ),
      );
    },
    updateTranscriptSpeaker: (
      encounterId: string,
      turnId: string,
      json: typeof UpdateTranscriptSpeakerInput.Encoded,
    ) =>
      request(encounter("transcripts/:turnId"), EncounterTranscript, "$patch", {
        param: { encounterId, turnId },
        json,
      }),
    proposeScribe: (
      encounterId: string,
      json: typeof ScribeProposalInput.Encoded = {},
      signal?: AbortSignal,
    ) => propose(encounterId, "scribe", ScribeDraftProposal, json, signal),
    decideScribe: (encounterId: string, json: ScribeDecisionInput, signal?: AbortSignal) =>
      request(encounter("scribe/decisions"), ScribeDecisionResult, "$post", {
        param: { encounterId },
        json,
        ...(signal && { signal }),
      }),
    scribeReceipts: (encounterId: string) =>
      request(encounter("scribe/decisions"), ScribeDecisionList, "$get", {
        param: { encounterId },
      }),
    proposeScores: (
      encounterId: string,
      json: typeof ScoreProposalInput.Encoded = {},
      signal?: AbortSignal,
    ) => propose(encounterId, "scores", scores, json, signal),
    recalculateReviewedScore: (encounterId: string, proposalId: string) =>
      request(encounter("scores/review"), ScoreProposalCard, "$post", {
        param: { encounterId },
        json: { proposalId },
      }),
    approveScore: (encounterId: string, json: typeof ApproveScoreInput.Encoded) =>
      request(encounter("scores/approve"), AcceptedEncounterScore, "$post", {
        param: { encounterId },
        json,
      }),
    proposeRx: (
      encounterId: string,
      json: typeof EncounterProposalInput.Encoded = {},
      signal?: AbortSignal,
    ) => propose(encounterId, "rx", prescriptions, json, signal),
    prepareRxReview: (
      encounterId: string,
      json: typeof prepareAiPrescriptionReviewSchema.Encoded,
    ) =>
      request(
        encounter("rx/preview"),
        documentReviewResultSchema,
        "$post",
        {
          param: { encounterId },
          json,
        },
        (status, body) =>
          status === 409 && blocked(body)
            ? new PrescriptionSafetyBlockedError({
                proposalId: ProposalId.make(json.proposalId),
                message: body.error,
              })
            : undefined,
      ),
    approveRx: (encounterId: string, json: typeof ApprovePrescriptionInput.Encoded) =>
      request(
        encounter("rx/approve"),
        ApprovedPrescription,
        "$post",
        { param: { encounterId }, json },
        (status, body) =>
          status === 409 && blocked(body)
            ? new PrescriptionSafetyBlockedError({
                proposalId: ProposalId.make(json.proposalId),
                message: body.error,
              })
            : undefined,
      ),
    commitYjsSnapshot: (encounterId: string, json: typeof CommitYjsInput.Encoded) =>
      request(encounter("yjs/snapshot"), YjsSnapshotCommit, "$post", {
        param: { encounterId },
        json,
      }),
    createCaptureSession: (encounterId: string, json: typeof EncounterProposalInput.Encoded = {}) =>
      request(encounter("capture-session"), EncounterCaptureSession, "$post", {
        param: { encounterId },
        json,
      }),
    getActiveEncounter: () => request("api/encounters/active", ActiveEncounterState),
    setActiveEncounter: (json: typeof SetActiveEncounterInput.Encoded) =>
      request("api/encounters/active", ActiveEncounterState, "$put", { json }),
    clearActiveEncounter: (json: typeof ClearActiveEncounterInput.Encoded) =>
      request("api/encounters/active", ActiveEncounterState, "$delete", { json }),
    getMedCalcHealth: () => request("api/medcalc/health", MedCalcHealth),
    listMedCalcCalculators: () => request("api/medcalc/calculators", MedCalcCatalog),
    getMedCalcCalculator: (id: string) =>
      request(calculator, MedCalcCalculator, "$get", { param: { id } }),
    listPriorityMedCalcCalculators: () => request("api/medcalc/priority", MedCalcPriorityCatalog),
    evaluateMedCalc: (id: string, json: Readonly<Record<string, unknown>>) =>
      request(calculator + "/evaluate", MedCalcEvaluation, "$post", { param: { id }, json }),
    evaluateMedCalcBatch: (requests: readonly MedCalcBatchRequest[]) =>
      request("api/medcalc/evaluate/batch", MedCalcBatchEvaluation, "$post", {
        json: { items: requests },
      }),
  };
}

export type ClinicalHttpClient = ReturnType<typeof createClinicalHttpClient>;
