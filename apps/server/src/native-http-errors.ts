import { Schema } from "effect";
import { ClinicalFactError } from "@pluma/clinical-facts/patient";
import {
  PrescriptionSafetyBlockedError,
  ZdrPolicyViolationError,
} from "@pluma/contracts/primitives/errors";
import { VaultLifecycleError } from "@pluma/contracts/vault";
import { AppError } from "@pluma/shared/errors";
import { VaultError } from "@pluma/vault-store";
import type { ErrorHandler } from "hono";

export const nativeHttpError: ErrorHandler = (error, c) => {
  const headers = new Headers(c.res.headers);
  headers.set("Content-Type", "application/json");
  return Response.json(
    {
      ok: false,
      ...((error instanceof PrescriptionSafetyBlockedError ||
        error instanceof ZdrPolicyViolationError) && {
        code: error._tag,
      }),
      ...(error instanceof VaultLifecycleError && {
        code: error.code,
      }),
      error:
        error instanceof PrescriptionSafetyBlockedError ||
        error instanceof ZdrPolicyViolationError ||
        error instanceof VaultLifecycleError ||
        error instanceof AppError ||
        error instanceof ClinicalFactError ||
        isAiPipelineError(error)
          ? error.message
          : "Não foi possível concluir esta operação.",
    },
    { status: statusCode(error), headers },
  );
};

function isAiPipelineError(error: Error) {
  return "_tag" in error && error._tag === "AiPipelineError";
}

function statusCode(error: Error): number {
  if (isAiPipelineError(error)) return 502;
  if (error instanceof PrescriptionSafetyBlockedError) return 409;
  if (error instanceof ZdrPolicyViolationError) return 400;
  if (Schema.isSchemaError(error)) return 400;
  if (error instanceof AppError) {
    if (
      error.status === 401 ||
      error.status === 403 ||
      error.status === 404 ||
      error.status === 409 ||
      error.status === 413 ||
      error.status === 422 ||
      error.status === 423 ||
      error.status === 429 ||
      (Number.isInteger(error.status) && error.status >= 500 && error.status <= 599)
    )
      return error.status;
    return 400;
  }
  if (error instanceof ClinicalFactError) {
    if (error.code === "forbidden") return 403;
    if (error.code === "not-found") return 404;
    if (error.code === "conflict" || error.code === "no-op") return 409;
    return 400;
  }
  if (error instanceof VaultLifecycleError) {
    if (error.code === "locked" || error.code === "restoring" || error.code === "meta-missing")
      return 423;
    if (error.code === "invalid-credentials") return 401;
    if (error.code === "os-keyring-unavailable") return 400;
    if (error.code === "already-unlocked") return 409;
    return 503;
  }
  if (error instanceof VaultError) {
    return error.code === "conflict" ? 409 : error.code === "input" ? 400 : 503;
  }
  if (error instanceof SyntaxError) return 400;
  return 503;
}
