import { Cause, Effect, Exit, Schema } from "effect";
import type { Context, Hono } from "hono";
import {
  ExternalPrescriptionActionInput,
  ExternalPrescriptionDraftOutput,
  ExternalPrescriptionFetchSignedInput,
  ExternalPrescriptionProviderListOutput,
  ExternalPrescriptionStatusOutput,
  PrescriptionProviderError,
} from "@pluma/contracts/rx/provider";
import { UuidString } from "@pluma/contracts/schema";
import type { NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { ExternalPrescriptionRegistry } from "@pluma/server-runtime/prescription-provider";
import { AppError } from "@pluma/shared/errors";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { decodeNativeRequest, type NativeRouteAccess } from "./native-route-access";

const providerIdParam = /^[a-z0-9][a-z0-9_-]{1,63}$/u;

function mapRegistryError(error: unknown): never {
  if (error instanceof PrescriptionProviderError) {
    throw new AppError(error.message, error.message.includes("desativado") ? 404 : 502);
  }
  throw error;
}

function parseParams(c: Context) {
  const id = c.req.param("id") ?? "";
  const providerId = c.req.param("providerId") ?? "";
  if (!Schema.is(UuidString)(id) || !providerIdParam.test(providerId)) {
    throw new AppError("Identificador de receita ou provedor inválido.", 400);
  }
  return { id, providerId };
}

export function registerNativeExternalRxRoutes(
  app: Hono,
  runtime: NativeRuntime,
  access: Pick<NativeRouteAccess, "actor" | "requireAuthenticatedSession">,
) {
  const runRegistry = async <A, E>(
    c: Context,
    effect: Effect.Effect<A, E, ExternalPrescriptionRegistry>,
  ): Promise<A> => {
    const exit = await runtime.runPromiseExit(effect, { signal: c.req.raw.signal });
    if (Exit.isFailure(exit)) mapRegistryError(Cause.squash(exit.cause));
    return exit.value;
  };

  const writer = async (c: Context) => {
    const { user, sessionId } = await access.requireAuthenticatedSession(c);
    if (!roleHasPermission(user.role, "clinical:write"))
      throw new AppError("Permissão insuficiente.", 403);
    return { actor: { id: user.id, name: user.name, role: user.role }, sessionId };
  };

  app.get("/api/prescriptions/external-providers", async (c) => {
    await access.actor(c, "records:read");
    const providers = await runRegistry(
      c,
      Effect.flatMap(ExternalPrescriptionRegistry, (registry) => registry.listProviders()),
    );
    return c.json(Schema.encodeSync(ExternalPrescriptionProviderListOutput)({ providers }));
  });

  app.post("/api/prescriptions/:id/external/:providerId/draft", async (c) => {
    const current = await writer(c);
    const { id, providerId } = parseParams(c);
    const input = decodeNativeRequest(ExternalPrescriptionActionInput, await c.req.json());
    const result = await runRegistry(
      c,
      Effect.flatMap(ExternalPrescriptionRegistry, (registry) =>
        registry.createDraft(current.actor, current.sessionId, {
          ...input,
          prescriptionId: id,
          providerId,
        }),
      ),
    );
    return c.json(Schema.encodeSync(ExternalPrescriptionDraftOutput)(result), 201);
  });

  app.post("/api/prescriptions/:id/external/:providerId/status", async (c) => {
    const current = await writer(c);
    const { id, providerId } = parseParams(c);
    const input = decodeNativeRequest(ExternalPrescriptionActionInput, await c.req.json());
    const status = await runRegistry(
      c,
      Effect.flatMap(ExternalPrescriptionRegistry, (registry) =>
        registry.getStatus(current.actor, current.sessionId, {
          ...input,
          prescriptionId: id,
          providerId,
        }),
      ),
    );
    return c.json(Schema.encodeSync(ExternalPrescriptionStatusOutput)({ status }));
  });

  app.post("/api/prescriptions/:id/external/:providerId/fetch-signed", async (c) => {
    await writer(c);
    parseParams(c);
    decodeNativeRequest(ExternalPrescriptionFetchSignedInput, await c.req.json());
    // The generic port cannot prove that a cryptographically valid artifact contains
    // the exact approved emission. Do not fetch or promote it to an issued Pluma PDF.
    throw new AppError(
      "A correspondência do PDF externo com a emissão aprovada não pode ser confirmada. Utilize a assinatura do original revisado.",
      409,
    );
  });
}
