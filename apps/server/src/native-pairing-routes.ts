import type { ConnectRoute } from "@pluma/contracts/pairing-token";
import { UuidString } from "@pluma/contracts/schema";
import type { Context, Hono } from "hono";
import { Cause, Effect, Exit, Schema } from "effect";
import { NativePairingService } from "@pluma/server-runtime/native-pairing";
import {
  ServerEnvironmentIdentity,
  type NativeRuntime,
} from "@pluma/server-runtime/native-runtime";
import type { NativeActor } from "@pluma/contracts/native-patient";
export function registerNativePairingRoutes(
  app: Hono,
  input: {
    runtime: NativeRuntime;
    actor: (c: Context) => Promise<NativeActor>;
    connectRoutes?: (c: Context) => ConnectRoute[];
  },
): void {
  const run = async <A, E>(
    program: Effect.Effect<A, E, NativePairingService | ServerEnvironmentIdentity>,
  ): Promise<A> => {
    const result = await input.runtime.runPromiseExit(program);
    if (Exit.isSuccess(result)) return result.value;
    throw Cause.squash(result.cause);
  };
  app.get("/api/pairing-tokens", async (c) => {
    const actor = await input.actor(c);
    return c.json({
      pairingTokens: await run(
        Effect.gen(function* () {
          return yield* (yield* NativePairingService).list(actor);
        }),
      ),
    });
  });
  app.post("/api/pairing-tokens", async (c) => {
    const actor = await input.actor(c),
      body: unknown = await c.req.json();
    const { created, environmentId } = await run(
      Effect.gen(function* () {
        const createdLocal = yield* (yield* NativePairingService).create(actor, body);
        const { environmentId: environmentIdLocal } = yield* ServerEnvironmentIdentity;
        return { created: createdLocal, environmentId: environmentIdLocal };
      }),
    );
    const routes = input.connectRoutes?.(c);
    return c.json(
      routes?.length
        ? { ...created, environmentId, connectRoutes: routes }
        : { ...created, environmentId },
      201,
    );
  });
  app.delete("/api/pairing-tokens/:id", async (c) => {
    const actor = await input.actor(c),
      id = Schema.decodeUnknownSync(UuidString)(c.req.param("id"));
    return c.json({
      ok: true,
      pairingToken: await run(
        Effect.gen(function* () {
          return yield* (yield* NativePairingService).revoke(actor, id);
        }),
      ),
    });
  });
  app.post("/api/pairing-tokens/consume", async (c) => {
    const body: unknown = await c.req.json();
    const token = await run(
      Effect.gen(function* () {
        return yield* (yield* NativePairingService).consume(body);
      }),
    );
    return c.json({
      ok: true,
      tokenId: token.id,
      message:
        "Token validado para este acesso inicial. Entre com sua conta para acessar o prontuário.",
    });
  });
}
