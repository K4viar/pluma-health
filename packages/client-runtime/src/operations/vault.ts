import { TransportError } from "@pluma/contracts/errors";
import { NativeOkSchema } from "@pluma/contracts/native-auth";
import { UuidString } from "@pluma/contracts/schema";
import {
  BackupVerificationSummarySchema,
  NativeBackupPolicySchema,
  NativeJobSummarySchema,
} from "@pluma/contracts/vault-jobs";
import type {
  NativeBackupPolicyInputSchema,
  NativeRestoreApplyInputSchema,
  NativeRestorePreflightInputSchema,
} from "@pluma/contracts/vault-jobs";
import { Cause, Schema } from "effect";
import type { ClientHttpOptions } from "../rpc/client";
import { fetchPlatform, readJson, requestJson, runHttpRequest } from "../rpc/http";
import type { RpcBaseUrl, RpcMethod } from "../rpc/protocol";
import { captureOperationAccess, resolveBaseUrl } from "../authorization/request-access";

const accepted = Schema.Struct({ jobId: UuidString });
const policyOutput = Schema.Struct({
  policy: NativeBackupPolicySchema,
  canUseLocalPaths: Schema.Boolean,
  managed: Schema.optional(Schema.Boolean),
  pendingReplicas: Schema.optional(Schema.Number),
  verificationSummary: Schema.optional(BackupVerificationSummarySchema),
});
const jobsOutput = Schema.Struct({ jobs: Schema.Array(NativeJobSummarySchema) });
const jobOutput = Schema.Struct({ job: NativeJobSummarySchema });
const uploadOutput = Schema.Struct({
  uploadId: UuidString,
  sizeBytes: Schema.Number,
  sha256: Schema.String,
});

export function createVaultBackupOperations(baseUrl: RpcBaseUrl, options: ClientHttpOptions = {}) {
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
    jobs: () => request(["jobs"], jobsOutput),
    job: (id: string) => request(["jobs", encodeURIComponent(id)], jobOutput),
    create: (requestId: string, kind?: "clinical" | "recovery") =>
      request(["vault", "snapshots"], accepted, { requestId, ...(kind && { kind }) }, "$post"),
    preflight: (input: typeof NativeRestorePreflightInputSchema.Encoded) =>
      request(["vault", "restore", "preflight"], accepted, input, "$post"),
    apply: (input: typeof NativeRestoreApplyInputSchema.Encoded) =>
      request(["vault", "restore", "apply"], accepted, input, "$post"),
    policy: () => request(["vault", "backup-policy"], policyOutput),
    setPolicy: (input: typeof NativeBackupPolicyInputSchema.Encoded) =>
      request(["vault", "backup-policy"], policyOutput, input, "$patch"),
    discard: () => request(["vault", "restore", "transient"], NativeOkSchema, undefined, "$delete"),
    downloadUrl: (id: string) =>
      resolveBaseUrl(baseUrl) + "/api/vault/snapshots/" + encodeURIComponent(id) + "/file",
    upload(payload: Blob) {
      const scope = capture();
      return scope.run(() =>
        runHttpRequest(
          async (signal) => {
            let response: Response;
            try {
              response = await fetcher(scope.base + "/api/vault/restore/uploads", {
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
                message: "Não foi possível enviar o arquivo.",
              });
            }
            return Schema.decodeUnknownSync(uploadOutput)(await readJson(response));
          },
          { timeoutMs: 120_000 },
          options.run,
        ).catch((error) => {
          if (Cause.isTimeoutError(error))
            throw new TransportError({ status: 0, message: "Não foi possível enviar o arquivo." });
          throw error;
        }),
      );
    },
  };
}
