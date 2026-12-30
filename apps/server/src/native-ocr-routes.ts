import {
  ApproveLabExtractionInput,
  LabExtractionInput,
  LabExtractionProposal,
  OcrExtractionResult,
  OcrUploadInput,
  canonicalBase64DecodedBytes,
  ocrMaxBytes,
} from "@pluma/contracts/ai/ocr";
import { VersionedEncounterLabResult } from "@pluma/contracts/realtime/encounter-api";
import { UuidString } from "@pluma/contracts/schema";
import {
  approveLabs,
  discardLabReview,
  labReviewScope,
  labRefinement,
  proposeLabs,
} from "@pluma/server-runtime/lab-review";
import type { NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { NativeOcr } from "@pluma/server-runtime/ocr";
import { AppError } from "@pluma/shared/errors";
import { Cause, Effect, Exit, Schema } from "effect";
import type { Context, Hono } from "hono";
import type { NativeClinicalRunner } from "./native-clinical-routes";
import { decodeNativeRequest, type NativeRouteAccess } from "./native-route-access";

export function isOcrExtractionPath(path: string) {
  return (
    path === "/api/ocr/extract" || /^\/api\/patients\/[^/]+\/labs\/extract-from-file$/u.test(path)
  );
}

export function registerNativeOcrRoutes(
  app: Hono,
  runtime: NativeRuntime,
  access: NativeRouteAccess,
  run: NativeClinicalRunner,
) {
  const extract = async (
    c: Context,
    input: typeof OcrUploadInput.Type,
    deviceReport: typeof OcrExtractionResult.Type | undefined,
    beforeSend: () => Promise<void>,
  ) => {
    const decodedBytes = canonicalBase64DecodedBytes(input.contentBase64);
    if (!decodedBytes || decodedBytes > ocrMaxBytes)
      throw new AppError("Arquivo inválido ou maior que 10 MB.");
    const bytes = Buffer.from(input.contentBase64, "base64");
    try {
      if (bytes.length !== decodedBytes) throw new AppError("Arquivo inválido ou maior que 10 MB.");
      if (deviceReport) {
        const validMagic =
          input.mediaType === "application/pdf"
            ? bytes.subarray(0, 5).toString() === "%PDF-"
            : input.mediaType === "image/png"
              ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
              : input.mediaType === "image/jpeg"
                ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
                : bytes.subarray(0, 4).toString() === "RIFF" &&
                  bytes.subarray(8, 12).toString() === "WEBP";
        if (!validMagic || Buffer.byteLength(JSON.stringify(deviceReport)) > 2 * 1024 * 1024)
          throw new AppError("Formato do laudo ou do texto reconhecido inválido.");
        if (deviceReport.pages.every(({ text }) => !text.trim()))
          throw new AppError("Nenhum texto foi reconhecido.");
        if (
          deviceReport.pages.some((page, index) => page.page !== index + 1) ||
          (input.mediaType !== "application/pdf" && deviceReport.pages.length !== 1)
        )
          throw new AppError("Páginas de OCR inválidas.");
        return deviceReport;
      }
      const result = await runtime.runPromiseExit(
        Effect.flatMap(NativeOcr, (ocr) =>
          ocr.extract(bytes, input.mediaType, undefined, beforeSend),
        ),
        { signal: c.req.raw.signal },
      );
      if (Exit.isFailure(result)) throw Cause.squash(result.cause);
      return result.value;
    } finally {
      bytes.fill(0);
    }
  };

  app.post("/api/ocr/extract", async (c) => {
    const author = await access.requireAuthenticatedSession(c);
    await access.actor(c, "clinical:write");
    const input = decodeNativeRequest(OcrUploadInput, await c.req.json());
    const verify = async () => {
      const current = await access.requireAuthenticatedSession(c);
      if (author.sessionId !== current.sessionId)
        throw new AppError("Autenticação necessária.", 401);
      await access.actor(c, "clinical:write");
    };
    const report = await extract(c, input, undefined, verify);
    await verify();
    return c.json(Schema.encodeSync(OcrExtractionResult)(report));
  });

  const base = "/api/patients/:patientId/labs";
  app.post(base + "/extract-from-file", async (c) => {
    await access.actor(c, "clinical:write");
    const patientId = decodeNativeRequest(UuidString, c.req.param("patientId"));
    const input = decodeNativeRequest(LabExtractionInput, await c.req.json());
    const headers = c.req.raw.headers;
    const consultationId = input.consultationId ?? null;
    if (consultationId && input.deviceOcrReport && input.expectedAiChoiceAt === undefined)
      throw new AppError(
        "Confirme a escolha de IA antes de ler o documento neste dispositivo.",
        409,
      );
    const before = await run(c, "clinical:write", (repo) =>
      labReviewScope(repo.context, headers, patientId, consultationId, input.expectedAiChoiceAt),
    );
    const verify = () =>
      run(c, "clinical:write", (repo) => {
        const current = labReviewScope(repo.context, headers, patientId, consultationId);
        repo.context.expected(current.sessionId, before.sessionId);
        repo.context.expected(current.revision, before.revision);
      });
    const report = await extract(c, input, input.deviceOcrReport, verify);
    if (c.req.raw.signal.aborted) throw new AppError("Leitura cancelada.");
    const program = input.refineLabels
      ? await run(c, "clinical:write", (repo) => {
          const current = labReviewScope(repo.context, headers, patientId, consultationId);
          repo.context.expected(current.sessionId, before.sessionId);
          repo.context.expected(current.revision, before.revision);
          return labRefinement(repo, patientId, report, consultationId, before);
        })
      : undefined;
    const refined = program
      ? await runtime.runPromiseExit(program, { signal: c.req.raw.signal })
      : undefined;
    if (refined && Exit.isFailure(refined)) throw Cause.squash(refined.cause);
    const proposal = await run(c, "clinical:write", (repo) =>
      proposeLabs(
        repo.context,
        headers,
        patientId,
        consultationId,
        report,
        before,
        input,
        refined?.value,
        input.deviceOcrReport ? "device" : undefined,
      ),
    );
    return c.json(Schema.encodeSync(LabExtractionProposal)(proposal));
  });

  const proposal = base + "/proposals/:proposalId";
  app.post(proposal + "/approve", async (c) => {
    await access.actor(c, "clinical:write");
    const patientId = decodeNativeRequest(UuidString, c.req.param("patientId"));
    const proposalId = decodeNativeRequest(UuidString, c.req.param("proposalId"));
    const input = decodeNativeRequest(ApproveLabExtractionInput, await c.req.json());
    const { labs, release } = await run(c, "clinical:write", (repo) =>
      approveLabs(repo, c.req.raw.headers, patientId, proposalId, input),
    );
    release();
    return c.json(Schema.encodeSync(Schema.Array(VersionedEncounterLabResult))(labs), 201);
  });
  app.delete(proposal, async (c) => {
    const patientId = decodeNativeRequest(UuidString, c.req.param("patientId"));
    const proposalId = decodeNativeRequest(UuidString, c.req.param("proposalId"));
    await run(c, "clinical:write", (repo) =>
      discardLabReview(repo.context, c.req.raw.headers, patientId, proposalId),
    );
    return c.json({ deleted: true });
  });
}
