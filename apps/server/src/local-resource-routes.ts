import { LocalResourceCommand, LocalResourcesStatus } from "@medsuite/contracts/ai/local-resources";
import type { Permission } from "@medsuite/contracts/permissions";
import { AppError } from "@medsuite/shared/errors";
import { Schema } from "effect";
import type { Context, Hono } from "hono";
import type { CreateNativeAppInput } from "./native-app";
import { decodeNativeRequest } from "./native-route-access";

export function registerLocalResourceRoutes(
  app: Hono,
  input: CreateNativeAppInput,
  actor: (c: Context, permission: Permission) => Promise<unknown>,
  localClient: (c: Context) => boolean,
) {
  const encode = Schema.encodeSync(LocalResourcesStatus);
  app.get("/api/settings/local-resources", async (c) => {
    await actor(c, "settings:manage");
    c.header("Cache-Control", "no-store");
    const resources = localClient(c) ? input.managedResources : undefined;
    return c.json(
      encode(
        resources?.manager.status() ?? {
          supported: false,
          installingAll: false,
          directory: null,
          availableDiskBytes: null,
          resources: [],
        },
      ),
    );
  });
  app.post("/api/settings/local-resources", async (c) => {
    await actor(c, "settings:manage");
    if (!localClient(c) || !input.managedResources)
      throw new AppError(
        "Abra as configurações no Pluma Health Desktop no computador da clínica.",
        403,
      );
    const resources = input.managedResources;
    const command = decodeNativeRequest(LocalResourceCommand, await c.req.json());
    const status = await resources.manager.command(
      command,
      (id, files, signal) =>
        input.runtime.runPromise(resources.probe(id, files, signal), { signal }),
      (id) => input.runtime.runPromise(resources.deactivate(id)),
    );
    return c.json(encode(status));
  });
}
