import { UuidString } from "@pluma/contracts/schema";
import { Effect } from "effect";
import type { Hono } from "hono";
import { NativePatientSearchInputSchema } from "@pluma/contracts/native-patient";
import { NativePatientService } from "@pluma/server-runtime/native-patient";
import { AppError } from "@pluma/shared/errors";
import { decodeNativeRequest, type NativeRouteAccess } from "./native-route-access";

export function registerNativePatientRoutes(app: Hono, { actor, execute }: NativeRouteAccess) {
  app.post("/api/patients/search", async (c) => {
    const current = await actor(c, "patients:read");
    const request = decodeNativeRequest(NativePatientSearchInputSchema, await c.req.json());
    return c.json(
      await execute(
        Effect.gen(function* () {
          return yield* (yield* NativePatientService).search(current, request);
        }),
      ),
    );
  });

  app.get("/api/patients", async (c) => {
    const current = await actor(c, "patients:read");
    const query = new URL(c.req.url).searchParams;
    const values: Record<string, unknown> = {};
    for (const [key, value] of query) {
      if (query.getAll(key).length !== 1) throw new AppError("Consulta inválida.");
      if (key === "limit" || key === "offset") {
        if (!/^\d+$/u.test(value)) throw new AppError("Consulta inválida.");
        values[key] = Number(value);
      } else values[key] = value;
    }
    const request = decodeNativeRequest(NativePatientSearchInputSchema, values);
    return c.json(
      await execute(
        Effect.gen(function* () {
          return yield* (yield* NativePatientService).search(current, request);
        }),
      ),
    );
  });

  app.post("/api/patients", async (c) => {
    const current = await actor(c, "patients:write");
    const body: unknown = await c.req.json();
    return c.json(
      {
        patient: await execute(
          Effect.gen(function* () {
            return yield* (yield* NativePatientService).register(current, body);
          }),
        ),
      },
      201,
    );
  });

  app.get("/api/patients/:id", async (c) => {
    const current = await actor(c, "patients:read");
    const id = decodeNativeRequest(UuidString, c.req.param("id"));
    return c.json({
      patient: await execute(
        Effect.gen(function* () {
          return yield* (yield* NativePatientService).get(current, id);
        }),
      ),
    });
  });

  app.patch("/api/patients/:id", async (c) => {
    const current = await actor(c, "patients:write");
    const id = decodeNativeRequest(UuidString, c.req.param("id"));
    const body: unknown = await c.req.json();
    return c.json({
      patient: await execute(
        Effect.gen(function* () {
          return yield* (yield* NativePatientService).correct(current, id, body);
        }),
      ),
    });
  });
}
