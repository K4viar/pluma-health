import { Schema } from "effect";
import type { Context, Hono } from "hono";
import { idSchema } from "@pluma/contracts/shared";
import type { Permission } from "@pluma/contracts/permissions";
import { AppError } from "@pluma/shared/errors";
import type { NativeClinicalRepository } from "@pluma/server-runtime/native-clinical";
import type { NativeClinicalRunner } from "./native-clinical-routes";

function query(c: Context) {
  const params = new URL(c.req.url).searchParams;
  if (params.size !== new Set(params.keys()).size) throw new AppError("Consulta inválida.");
  return Object.fromEntries(params);
}

function id(c: Context) {
  return Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
}

export function registerNativeScheduleRoutes(app: Hono, run: NativeClinicalRunner): void {
  const schedule = <A>(
    c: Context,
    permission: Permission,
    work: (repo: NativeClinicalRepository["schedule"]) => A,
  ) => run(c, permission, (repo) => work(repo.schedule));

  app.get("/api/schedule/professionals", async (c) =>
    c.json(await schedule(c, "schedule:read", (repo) => repo.professionals())),
  );
  app.get("/api/schedule/locations", async (c) =>
    c.json(await schedule(c, "schedule:read", (repo) => repo.listLocations())),
  );
  app.post("/api/schedule/locations", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await schedule(c, "settings:manage", (repo) => repo.createLocation(body)), 201);
  });
  app.patch("/api/schedule/locations/:id", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await schedule(c, "settings:manage", (repo) => repo.updateLocation(id(c), body)));
  });
  app.delete("/api/schedule/locations/:id", async (c) => {
    await schedule(c, "settings:manage", (repo) => repo.removeLocation(id(c)));
    return c.json({ deleted: true });
  });

  app.get("/api/schedule/services", async (c) =>
    c.json(await schedule(c, "schedule:read", (repo) => repo.listServices())),
  );
  app.post("/api/schedule/services", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await schedule(c, "settings:manage", (repo) => repo.createService(body)), 201);
  });
  app.patch("/api/schedule/services/:id", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await schedule(c, "settings:manage", (repo) => repo.updateService(id(c), body)));
  });
  app.delete("/api/schedule/services/:id", async (c) => {
    await schedule(c, "settings:manage", (repo) => repo.removeService(id(c)));
    return c.json({ deleted: true });
  });

  app.get("/api/schedule/availability", async (c) =>
    c.json(await schedule(c, "clinical:write", (repo) => repo.listAvailability(query(c)))),
  );
  app.put("/api/schedule/availability", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await schedule(c, "clinical:write", (repo) => repo.upsertAvailability(body)));
  });

  app.get("/api/schedule/blocks", async (c) =>
    c.json(await schedule(c, "schedule:read", (repo) => repo.listBlocks(query(c)))),
  );
  app.post("/api/schedule/blocks", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await schedule(c, "clinical:write", (repo) => repo.createBlock(body)), 201);
  });
  app.patch("/api/schedule/blocks/:id", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await schedule(c, "clinical:write", (repo) => repo.updateBlock(id(c), body)));
  });
  app.delete("/api/schedule/blocks/:id", async (c) => {
    await schedule(c, "clinical:write", (repo) => repo.removeBlock(id(c)));
    return c.json({ deleted: true });
  });

  app.get("/api/schedule/holidays", async (c) =>
    c.json(await schedule(c, "schedule:read", (repo) => repo.holidayPreference())),
  );
  app.put("/api/schedule/holidays", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      await schedule(c, "settings:manage", (repo) => repo.updateHolidayPreference(body)),
    );
  });
  app.get("/api/schedule/holidays/upcoming", async (c) =>
    c.json(await schedule(c, "schedule:read", (repo) => repo.upcomingHolidays(query(c)))),
  );

  app.get("/api/schedule/slots", async (c) =>
    c.json(await schedule(c, "schedule:read", (repo) => repo.availableSlots(query(c)))),
  );
  app.post("/api/schedule/conflicts", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await schedule(c, "schedule:read", (repo) => repo.checkConflicts(body)));
  });

  app.get("/api/schedule/waitlist", async (c) =>
    c.json(await schedule(c, "schedule:read", (repo) => repo.listWaitlist())),
  );
  app.post("/api/schedule/waitlist", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      await schedule(c, "schedule:write", (repo) => repo.createWaitlistEntry(body)),
      201,
    );
  });
  app.patch("/api/schedule/waitlist/:id", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      await schedule(c, "schedule:write", (repo) => repo.updateWaitlistEntry(id(c), body)),
    );
  });
  app.delete("/api/schedule/waitlist/:id", async (c) => {
    await schedule(c, "schedule:write", (repo) => repo.removeWaitlistEntry(id(c)));
    return c.json({ deleted: true });
  });
}
