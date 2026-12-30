import { expect, test } from "bun:test";
import { createQueryKeys } from "../src/state/query-keys";
import { applyServerEvent } from "../src/state/server-events";

test("workspace changes refresh their dependent panels and linked patient, not unrelated lists", () => {
  const keys = createQueryKeys(() => ({
    epoch: 8,
    blocked: false,
    endpoint: "synthetic",
    identity: "author",
    vaultId: "synthetic",
    environmentId: null,
  }));
  for (const [entityType, families, patientId] of [
    ["notificationAlert", ["notifications"], null],
    ["notificationPreferences", ["notification-preferences"], null],
    ["apiKey", ["keys"], null],
    ["mcpServer", ["mcp"], null],
    ["googleCalendarBinding", ["calendar"], null],
    ["pendingItem", ["pending", "trash"], "synthetic-patient"],
    ["patientGroup", ["groups", "directory"], null],
  ] as const) {
    const invalidations: (readonly unknown[])[] = [];
    applyServerEvent(
      { type: "record.changed", entityType, entityId: "synthetic-record", patientId },
      keys,
      {
        invalidate: (key) => invalidations.push(key),
        invalidateDraft() {},
        setSession() {},
        updateJob() {},
        clearPrivate() {},
      },
      () => {},
    );
    expect(invalidations).toEqual([
      ...(entityType === "pendingItem"
        ? [[...keys.workspaceRoot, "return-review", patientId]]
        : []),
      ...families.map((family) => [...keys.workspaceRoot, family]),
      ...(patientId ? [keys.patient(patientId)] : []),
    ]);
  }
});

test("exam tracking and source document changes refresh the open return-review queue for that patient only", () => {
  const keys = createQueryKeys(() => ({
    epoch: 8,
    blocked: false,
    endpoint: "synthetic",
    identity: "author",
    vaultId: "synthetic",
    environmentId: null,
  }));
  for (const entityType of ["examOrderItem", "patientDocument"] as const) {
    const invalidations: (readonly unknown[])[] = [];
    applyServerEvent(
      { type: "record.changed", entityType, entityId: "synthetic-record", patientId: "first" },
      keys,
      {
        invalidate: (key) => invalidations.push(key),
        invalidateDraft() {},
        setSession() {},
        updateJob() {},
        clearPrivate() {},
      },
      () => {},
    );
    expect(invalidations).toContainEqual([...keys.workspaceRoot, "overview-version", "first"]);
    expect(invalidations).not.toContainEqual([...keys.workspaceRoot, "overview-version", "other"]);
    expect(invalidations).toContainEqual([...keys.workspaceRoot, "return-review", "first"]);
    expect(invalidations).not.toContainEqual([...keys.workspaceRoot, "return-review", "other"]);
    expect(invalidations).not.toContainEqual([...keys.workspaceRoot, "return-review"]);
  }
});
