import {
  examOrderCommandSchema,
  examOrderEnableSchema,
} from "@pluma/contracts/clinical/exam-order-tracking";
import {
  prepareDocumentReviewSchema,
  documentReviewResultSchema,
  confirmDocumentReviewSchema,
  confirmDocumentReviewResultSchema,
  prepareAiPrescriptionReviewSchema,
} from "@pluma/contracts/clinical/document-review";
import { UuidString } from "@pluma/contracts/schema";
import type { Context, Hono } from "hono";
import { getBunServer } from "@hono/bun";
import { Cause, Effect, Exit, Schema } from "effect";
import {
  AiServicesStatus,
  CalculatorDiscoveryPreferences,
  CalculatorDiscoveryChange,
  AiSetupStatus,
  ClinicianAiSettings,
  PublicClinicianAiSettings,
} from "@pluma/contracts/ai/provider-config";
import {
  ScribeDecisionInput,
  ScribeDecisionResult,
  ScribeDecisionList,
} from "@pluma/contracts/ai/scribe-decision";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { Permission } from "@pluma/contracts/permissions";
import { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import {
  prescriptionPreviewOutputSchema,
  updatePrescriptionInputSchema,
} from "@pluma/contracts/prescription";
import { withPrescriptionAmendment } from "@pluma/server-runtime/prescription-amendment";
import {
  ClinicalRequestSession,
  NativeClinicalService,
} from "@pluma/server-runtime/native-clinical";
import {
  encounterAudioReviewTelemetry,
  encounterUncertaintyWave,
  resolveAudioUncertainty,
} from "@pluma/server-runtime/encounter-audio-review";
import { AcousticUncertainty, AudioReviewTelemetry } from "@pluma/contracts/realtime/audio-stream";
import { YjsSnapshotCommit } from "@pluma/contracts/realtime/yjs-sync";
import {
  ActiveEncounterState,
  ApproveScoreInput,
  ClearActiveEncounterInput,
  RecalculateReviewedScoreInput,
  CommitYjsInput,
  EncounterCaptureSession,
  EncounterProposalInput,
  PatientLongitudinalContext,
  ScribeProposalInput,
  ScoreProposalInput,
  SetActiveEncounterInput,
  UpdateTranscriptSpeakerInput,
  ResolveAcousticUncertaintyInput,
} from "@pluma/contracts/realtime/encounter-api";
import { AcceptedScoreFactSchema, TranscriptFinalSchema } from "@pluma/clinical-facts/record";
import { makeDeviceDelegationBroker } from "./device-delegation";
import { DeviceDelegatedOutput } from "@pluma/contracts/ai/device-execution";
import { AiSettingsService, DeviceModelOverrides } from "@pluma/server-runtime/ai-settings";
import { EncounterAiService } from "@pluma/server-runtime/encounter-ai";
import { EncounterCollaboration } from "@pluma/server-runtime/encounter-collaboration";
import { EncounterFocusService } from "@pluma/server-runtime/encounter-focus";
import type { readVaultSession } from "@pluma/server-runtime/native-auth";
import type { NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { AppError } from "@pluma/shared/errors";

export type VaultSession = NonNullable<Awaited<ReturnType<typeof readVaultSession>>>;
const id = (c: Context, param = "encounterId") =>
  Schema.decodeUnknownSync(UuidString)(c.req.param(param));
const body = async <A>(c: Context, schema: Schema.Decoder<A>) =>
  Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(await c.req.json());

const delegationId = (c: Context) => id(c, "delegationId");

export function registerNativeEncounterRoutes(
  app: Hono,
  input: {
    runtime: NativeRuntime;
    actor: (c: Context, permission: Permission) => Promise<NativeActor>;
    session: (headers: Headers) => Promise<VaultSession | null>;
  },
) {
  const delegation = makeDeviceDelegationBroker();
  const owner = async (c: Context, actor: NativeActor) => {
    const session = await input.session(c.req.raw.headers);
    if (!session || session.user.id !== actor.id)
      throw new AppError("Autenticação necessária.", 401);
    const encounterId = id(c);
    const result = await input.runtime.runPromiseExit(
      Effect.flatMap(EncounterCollaboration, (service) =>
        service.check(actor, encounterId, true, true),
      ).pipe(Effect.provideService(ClinicalRequestSession, session.sessionId)),
    );
    if (Exit.isFailure(result)) throw Cause.squash(result.cause);
    return {
      sessionId: session.sessionId,
      actorId: actor.id,
      encounterId,
      choiceAt: result.value.aiChoiceAt ?? null,
    };
  };
  app.get("/api/encounters/:encounterId/device-delegation/:delegationId", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    c.header("Cache-Control", "no-store");
    const grant = await owner(c, actor);
    const task = await delegation.poll(delegationId(c), grant, c.req.raw.signal);
    if (task) {
      const current = await owner(c, actor);
      if (current.sessionId !== grant.sessionId || current.choiceAt !== grant.choiceAt)
        throw new AppError("Sessão de dispositivo encerrada.", 409);
    }
    return c.json(task);
  });
  app.post("/api/encounters/:encounterId/device-delegation/:delegationId", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const reply = await body(
      c,
      Schema.Struct({ taskId: UuidString, result: Schema.NullOr(DeviceDelegatedOutput) }),
    );
    delegation.reply(delegationId(c), await owner(c, actor), reply.taskId, reply.result);
    return c.json({ ok: true });
  });
  type EncounterWork<A, E> = Effect.Effect<
    A,
    E,
    | AiSettingsService
    | EncounterAiService
    | EncounterCollaboration
    | EncounterFocusService
    | NativeClinicalService
  >;
  const execute = async <A, E>(c: Context, work: EncounterWork<A, E>) => {
    const session = await input.session(c.req.raw.headers);
    if (!session) throw new AppError("Autenticação necessária.", 401);
    const requested = c.req.query("deviceRequest");
    const isProposal =
      c.req.method === "POST" &&
      /^\/api\/encounters\/[^/]+\/(?:scores|rx)\/propose$/u.test(c.req.path);
    const job =
      requested && isProposal
        ? delegation.open(
            Schema.decodeUnknownSync(UuidString)(requested),
            await owner(c, await input.actor(c, "clinical:write")),
            c.req.raw.signal,
          )
        : undefined;
    if (job) c.header("X-Pluma-Device-Delegation", "attached");
    try {
      const result = await input.runtime.runPromiseExit(
        Effect.provideService(
          job ? Effect.provideService(work, DeviceModelOverrides, job.overrides) : work,
          ClinicalRequestSession,
          session.sessionId,
        ),
        { signal: c.req.raw.signal },
      );
      if (Exit.isFailure(result)) throw Cause.squash(result.cause);
      return result.value;
    } finally {
      job?.finish();
    }
  };
  const run = async <A, I, E>(
    c: Context,
    schema: Schema.Codec<A, I>,
    work: EncounterWork<A, E>,
    status: 200 | 201 = 200,
  ) => {
    const result = await execute(c, work);
    return new Response(JSON.stringify(Schema.encodeSync(schema)(result)), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        ...(c.req.query("deviceRequest") &&
          /^\/api\/encounters\/[^/]+\/(?:scores|rx)\/propose$/u.test(c.req.path) && {
            "X-Pluma-Device-Delegation": "attached",
          }),
      },
    });
  };
  const proposalInput = async <A>(c: Context, schema: Schema.Decoder<A>) => {
    const actor = await input.actor(c, "clinical:write");
    const encounterId = id(c);
    const options = await body(c, schema);
    if (c.env) getBunServer<Bun.Server<unknown>>(c)?.timeout?.(c.req.raw, 0);
    return { actor, encounterId, options };
  };
  app.get("/api/settings/ai", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    return run(
      c,
      PublicClinicianAiSettings,
      Effect.flatMap(AiSettingsService, (service) => service.get(actor)),
    );
  });
  app.get("/api/settings/ai/calculator-discovery", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    c.header("Cache-Control", "no-store");
    return run(
      c,
      CalculatorDiscoveryPreferences,
      Effect.flatMap(AiSettingsService, (service) => service.getCalculatorDiscovery(actor)),
    );
  });
  app.patch("/api/settings/ai/calculator-discovery", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const change = await body(c, CalculatorDiscoveryChange);
    return run(
      c,
      CalculatorDiscoveryPreferences,
      Effect.flatMap(AiSettingsService, (service) =>
        service.changeCalculatorDiscovery(actor, change),
      ),
    );
  });
  app.get("/api/settings/ai/setup", async (c) => {
    await input.actor(c, "clinical:write");
    c.header("Cache-Control", "no-store");
    return run(
      c,
      AiSetupStatus,
      Effect.flatMap(AiSettingsService, (service) => service.setup()),
    );
  });
  app.get("/api/settings/ai/services-status", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    c.header("Cache-Control", "no-store");
    return run(
      c,
      AiServicesStatus,
      Effect.flatMap(AiSettingsService, (service) => service.servicesStatus(actor)),
    );
  });
  app.put("/api/settings/ai", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const settings = await body(c, ClinicianAiSettings);
    return run(
      c,
      PublicClinicianAiSettings,
      Effect.flatMap(AiSettingsService, (service) => service.put(actor, settings)),
    );
  });
  app.get("/api/patients/:patientId/longitudinal", async (c) => {
    const actor = await input.actor(c, "records:read");
    return run(
      c,
      PatientLongitudinalContext,
      Effect.flatMap(EncounterAiService, (service) =>
        service.longitudinal(actor, id(c, "patientId")),
      ),
    );
  });
  app.get("/api/encounters/:encounterId/transcripts", async (c) => {
    const actor = await input.actor(c, "records:read");
    return run(
      c,
      Schema.Array(TranscriptFinalSchema),
      Effect.flatMap(EncounterAiService, (service) => service.transcripts(actor, id(c))),
    );
  });
  app.patch("/api/encounters/:encounterId/transcripts/:turnId", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const { speaker } = await body(c, UpdateTranscriptSpeakerInput);
    return run(
      c,
      TranscriptFinalSchema,
      Effect.flatMap(EncounterAiService, (service) =>
        service.updateTranscriptSpeaker(actor, id(c), id(c, "turnId"), speaker),
      ),
    );
  });
  app.get("/api/encounters/:encounterId/uncertainties/:uncertaintyId/audio", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const encounterId = id(c);
    const uncertaintyId = Schema.decodeUnknownSync(AcousticUncertainty.fields.id)(
      c.req.param("uncertaintyId"),
    );
    const wave = await execute(
      c,
      Effect.flatMap(NativeClinicalService, (service) =>
        service.perform(
          actor,
          (repo) => encounterUncertaintyWave(repo, encounterId, uncertaintyId),
          {
            operation: "/api/encounters/:encounterId/uncertainties/:uncertaintyId/audio",
            subjectId: encounterId,
          },
        ),
      ),
    );
    return new Response(wave, {
      headers: { "content-type": "audio/wav", "cache-control": "no-store" },
    });
  });
  app.patch("/api/encounters/:encounterId/uncertainties/:uncertaintyId", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const encounterId = id(c);
    const uncertaintyId = Schema.decodeUnknownSync(AcousticUncertainty.fields.id)(
      c.req.param("uncertaintyId"),
    );
    const command = await body(c, ResolveAcousticUncertaintyInput);
    return run(
      c,
      AcousticUncertainty,
      Effect.flatMap(NativeClinicalService, (service) =>
        service.perform(actor, (repo) =>
          resolveAudioUncertainty(repo, encounterId, uncertaintyId, command),
        ),
      ),
    );
  });
  app.get("/api/encounters/:encounterId/audio-review/telemetry", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const encounterId = id(c);
    return run(
      c,
      AudioReviewTelemetry,
      Effect.flatMap(NativeClinicalService, (service) =>
        service.perform(actor, (repo) => encounterAudioReviewTelemetry(repo, encounterId)),
      ),
    );
  });
  app.post("/api/encounters/:encounterId/scribe/propose", async (c) => {
    const { actor, encounterId, options } = await proposalInput(c, ScribeProposalInput);
    return run(
      c,
      ScribeDraftProposal,
      Effect.flatMap(EncounterAiService, (service) =>
        service.proposeScribe(actor, encounterId, options),
      ),
    );
  });
  app.post("/api/encounters/:encounterId/scribe/decisions", async (c) => {
    const actor = await input.actor(c, "clinical:write"),
      command = await body(c, ScribeDecisionInput);
    return run(
      c,
      ScribeDecisionResult,
      Effect.flatMap(EncounterAiService, (s) => s.decideScribe(actor, id(c), command)),
    );
  });
  app.get("/api/encounters/:encounterId/scribe/decisions", async (c) => {
    const actor = await input.actor(c, "records:read");
    return run(
      c,
      ScribeDecisionList,
      Effect.flatMap(EncounterAiService, (s) => s.scribeReceipts(actor, id(c))),
    );
  });
  app.post("/api/encounters/:encounterId/scores/propose", async (c) => {
    const { actor, encounterId, options } = await proposalInput(c, ScoreProposalInput);
    return run(
      c,
      Schema.Array(ScoreProposalCard),
      Effect.flatMap(EncounterAiService, (service) =>
        service.proposeScores(actor, encounterId, options.calculatorId),
      ),
    );
  });
  app.post("/api/encounters/:encounterId/scores/review", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const { proposalId } = await body(c, RecalculateReviewedScoreInput);
    return run(
      c,
      ScoreProposalCard,
      Effect.flatMap(EncounterAiService, (service) =>
        service.recalculateReviewedScore(actor, id(c), proposalId),
      ),
    );
  });
  app.post("/api/encounters/:encounterId/scores/approve", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const command = await body(c, ApproveScoreInput);
    return run(
      c,
      AcceptedScoreFactSchema,
      Effect.flatMap(EncounterAiService, (service) =>
        service.approveScoreProposal(actor, id(c), command),
      ),
      201,
    );
  });
  app.post("/api/encounters/:encounterId/rx/propose", async (c) => {
    const { actor, encounterId } = await proposalInput(c, EncounterProposalInput);
    return run(
      c,
      Schema.Array(PrescriptionProposal),
      Effect.flatMap(EncounterAiService, (service) => service.proposeRx(actor, encounterId)),
    );
  });
  app.post("/api/patients/:patientId/exam-tracking/orders/:orderId", async (c) => {
    const actor = await input.actor(c, "clinical:write"),
      command = await body(c, examOrderEnableSchema);
    return c.json(
      await execute(
        c,
        Effect.flatMap(NativeClinicalService, (service) =>
          service.perform(actor, (r) =>
            r.examTracking.enable(id(c, "patientId"), id(c, "orderId"), command),
          ),
        ),
      ),
    );
  });
  app.post("/api/patients/:patientId/exam-tracking/items/:itemId", async (c) => {
    const actor = await input.actor(c, "clinical:write"),
      command = await body(c, examOrderCommandSchema);
    return c.json(
      await execute(
        c,
        Effect.flatMap(NativeClinicalService, (service) =>
          service.perform(actor, (r) =>
            r.examTracking.command(id(c, "patientId"), id(c, "itemId"), command),
          ),
        ),
      ),
    );
  });
  app.post("/api/document-reviews/prepare", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const command = await body(c, prepareDocumentReviewSchema);
    c.header("Cache-Control", "no-store");
    const target = command.target,
      content = command.content;
    const work =
      content.kind === "prescription" && target.operation === "amend"
        ? withPrescriptionAmendment(
            actor,
            target.id,
            {
              expectedUpdatedAt: target.expectedUpdatedAt,
              medications: content.medications,
              notes: content.notes,
            },
            (_documents, _current, source, repo) =>
              repo.documentReviews.prepare(command, source ?? {}),
          )
        : Effect.flatMap(NativeClinicalService, (service) =>
            service.perform(actor, (repo) => repo.documentReviews.prepare(command)),
          );
    return run(c, documentReviewResultSchema, work);
  });
  app.post("/api/document-reviews/confirm", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const command = await body(c, confirmDocumentReviewSchema);
    c.header("Cache-Control", "no-store");
    return run(
      c,
      confirmDocumentReviewResultSchema,
      Effect.flatMap(NativeClinicalService, (service) =>
        service.perform(actor, (repo) => repo.documentReviews.confirm(command)),
      ),
      201,
    );
  });
  app.post("/api/encounters/:encounterId/rx/preview", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const command = await body(c, prepareAiPrescriptionReviewSchema);
    c.header("Cache-Control", "no-store");
    return run(
      c,
      documentReviewResultSchema,
      Effect.flatMap(EncounterAiService, (service) =>
        service.preparePrescriptionProposal(actor, id(c), command),
      ),
    );
  });
  app.post("/api/prescriptions/:id/preview", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const command = await body(c, updatePrescriptionInputSchema);
    return run(
      c,
      prescriptionPreviewOutputSchema,
      withPrescriptionAmendment(actor, id(c, "id"), command, (documents, current, source) =>
        documents.amendmentReview(current, command, source?.protocol.alerts ?? []),
      ),
    );
  });
  app.patch("/api/prescriptions/:id", async (c) => {
    await input.actor(c, "clinical:write");
    throw new AppError("Revise e confirme o documento antes de registrar.", 409);
  });
  app.post("/api/encounters/:encounterId/rx/approve", async (c) => {
    await input.actor(c, "clinical:write");
    throw new AppError("Revise e confirme o documento antes de registrar.", 409);
  });
  app.post("/api/encounters/:encounterId/yjs/snapshot", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const { expectedUpdatedAt, scribeReceiptIds } = await body(c, CommitYjsInput);
    return run(
      c,
      YjsSnapshotCommit,
      Effect.flatMap(EncounterCollaboration, (service) =>
        service.commitYjsSnapshot(actor, id(c), expectedUpdatedAt, scribeReceiptIds),
      ),
      201,
    );
  });
  app.get("/api/encounters/active", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    return run(
      c,
      ActiveEncounterState,
      Effect.flatMap(EncounterFocusService, (service) => service.getActive(actor)),
    );
  });
  app.put("/api/encounters/active", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const command = await body(c, SetActiveEncounterInput);
    return run(
      c,
      ActiveEncounterState,
      Effect.flatMap(EncounterFocusService, (service) => service.setFocus(actor, command)),
    );
  });
  app.delete("/api/encounters/active", async (c) => {
    const actor = await input.actor(c, "clinical:write");
    const command = await body(c, ClearActiveEncounterInput);
    return run(
      c,
      ActiveEncounterState,
      Effect.flatMap(EncounterFocusService, (service) => service.clearFocus(actor, command)),
    );
  });
  app.post("/api/encounters/:encounterId/capture-session", async (c) => {
    const session = await input.session(c.req.raw.headers);
    if (!session) throw new AppError("Autenticação necessária.", 401);
    await body(c, EncounterProposalInput);
    return run(
      c,
      EncounterCaptureSession,
      Effect.flatMap(EncounterCollaboration, (service) =>
        service.captureSession(session.user, session.sessionId, session.expiresAt, id(c)),
      ),
      201,
    );
  });
}
