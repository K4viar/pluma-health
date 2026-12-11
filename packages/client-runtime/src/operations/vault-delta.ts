import { TransportError } from "@pluma/contracts/errors";
import { NativeOkSchema } from "@pluma/contracts/native-auth";
import { UuidString } from "@pluma/contracts/schema";
import {
  DeltaConflictReviewSchema,
  DeltaJobSummarySchema,
  DeltaResolveResultSchema,
  DeltaVaultStatusSchema,
  type DeltaApplyInputSchema,
  type DeltaExportInputSchema,
  type DeltaPreflightInputSchema,
  type DeltaResolveInputSchema,
} from "@pluma/contracts/vault-delta";
import { Cause, Schema } from "effect";
import { captureOperationAccess } from "../authorization/request-access";
import type { ClientHttpOptions } from "../rpc/client";
import { fetchPlatform, readJson, requestJson, runHttpRequest } from "../rpc/http";
import type { RpcBaseUrl, RpcMethod } from "../rpc/protocol";

const accepted = Schema.Struct({ jobId: UuidString });
const jobOutput = Schema.Struct({ job: DeltaJobSummarySchema });
const uploadOutput = Schema.Struct({
  uploadId: UuidString,
  sizeBytes: Schema.Number,
  sha256: Schema.String,
});

function parseAttachmentName(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = /filename="([^"]+)"/iu.exec(header);
  return match?.[1] ?? fallback;
}

export function createVaultDeltaOperations(baseUrl: RpcBaseUrl, options: ClientHttpOptions = {}) {
  const fetcher = options.fetch ?? fetchPlatform;
  const capture = () =>
    captureOperationAccess(
      baseUrl,
      options.accessEpoch,
      () => new TransportError({ status: 409, message: "O contexto de acesso mudou." }),
    );

  function request<A>(
    segments: string[],
    schema: Schema.Decoder<A>,
    json?: unknown,
    method: RpcMethod = "$get",
  ) {
    const scope = capture();
    return scope.run(async () => {
      const body = await requestJson(
        scope.base,
        ["api", ...segments],
        method,
        json === undefined ? {} : { json },
        fetcher,
        undefined,
        options.run,
      );
      try {
        return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(body);
      } catch {
        throw new TransportError({ status: 502, message: "Resposta inválida do servidor." });
      }
    });
  }

  return {
    status: () => request(["vault", "deltas", "status"], DeltaVaultStatusSchema),
    preflight: (input: typeof DeltaPreflightInputSchema.Encoded) =>
      request(["vault", "deltas", "preflight"], accepted, input, "$post"),
    apply: (input: typeof DeltaApplyInputSchema.Encoded) =>
      request(["vault", "deltas", "apply"], accepted, input, "$post"),
    job: (id: string) => request(["vault", "deltas", "jobs", encodeURIComponent(id)], jobOutput),
    reviewConflict: (streamId: string) =>
      request(
        ["vault", "deltas", "conflicts", encodeURIComponent(streamId)],
        DeltaConflictReviewSchema,
      ),
    resolveConflict: (streamId: string, input: typeof DeltaResolveInputSchema.Encoded) =>
      request(
        ["vault", "deltas", "conflicts", encodeURIComponent(streamId), "resolve"],
        DeltaResolveResultSchema,
        input,
        "$post",
      ),
    discard: () => request(["vault", "deltas", "transient"], NativeOkSchema, undefined, "$delete"),
    exportFile(input: typeof DeltaExportInputSchema.Encoded = {}) {
      const scope = capture();
      return scope.run(() =>
        runHttpRequest(
          async (signal) => {
            let response: Response;
            try {
              response = await fetcher(scope.base + "/api/vault/deltas/export", {
                method: "POST",
                credentials: "include",
                redirect: "error",
                cache: "no-store",
                signal,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
              });
            } catch {
              throw new TransportError({
                status: 0,
                message: "Não foi possível exportar o delta do cofre.",
              });
            }
            if (!response.ok) {
              await readJson(response);
              throw new TransportError({
                status: response.status,
                message: "Não foi possível exportar o delta do cofre.",
              });
            }
            const blob = await response.blob();
            const sha256 = response.headers.get("X-Content-SHA256") ?? "";
            const fileName = parseAttachmentName(
              response.headers.get("Content-Disposition"),
              `${sha256 || "vault"}.plumadelta`,
            );
            return { blob, fileName, sha256 };
          },
          { timeoutMs: 120_000 },
          options.run,
        ).catch((error) => {
          if (Cause.isTimeoutError(error))
            throw new TransportError({
              status: 0,
              message: "Não foi possível exportar o delta do cofre.",
            });
          throw error;
        }),
      );
    },
    upload(payload: Blob) {
      const scope = capture();
      return scope.run(() =>
        runHttpRequest(
          async (signal) => {
            let response: Response;
            try {
              response = await fetcher(scope.base + "/api/vault/deltas/uploads", {
                method: "POST",
                credentials: "include",
                redirect: "error",
                cache: "no-store",
                signal,
                headers: { "Content-Type": "application/octet-stream" },
                body: payload,
              });
            } catch {
              throw new TransportError({
                status: 0,
                message: "Não foi possível enviar o arquivo .plumadelta.",
              });
            }
            return Schema.decodeUnknownSync(uploadOutput)(await readJson(response));
          },
          { timeoutMs: 120_000 },
          options.run,
        ).catch((error) => {
          if (Cause.isTimeoutError(error))
            throw new TransportError({
              status: 0,
              message: "Não foi possível enviar o arquivo .plumadelta.",
            });
          throw error;
        }),
      );
    },
  };
}
