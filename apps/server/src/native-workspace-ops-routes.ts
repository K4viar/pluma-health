import { carePlanCommandSchema } from "@pluma/contracts/clinical/care-plan";
import { Schema, Struct } from "effect";
import type { Context, Hono } from "hono";
import { NativePatientSearchInputSchema } from "@pluma/contracts/native-patient";
import type { Permission } from "@pluma/contracts/permissions";
import { idSchema } from "@pluma/contracts/shared";
import {
  createApiKeyInputSchema,
  createMcpServerInputSchema,
  createPatientGroupInputSchema,
  createPendingItemInputSchema,
  notificationAlertSchema,
  notificationPreferencesSchema,
  pendingItemStatusSchema,
  trashEntityTypeSchema,
  upsertPatientExtendedProfileInputSchema,
} from "@pluma/contracts/clinical/workspace-ops";
import { AppError } from "@pluma/shared/errors";
import { clinicMcpUrl, type NativeWorkspaceOps } from "@pluma/server-runtime/workspace-ops";
import type { NativeClinicalRunner } from "./native-clinical-routes";

const reasonSchema = Schema.Struct({
  reason: Schema.Trim.check(Schema.isMinLength(3), Schema.isMaxLength(500)),
});
const groupPatch = createPatientGroupInputSchema
  .mapFields(Struct.map(Schema.toType))
  .mapFields(Struct.map(Schema.optionalKey));
const pendingPatch = createPendingItemInputSchema
  .mapFields(Struct.map(Schema.toType))
  .mapFields(Struct.map(Schema.optionalKey))
  .pipe(Schema.fieldsAssign({ status: Schema.optionalKey(pendingItemStatusSchema) }));
const mcpPatch = createMcpServerInputSchema
  .mapFields(Struct.map(Schema.toType))
  .mapFields(Struct.map(Schema.optionalKey));
const alertInput = notificationAlertSchema.mapFields(Struct.omit(["id", "readAt", "createdAt"]));
const preferenceInput = notificationPreferencesSchema.mapFields(
  Struct.omit(["id", "userId", "updatedAt"]),
);
const searchString = Schema.String.check(Schema.isMaxLength(120));
const pendingFilter = Schema.Struct({
  scope: Schema.optionalKey(Schema.Literals(["mine", "area", "all"])),
  search: Schema.optionalKey(searchString),
  status: Schema.optionalKey(pendingItemStatusSchema),
  patientId: Schema.optionalKey(idSchema),
});
const trashFilter = Schema.Struct({
  entityType: Schema.optionalKey(trashEntityTypeSchema),
  search: Schema.optionalKey(searchString),
});
const directoryInput = NativePatientSearchInputSchema.pipe(
  Schema.fieldsAssign({
    order: Schema.Literals(["recent", "name"]),
    groupId: Schema.optionalKey(idSchema),
    missing: Schema.optionalKey(Schema.Literals(["birth", "address", "phone", "email"])),
    includeCompleteness: Schema.optionalKey(Schema.Boolean),
  }),
);
const membersInput = Schema.Struct({
  patientIds: Schema.Array(idSchema).pipe(Schema.mutable),
  action: Schema.optionalKey(Schema.Literals(["add", "remove"])),
});
const restoreInput = Schema.Struct({ entityType: trashEntityTypeSchema, entityId: idSchema });
const ok = { ok: true };

function id(c: Context) {
  return Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
}

async function body<A, I>(c: Context, schema: Schema.Codec<A, I>): Promise<A> {
  const input: unknown = await c.req.json().catch(() => {
    throw new AppError("Corpo da solicitação inválido.", 400);
  });
  return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(input);
}

