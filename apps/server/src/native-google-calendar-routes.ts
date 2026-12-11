import { Cause, Effect, Exit, Schema } from "effect";
import type { Context, Hono } from "hono";
import {
  googleCalendarChoicesSchema,
  googleCalendarConsentSchema,
  googleCalendarIntegrationSchema,
  googleCalendarJobSchema,
  googleCalendarSettingsSchema,
  googleCalendarSyncRequestSchema,
} from "@pluma/contracts/clinical/workspace-ops";
import {
  googleCalendarCallbackPath,
  GoogleCalendarAuthService,
  GoogleCalendarSyncService,
} from "@pluma/server-runtime/google-calendar";
import type { NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { decodeNativeRequest } from "./native-route-access";

const root = "/api/integrations/google-calendar";

export function registerNativeGoogleCalendarRoutes(app: Hono, runtime: NativeRuntime) {
  const run = async <A, E>(
    c: Context,
    effect: Effect.Effect<A, E, GoogleCalendarAuthService | GoogleCalendarSyncService>,
  ) => {
    const exit = await runtime.runPromiseExit(effect, { signal: c.req.raw.signal });
    if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
    return exit.value;
  };
  const status = (c: Context) =>
    run(
      c,
      Effect.flatMap(GoogleCalendarSyncService, (service) => service.status(c.req.raw.headers)),
    );
  app.get(root, async (c) =>
    c.json(Schema.encodeSync(googleCalendarIntegrationSchema)(await status(c))),
  );
  app.post(root + "/connect", async (c) => {
    const result = await run(
      c,
      Effect.flatMap(GoogleCalendarAuthService, (service) => service.begin(c.req.raw.headers)),
    );
    return c.json(Schema.encodeSync(googleCalendarConsentSchema)(result));
  });
  app.get(googleCalendarCallbackPath, async (c) => {
    const completed = await run(
      c,
      Effect.flatMap(GoogleCalendarAuthService, (service) =>
        service.callback(
          c.req.query("state"),
          c.req.query("error") ? undefined : c.req.query("code"),
        ),
      ),
    );
    c.header("Referrer-Policy", "no-referrer");
    return c.redirect(root + (completed ? "/complete" : "/incomplete"), 303);
  });
  for (const [path, message] of [
    ["/complete", "Google Agenda autorizado. Volte ao Pluma Health e selecione o calendário."],
    ["/incomplete", "A autorização não foi concluída. Volte ao Pluma Health e tente novamente."],
  ] as const)
    app.get(root + path, (c) => {
      c.header("Referrer-Policy", "no-referrer");
      c.header(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      );
      return c.html(
        '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Google Agenda · Pluma Health</title><main><h1>Google Agenda</h1><p>' +
          message +
          "</p></main></html>",
      );
    });
  app.get(root + "/calendars", async (c) => {
    const result = await run(
      c,
      Effect.flatMap(GoogleCalendarSyncService, (service) => service.calendars(c.req.raw.headers)),
    );
    return c.json(Schema.encodeSync(googleCalendarChoicesSchema)(result));
  });
  app.put(root, async (c) => {
    const input = decodeNativeRequest(googleCalendarSettingsSchema, await c.req.json());
    await run(
      c,
      Effect.flatMap(GoogleCalendarSyncService, (service) =>
        service.configure(c.req.raw.headers, input),
      ),
    );
    return c.json(Schema.encodeSync(googleCalendarIntegrationSchema)(await status(c)));
  });
  app.post(root + "/sync", async (c) => {
    const input = decodeNativeRequest(googleCalendarSyncRequestSchema, await c.req.json());
    const result = await run(
      c,
      Effect.flatMap(GoogleCalendarSyncService, (service) =>
        service.manual(c.req.raw.headers, input.requestId),
      ),
    );
    return c.json(Schema.encodeSync(googleCalendarJobSchema)(result), 202);
  });
  app.post(root + "/disconnect", async (c) => {
    await run(
      c,
      Effect.flatMap(GoogleCalendarAuthService, (service) => service.disconnect(c.req.raw.headers)),
    );
    return c.json(Schema.encodeSync(googleCalendarIntegrationSchema)(await status(c)));
  });
}