export function registerNativeWorkspaceOpsRoutes(app: Hono, run: NativeClinicalRunner): void {
  const work = <A>(c: Context, permission: Permission, action: (ops: NativeWorkspaceOps) => A) =>
    run(c, permission, ({ workspaceOps }) => action(workspaceOps));
  const read = <A>(c: Context, action: (ops: NativeWorkspaceOps) => A) =>
    work(c, "records:read", action);
  const write = <A>(c: Context, action: (ops: NativeWorkspaceOps) => A) =>
    work(c, "clinical:write", action);
  const admin = <A>(c: Context, action: (ops: NativeWorkspaceOps) => A) =>
    work(c, "settings:manage", action);

  app.get("/api/patient-groups", async (c) =>
    c.json({ groups: await read(c, (ops) => ops.listGroups()) }),
  );
  app.post("/api/patient-groups", async (c) => {
    const input = await body(c, createPatientGroupInputSchema);
    return c.json({ group: await write(c, (ops) => ops.createGroup(input)) }, 201);
  });
  app.patch("/api/patient-groups/:id", async (c) => {
    const patch = await body(c, groupPatch);
    return c.json({ group: await write(c, (ops) => ops.updateGroup(id(c), patch)) });
  });
  app.delete("/api/patient-groups/:id", async (c) => {
    await write(c, (ops) => ops.deleteGroup(id(c)));
    return c.json(ok);
  });
  app.post("/api/patient-groups/:id/members", async (c) => {
    const input = await body(c, membersInput);
    return c.json({
      group: await write(c, (ops) =>
        input.action === "remove"
          ? ops.removePatientsFromGroup(id(c), input.patientIds)
          : ops.assignPatientsToGroup(id(c), input.patientIds),
      ),
    });
  });
  app.post("/api/patient-directory/search", async (c) => {
    const input = await body(c, directoryInput);
    return c.json(await work(c, "patients:read", (ops) => ops.listPatients(input)));
  });
  app.get("/api/patients/:id/care-plan", async (c) =>
    c.json(await read(c, (ops) => ops.carePlan(id(c)))),
  );
  app.post("/api/patients/:id/care-plan", async (c) => {
    const input = await body(c, carePlanCommandSchema);
    return c.json(await write(c, (ops) => ops.confirmCarePlan(id(c), input)));
  });
  app.get("/api/patients/:id/return-review", async (c) => {
    const consultationId = Schema.decodeUnknownSync(idSchema)(c.req.query("consultationId"));
    return c.json(await read(c, (ops) => ops.returnReview(id(c), consultationId)));
  });
  app.get("/api/patients/:id/extended", async (c) =>
    c.json({ profile: await read(c, (ops) => ops.reviewedExtendedProfile(id(c))) }),
  );
  app.put("/api/patients/:id/extended", async (c) => {
    const input = await body(c, upsertPatientExtendedProfileInputSchema);
    return c.json({ profile: await write(c, (ops) => ops.upsertExtendedProfile(id(c), input)) });
  });
  app.post("/api/patients/:id/archive", async (c) => {
    const { reason } = await body(c, reasonSchema);
    return c.json({ profile: await write(c, (ops) => ops.archivePatient(id(c), reason)) });
  });
  app.get("/api/patients-completeness", async (c) =>
    c.json(await work(c, "patients:read", (ops) => ops.completenessSummary())),
  );

  app.get("/api/pending-items", async (c) => {
    const filter = Schema.decodeUnknownSync(pendingFilter)(c.req.query());
    return c.json({ items: await read(c, (ops) => ops.listPendingItems(filter)) });
  });
  app.post("/api/pending-items", async (c) => {
    const input = await body(c, createPendingItemInputSchema);
    return c.json({ item: await write(c, (ops) => ops.createPendingItem(input)) }, 201);
  });
  app.patch("/api/pending-items/:id", async (c) => {
    const patch = await body(c, pendingPatch);
    return c.json({ item: await write(c, (ops) => ops.updatePendingItem(id(c), patch)) });
  });
  app.delete("/api/pending-items/:id", async (c) => {
    const { reason } = await body(c, reasonSchema);
    await write(c, (ops) => ops.trashPendingItem(id(c), reason));
    return c.json(ok);
  });

  app.get("/api/notifications", async (c) =>
    c.json({ alerts: await read(c, (ops) => ops.listAlerts()) }),
  );
  app.post("/api/notifications", async (c) => {
    const input = await body(c, alertInput);
    return c.json({ alerts: await write(c, (ops) => ops.createAlert(input)) }, 201);
  });
  app.post("/api/notifications/:id/read", async (c) =>
    c.json({ alert: await write(c, (ops) => ops.markAlertRead(id(c))) }),
  );
  app.post("/api/notifications/read-all", async (c) => {
    await write(c, (ops) => ops.markAllAlertsRead());
    return c.json(ok);
  });
  app.get("/api/notifications/preferences", async (c) =>
    c.json({ preferences: await read(c, (ops) => ops.getNotificationPreferences()) }),
  );
  app.put("/api/notifications/preferences", async (c) => {
    const input = await body(c, preferenceInput);
    return c.json({ preferences: await write(c, (ops) => ops.saveNotificationPreferences(input)) });
  });

  app.delete("/api/appointments/:id", async (c) => {
    const { reason } = await body(c, reasonSchema);
    await work(c, "schedule:write", (ops) => ops.trashAppointment(id(c), reason));
    return c.json(ok);
  });
  app.get("/api/trash", async (c) => {
    const filter = Schema.decodeUnknownSync(trashFilter)(c.req.query());
    const permission = filter.entityType === "appointment" ? "schedule:write" : "records:read";
    return c.json({ items: await work(c, permission, (ops) => ops.listTrash(filter)) });
  });
  app.post("/api/trash/restore", async (c) => {
    const input = await body(c, restoreInput);
    const permission = input.entityType === "appointment" ? "schedule:write" : "clinical:write";
    await work(c, permission, (ops) => ops.restoreFromTrash(input.entityType, input.entityId));
    return c.json(ok);
  });

  app.get("/api/integrations/api-keys", async (c) =>
    c.json({ keys: await admin(c, (ops) => ops.listApiKeys()) }),
  );
  app.post("/api/integrations/api-keys", async (c) => {
    const input = await body(c, createApiKeyInputSchema);
    c.header("Cache-Control", "no-store");
    return c.json(await admin(c, (ops) => ops.createApiKey(input)), 201);
  });
  app.delete("/api/integrations/api-keys/:id", async (c) => {
    await admin(c, (ops) => ops.revokeApiKey(id(c)));
    return c.json(ok);
  });

  app.get("/api/integrations/mcp-servers", async (c) =>
    c.json({ servers: await admin(c, (ops) => ops.listMcpServers()) }),
  );
  app.post("/api/integrations/mcp-servers", async (c) => {
    const input = await body(c, createMcpServerInputSchema);
    return c.json({ server: await admin(c, (ops) => ops.createMcpServer(input)) }, 201);
  });
  app.patch("/api/integrations/mcp-servers/:id", async (c) => {
    const patch = await body(c, mcpPatch);
    return c.json({ server: await admin(c, (ops) => ops.updateMcpServer(id(c), patch)) });
  });
  app.delete("/api/integrations/mcp-servers/:id", async (c) => {
    await admin(c, (ops) => ops.deleteMcpServer(id(c)));
    return c.json(ok);
  });
  app.post("/api/integrations/mcp-servers/:id/test", async (c) => {
    const serverId = id(c);
    const config = await admin(c, (ops) => ops.mcpTestConfiguration(serverId));
    const { status, message, discoveredTools } = await probeMcp(
      config.url,
      config.authHeaderSecret,
    );
    const server = await admin(c, (ops) =>
      ops.recordMcpTestResult(serverId, status, message, config.updatedAt),
    );
    return c.json({ server, discoveredTools });
  });
}

const rpcResponseSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Finite,
  result: Schema.Unknown,
});
const rpcVersionSchema = Schema.Struct({
  protocolVersion: Schema.Literals(["2025-11-25", "2025-06-18", "2025-03-26"]),
});
const rpcToolsSchema = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_.-]{1,128}$/u)),
    }),
  ),
});

async function rpcResult(response: Response, idLocal: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("MCP sem resposta");
  const decoder = new TextDecoder();
  const streaming = response.headers.get("content-type")?.includes("text/event-stream");
  const parse = (text: string) => {
    const message = Schema.decodeUnknownResult(rpcResponseSchema)(JSON.parse(text));
    return message._tag === "Success" && message.success.id === idLocal ? message.success : null;
  };
  let bytes = 0;
  let buffer = "";
  try {
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- Decode ordered MCP chunks and enforce the response limit before reading again.
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 256 * 1024) throw new Error("Resposta MCP excede o limite");
      buffer += decoder.decode(value, { stream: true });
      if (streaming) {
        const events = buffer.split(/\r?\n\r?\n/u);
        buffer = events.pop() ?? "";
        for (const event of events) {
          const data = event
            .split(/\r?\n/u)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          const message = data && parse(data);
          if (message) return message.result;
        }
      }
    }
    if (!streaming) {
      const message = parse(buffer + decoder.decode());
      if (message) return message.result;
    }
    throw new Error("Resposta MCP inválida");
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function probeMcp(value: string, secret: string | null) {
  const signal = AbortSignal.timeout(5000);
  try {
    const url = clinicMcpUrl(value);
    const headers = new Headers({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    });
    if (secret) headers.set("Authorization", secret);
    const send = async (message: object) => {
      const response = await fetch(url, {
        method: "POST",
        headers,
        signal,
        redirect: "error",
        body: JSON.stringify({ jsonrpc: "2.0", ...message }),
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error("Falha HTTP do MCP");
      }
      return response;
    };
    const initial = await send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "Pluma Health", version: "1.0.0" },
      },
    });
    const { protocolVersion } = Schema.decodeUnknownSync(rpcVersionSchema)(
      await rpcResult(initial, 1),
    );
    const session = initial.headers.get("MCP-Session-Id");
    headers.set("MCP-Protocol-Version", protocolVersion);
    if (session) headers.set("MCP-Session-Id", session);
    const initialized = await send({ method: "notifications/initialized" });
    void initialized.body?.cancel().catch(() => {});
    const response = await send({ id: 2, method: "tools/list" });
    const { tools } = Schema.decodeUnknownSync(rpcToolsSchema)(await rpcResult(response, 2));
    const secretParts = secret?.split(/\s+/u).filter((part) => part.length >= 4) ?? [];
    const discoveredTools = [
      ...new Set(
        tools
          .map(({ name }) => name)
          .filter((name) => !secretParts.some((part) => name.includes(part))),
      ),
    ];

    return { status: "ok" as const, message: "Conexão verificada.", discoveredTools };
  } catch {
    return {
      status: "error" as const,
      message: signal.aborted
        ? "O servidor MCP excedeu o tempo de resposta."
        : "Não foi possível validar a conexão MCP.",
      discoveredTools: [],
    };
  }
}
